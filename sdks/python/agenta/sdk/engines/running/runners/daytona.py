import os
import json
import math
import base64
import threading
from contextlib import contextmanager
from typing import Any, Dict, Generator, Union, Optional, TYPE_CHECKING

import httpx

import agenta as ag
from agenta.sdk.engines.running.runners.base import (
    CodeRunner,
    get_code_sandbox_timeout,
    normalize_result,
)
from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.utils.cache import TTLLRUCache
from agenta.sdk.utils.helpers import parse_url, strip_trailing_api_segment
from agenta.sdk.utils.lazy import _load_daytona

from agenta.sdk.utils.http_clients import api_http_client
from agenta.sdk.utils.logging import get_module_logger

if TYPE_CHECKING:
    from daytona import Sandbox

log = get_module_logger(__name__)

# Sentinel: the parsed line did not contain a usable result, keep scanning.
_NO_MATCH = object()


def _coerce_result(result: Any, version: str) -> Any:
    """Coerce a sandbox-parsed result according to the evaluator interface version.

    Versions "1"/"2" only accept numbers (or None); anything else returns
    _NO_MATCH so the caller keeps scanning output lines. Version "3" delegates
    to the shared normalizer so remote results follow the same contract as
    in-process runners (None and non-finite numbers raise instead of passing
    through).
    """
    if version == "3":
        return normalize_result(result, version)

    if isinstance(result, (float, int, type(None))):
        return float(result) if result is not None else None

    return _NO_MATCH


def _extract_error_message(error_text: str) -> str:
    """Extract a clean error message from a Python traceback.

    Given a full traceback string, extracts just the final error line
    (e.g., "NameError: name 'foo' is not defined") instead of the full
    noisy traceback with base64-encoded code.

    Args:
        error_text: Full error/traceback string

    Returns:
        Clean error message, or original text if extraction fails
    """
    if not error_text:
        return "Unknown error"

    lines = error_text.strip().split("\n")

    # Look for common Python error patterns from the end
    for line in reversed(lines):
        line = line.strip()
        # Match patterns like "NameError: ...", "ValueError: ...", etc.
        if ": " in line and not line.startswith("File "):
            # Check if it looks like an error line (ErrorType: message)
            parts = line.split(": ", 1)
            if parts[0].replace(".", "").replace("_", "").isalnum():
                return line

    # Fallback: return last non-empty line
    for line in reversed(lines):
        if line.strip():
            return line.strip()

    return error_text[:200] if len(error_text) > 200 else error_text


def _secret_token_claims(credentials: str) -> Optional[Dict[str, Any]]:
    """The payload of a ``Secret`` credential, read without verifying it.

    Only used to check what a token we were just handed carries. Nothing here trusts the
    payload for authorization; the API verifies every token it receives.
    """
    try:
        payload = credentials[len("Secret ") :].split(".")[1]
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
    except Exception:  # pylint: disable=broad-except
        return None
    return claims if isinstance(claims, dict) else None


def _carries_grants(claims: Optional[Dict[str, Any]]) -> bool:
    """Whether a Secret token's claims hold more than the user's own scope."""
    return claims is None or bool(claims.get("grants")) or "aud" in claims


def _sandbox_credentials(credentials: str, api_url: str) -> str:
    """The credential the evaluator code in the sandbox may hold.

    The credential this service runs with can carry grants (secret-resolve), which let it
    read write-only vault values and exchange for a platform-run gateway token. The code in
    the sandbox is written by the user, so it gets the same scope without any grant: the
    API re-mints the token with ``without_grants``. If the API does not return a token
    without grants (an older API that ignores the parameter, or any error), the run fails
    rather than hand the sandbox the grant-bearing token or silently run without one.
    The local and restricted runners run in this process and are not covered by this.
    """
    if not credentials.startswith("Secret "):
        # Only a Secret token can carry grants. An ApiKey is the user's own key.
        return credentials

    if not _carries_grants(_secret_token_claims(credentials)):
        return credentials

    narrowed = None
    reason = "no API URL is configured"
    if api_url:
        try:
            with api_http_client(api_url, timeout=10.0) as client:
                response = client.get(
                    f"{api_url.rstrip('/')}/access/permissions/check",
                    headers={"Authorization": credentials},
                    params={
                        "action": "run_service",
                        "resource_type": "service",
                        "without_grants": "true",
                    },
                )
            if response.is_success:
                narrowed = response.json().get("credentials")
                reason = "the API did not return a credential without grants"
            else:
                reason = f"the API answered HTTP {response.status_code}"
        except Exception as exc:  # pylint: disable=broad-except
            reason = f"the request to the API failed ({type(exc).__name__})"

    if (
        not isinstance(narrowed, str)
        or not narrowed.startswith("Secret ")
        or _carries_grants(_secret_token_claims(narrowed))
    ):
        log.warning("Daytona: no sandbox credential: %s", reason)
        raise RuntimeError(
            f"Could not get a credential for the evaluator sandbox: {reason}."
        )

    return narrowed


class DaytonaRunner(CodeRunner):
    """Remote code runner using Daytona sandbox for execution."""

    _instance: Optional["DaytonaRunner"] = None

    # Snapshot name lookup is org-scoped on Daytona's side, so a `general: true`
    # snapshot owned by another org can't be resolved by name from our org —
    # only by ID. Cache the (name, target) -> id mapping for a day to avoid
    # listing snapshots on every sandbox create.
    _snapshot_id_cache: TTLLRUCache = TTLLRUCache(capacity=32, ttl=86400)

    # Runs start from many threads at once. Build the client only once.
    _client_lock = threading.Lock()

    def __new__(cls):
        """Singleton pattern to reuse Daytona client and sandbox."""
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._initialized = False
        return cls._instance

    def __init__(self):
        """Initialize Daytona runner with config from environment variables."""
        if self._initialized:
            return

        self._initialized = True
        self.daytona = None
        self._validate_config()

    def _validate_config(self) -> None:
        """Validate required environment variables for Daytona."""
        # Only DAYTONA_API_KEY is strictly required
        # DAYTONA_API_URL defaults to https://app.daytona.io/api
        # DAYTONA_TARGET defaults to AGENTA_REGION or 'eu'
        if not os.getenv("DAYTONA_API_KEY"):
            raise ValueError(
                "Missing required environment variable: DAYTONA_API_KEY. "
                "Set AGENTA_SERVICES_CODE_SANDBOX_RUNNER=local to use local execution instead."
            )

    def _initialize_client(self) -> None:
        """Lazily initialize Daytona client on first use."""
        if self.daytona is not None:
            return

        with self._client_lock:
            if self.daytona is None:
                self._create_client()

    def _create_client(self) -> None:
        try:
            Daytona, DaytonaConfig, _, _ = _load_daytona()

            # Get configuration with fallbacks
            api_url = os.getenv("DAYTONA_API_URL") or "https://app.daytona.io/api"
            api_key = os.getenv("DAYTONA_API_KEY")
            target = os.getenv("DAYTONA_TARGET") or os.getenv("AGENTA_REGION") or "eu"

            config = DaytonaConfig(
                api_url=api_url,
                api_key=api_key,
                target=target,
            )
            self.daytona = Daytona(config)

        except Exception as e:
            raise RuntimeError(f"Failed to initialize Daytona client: {e}")

    def _get_provider_env_vars(self) -> Dict[str, str]:
        """
        Fetch user secrets and extract standard provider keys as environment variables.

        Returns:
            Dictionary of environment variables for standard providers
        """
        env_vars = {}

        # Get secrets from context (set by vault middleware)
        ctx = RunningContext.get()
        secrets = getattr(ctx, "vault_secrets", None) or []

        # Standard provider keys mapping
        provider_env_mapping = {
            "openai": "OPENAI_API_KEY",
            "cohere": "COHERE_API_KEY",
            "anyscale": "ANYSCALE_API_KEY",
            "deepinfra": "DEEPINFRA_API_KEY",
            "alephalpha": "ALEPHALPHA_API_KEY",
            "groq": "GROQ_API_KEY",
            "minimax": "MINIMAX_API_KEY",
            "mistral": "MISTRAL_API_KEY",
            "mistralai": "MISTRAL_API_KEY",
            "anthropic": "ANTHROPIC_API_KEY",
            "perplexityai": "PERPLEXITYAI_API_KEY",
            # Secret kind is "together_ai" (underscore) even though the env var is TOGETHERAI_API_KEY
            "together_ai": "TOGETHERAI_API_KEY",
            "openrouter": "OPENROUTER_API_KEY",
            "gemini": "GEMINI_API_KEY",
            "xai": "XAI_API_KEY",
        }

        # Extract provider keys from secrets. A write-only key never goes in: the code in
        # the sandbox is written by the user, and it could read the key back from its env.
        for secret in secrets:
            if secret.get("write_only"):
                continue
            if secret.get("kind") == "provider_key":
                secret_data = secret.get("data", {})
                provider_kind = secret_data.get("kind")

                if provider_kind in provider_env_mapping:
                    provider_settings = secret_data.get("provider", {})
                    api_key = provider_settings.get("key")

                    if api_key:
                        env_var_name = provider_env_mapping[provider_kind]
                        env_vars[env_var_name] = api_key

        return env_vars

    def _resolve_snapshot_id(self, force_refresh: bool = False) -> str:
        """Resolve the configured snapshot name to its ID for the active region.

        Sandbox creation by snapshot *name* only resolves snapshots owned by
        the requesting org, even when the snapshot is marked ``general: true``
        and visible in the dashboard. Resolving by *ID* works cross-org, so we
        list snapshots, find one matching name + region + active state, and
        cache the result.

        Pass ``force_refresh=True`` to bypass and overwrite the cache when a
        previously cached ID has gone stale (e.g. the snapshot was rotated).
        """
        # Code-evaluator override first, then the shared snapshot both consumers use.
        name = os.getenv("DAYTONA_SNAPSHOT_CODE") or os.getenv("DAYTONA_SNAPSHOT")

        if not name:
            raise RuntimeError(
                "No Daytona snapshot configured. "
                "Set DAYTONA_SNAPSHOT (or DAYTONA_SNAPSHOT_CODE) environment variable."
            )

        target = os.getenv("DAYTONA_TARGET") or os.getenv("AGENTA_REGION") or "eu"

        cache_key = (name, target)
        if not force_refresh:
            cached = self._snapshot_id_cache.get(cache_key)
            if cached is not None:
                return cached

        api_url = os.getenv("DAYTONA_API_URL") or "https://app.daytona.io/api"
        api_key = os.getenv("DAYTONA_API_KEY")

        # We don't paginate: we assume orgs have <=100 snapshots. If an org
        # exceeds that and the target snapshot falls off page 1, this raises
        # "not found" — by design, we fail rather than retry or scan further.
        response = httpx.get(
            f"{api_url.rstrip('/')}/snapshots",
            params={"limit": 100},
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=10.0,
        )
        response.raise_for_status()
        items = response.json().get("items", [])

        for item in items:
            if (
                item.get("name") == name
                and item.get("state") == "active"
                and target in (item.get("regionIds") or [])
            ):
                snapshot_id = item["id"]
                self._snapshot_id_cache.put(cache_key, snapshot_id)
                return snapshot_id

        raise RuntimeError(
            f"No active Daytona snapshot named '{name}' found in region '{target}'."
        )

    def _create_sandbox(self, runtime: Optional[str] = None) -> Any:
        """Create a new sandbox for this run from snapshot.

        Args:
            runtime: Runtime environment (python, javascript, typescript), None = python
        """
        try:
            if self.daytona is None:
                raise RuntimeError("Daytona client not initialized")

            # Normalize runtime: None means python
            runtime = runtime or "python"

            _, _, _, CreateSandboxFromSnapshotParams = _load_daytona()

            agenta_host = (
                ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.host
                #
                or ""
            )
            agenta_api_url = (
                ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_url
                #
                or ""
            )
            agenta_credentials = _sandbox_credentials(
                RunningContext.get().credentials or "",
                agenta_api_url,
            )
            agenta_api_key = (
                agenta_credentials[7:]
                if agenta_credentials.startswith("ApiKey ")
                else ""
            )

            # Get provider API keys from user secrets
            provider_env_vars = self._get_provider_env_vars()

            # The sandbox is remote: it gets the public API URL, never the in-network hop.
            public_api_url = (os.getenv("AGENTA_API_URL") or "").strip()
            if public_api_url:
                agenta_api_url = parse_url(url=public_api_url)
                agenta_host = strip_trailing_api_segment(agenta_api_url)

            # Combine base env vars with provider keys
            env_vars = {
                "AGENTA_HOST": agenta_host,
                "AGENTA_API_URL": agenta_api_url,
                "AGENTA_API_KEY": agenta_api_key,
                "AGENTA_CREDENTIALS": agenta_credentials,
                **provider_env_vars,  # Add provider API keys
            }

            def _create(force_refresh: bool):
                snapshot_id = self._resolve_snapshot_id(force_refresh=force_refresh)
                return self.daytona.create(
                    CreateSandboxFromSnapshotParams(
                        snapshot=snapshot_id,
                        ephemeral=True,
                        env_vars=env_vars,
                        language=runtime,
                    )
                )

            try:
                return _create(force_refresh=False)
            except Exception:
                # A cached snapshot ID can go stale if the snapshot is rotated
                # or recreated. Re-resolve once (bypassing the cache) before
                # giving up, so a single stale entry doesn't break creates for
                # the full cache TTL.
                return _create(force_refresh=True)

        except Exception as e:
            raise RuntimeError(f"Failed to create sandbox from snapshot: {e}")

    @contextmanager
    def _sandbox_context(
        self, runtime: Optional[str] = None
    ) -> Generator["Sandbox", None, None]:
        """Context manager for sandbox lifecycle.

        Ensures sandbox is deleted even if an error occurs during execution.

        Args:
            runtime: Runtime environment (python, javascript, typescript), None = python

        Yields:
            Sandbox instance
        """
        sandbox = self._create_sandbox(runtime=runtime)
        try:
            yield sandbox
        finally:
            try:
                sandbox.delete()
            except Exception as e:
                log.error("Failed to delete sandbox: %s", e)

    def run(
        self,
        code: str,
        app_params: Dict[str, Any],
        inputs: Dict[str, Any],
        output: Union[dict, str],
        correct_answer: Any,
        runtime: Optional[str] = None,
        templates: Optional[Dict[str, str]] = None,
        *,
        version: str = "1",
        trace: Optional[Dict[str, Any]] = None,
    ) -> Any:
        """
        Execute provided code in Daytona sandbox.

        The code must define an `evaluate()` function.
        - v1: evaluate(app_params, inputs, output, correct_answer) -> float
        - v2: evaluate(inputs, outputs, trace) -> float
        - v3: evaluate(inputs, outputs, trace) -> any JSON-serializable value

        Args:
            code: The code to be executed
            app_params: The parameters of the app variant (v1 only)
            inputs: Inputs to be used during code execution
            output: The output of the app variant after being called
            correct_answer: The correct answer (or target) for comparison (v1 only)
            runtime: Runtime environment (python, javascript, typescript), None = python
            templates: Wrapper templates keyed by runtime.
            version: Evaluator interface version ("1" = legacy, "2" = new)
            trace: Full trace data (v2 only)

        Returns:
            Float score between 0 and 1, or None if execution fails
        """
        # Normalize runtime: None means python
        runtime = runtime or "python"

        self._initialize_client()

        with self._sandbox_context(runtime=runtime) as sandbox:
            try:
                # Prepare all parameters as a single dict based on version
                if version in ("2", "3"):
                    params = {
                        "inputs": inputs,
                        "outputs": output,
                        "trace": trace,
                    }
                else:
                    params = {
                        "app_params": app_params,
                        "inputs": inputs,
                        "output": output,
                        "correct_answer": correct_answer,
                    }
                params_json = json.dumps(params)

                if not templates:
                    raise RuntimeError(
                        "Missing evaluator templates for Daytona execution"
                    )

                template = templates.get(runtime)
                if template is None:
                    raise RuntimeError(
                        f"Missing evaluator template for runtime '{runtime}'"
                    )

                # Wrap the user code with the necessary context and evaluation
                wrapped_code = template.format(
                    params_json=params_json,
                    user_code=code,
                )

                # Execute the code in the Daytona sandbox
                # The caller stops waiting at the same timeout. Passing it here
                # also stops the remote run, so the thread and sandbox are freed.
                response = sandbox.process.code_run(
                    wrapped_code,
                    timeout=math.ceil(get_code_sandbox_timeout()),
                )
                response_stdout = response.result if hasattr(response, "result") else ""
                response_exit_code = getattr(response, "exit_code", 0)
                response_error = getattr(response, "error", None) or getattr(
                    response, "stderr", None
                )

                if response_exit_code and response_exit_code != 0:
                    raw_error = response_error or response_stdout or "Unknown error"
                    # Log full error for debugging
                    # log.warning(
                    #     "Sandbox execution error (exit_code=%s): %s",
                    #     response_exit_code,
                    #     raw_error,
                    # )
                    # Extract clean error message for user display
                    clean_error = _extract_error_message(raw_error)
                    raise RuntimeError(clean_error)

                # Parse the result from stdout
                output_lines = response_stdout.strip().split("\n")
                for line in reversed(output_lines):
                    if not line.strip():
                        continue
                    try:
                        result_obj = json.loads(line)
                        if isinstance(result_obj, dict) and "result" in result_obj:
                            extracted = _coerce_result(result_obj["result"], version)
                            if extracted is not _NO_MATCH:
                                return extracted
                    except json.JSONDecodeError:
                        continue

                # Fallback: attempt to extract a JSON object containing "result"
                for line in reversed(output_lines):
                    if "result" not in line:
                        continue
                    start = line.find("{")
                    end = line.rfind("}")
                    if start == -1 or end == -1 or end <= start:
                        continue
                    try:
                        result_obj = json.loads(line[start : end + 1])
                    except json.JSONDecodeError:
                        continue
                    if isinstance(result_obj, dict) and "result" in result_obj:
                        extracted = _coerce_result(result_obj["result"], version)
                        if extracted is not _NO_MATCH:
                            return extracted

                # log.warning(
                #     "Evaluation output did not include JSON result: %s", response_stdout
                # )
                raise ValueError(
                    "Could not parse evaluation result from Daytona output"
                )

            except Exception as e:
                # log.warning(
                #     f"Error during Daytona code execution:\n {e}", exc_info=True
                # )
                raise RuntimeError(e)

    def cleanup(self) -> None:
        """Clean up Daytona client resources."""
        try:
            self.daytona = None
        except Exception:
            # Log but don't raise on cleanup failures
            log.error("Warning: Failed to cleanup Daytona resources", exc_info=True)

    def __del__(self):
        """Ensure cleanup on deletion."""
        try:
            self.cleanup()
        except Exception:
            pass
