import json
import re
from typing import Optional, Dict, Any, List

from agenta.sdk.litellm.literals import (
    inline_service_account,
    non_literal_reason,
    string_values,
)
from agenta.sdk.litellm.mockllm import AWS_CREDENTIAL_SPELLINGS, VERTEX_CREDENTIAL_KEYS
from agenta.sdk.litellm.refusals import log_dropped, log_refused
from agenta.sdk.utils.logging import get_module_logger
from agenta.sdk.utils.net import (
    assert_endpoint_url_allowed,
    custom_provider_egress_allowed,
)
from agenta.sdk.utils.providers import normalize_provider_kind
from agenta.sdk.contexts.routing import RoutingContext
from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.utils.assets import (
    litellm_model_id,
    model_to_provider_mapping as _standard_providers,
)
from agenta.sdk.engines.running.errors import (
    ConnectionModelMismatchV0Error,
    InvalidConfigurationParameterV0Error,
    UnknownConnectionV0Error,
)

from agenta.sdk.middlewares.running.vault import (
    env_provider_keys_enabled,
    get_secrets,
)

import agenta as ag

log = get_module_logger(__name__)


_VERTEX_CREDENTIAL_KEYS = VERTEX_CREDENTIAL_KEYS

_AWS_EXTRAS_KEYS = frozenset(
    {
        "aws_region_name",
        "aws_access_key_id",
        "aws_secret_access_key",
        "aws_session_token",
        "aws_bearer_token_bedrock",
    }
)

# The extras keys a connection of each kind may pass to LiteLLM. Every other stored key is
# dropped: the endpoint comes from the checked URL, and the credential from these keys only.
_CUSTOM_EXTRAS_KEYS: Dict[str, frozenset] = {
    "bedrock": _AWS_EXTRAS_KEYS,
    "sagemaker": _AWS_EXTRAS_KEYS,
    "vertex_ai": frozenset(
        {
            "vertex_ai_project",
            "vertex_ai_location",
            "vertex_project",
            "vertex_location",
            *_VERTEX_CREDENTIAL_KEYS,
        }
    ),
}


# The litellm provider for a custom connection kind whose name differs from it.
_CUSTOM_KIND_PROVIDERS = {
    "custom": "openai",
    "mistralai": "mistral",
    "perplexityai": "perplexity",
}


def _allowed_extras(kind: str, extras: Any) -> Dict[str, Any]:
    if not isinstance(extras, dict):
        return {}
    allowed = _CUSTOM_EXTRAS_KEYS.get(kind, frozenset()) | {"api_key"}
    kept = {key: value for key, value in extras.items() if key in allowed}
    aliases = set()
    if kind in {"bedrock", "sagemaker"}:
        for key, spellings in AWS_CREDENTIAL_SPELLINGS.items():
            for alias in spellings:
                if alias in extras:
                    aliases.add(alias)
                    if kept.get(key) in (None, "") and extras[alias] not in (None, ""):
                        kept[key] = extras[alias]
    dropped = [
        key
        for key, value in extras.items()
        if key not in allowed and key not in aliases and value not in (None, "")
    ]
    if dropped:
        log_dropped(keys=dropped, field="connection.provider.extras")
    return kept


def _filled(values: Dict[str, Any], key: str) -> bool:
    value = values.get(key)
    return isinstance(value, str) and bool(value.strip())


# LiteLLM builds the provider host from these values, so they must not hold URL syntax.
_HOST_PART_PATTERNS = {
    "aws_region_name": re.compile(r"[a-z0-9-]+"),
    "vertex_ai_location": re.compile(r"[a-z0-9-]+"),
    "vertex_location": re.compile(r"[a-z0-9-]+"),
    "vertex_ai_project": re.compile(r"[a-z0-9.:-]+"),
    "vertex_project": re.compile(r"[a-z0-9.:-]+"),
}


def _refuse(
    *, rule: str, path: str, expected: str, got: str
) -> InvalidConfigurationParameterV0Error:
    """Log a refused provider connection setting, and return the error to raise."""
    log_refused(rule=rule, field=path)
    return InvalidConfigurationParameterV0Error(path=path, expected=expected, got=got)


def _check_literal_values(value: Any, path: str) -> None:
    for item_path, text in string_values(value, path):
        reason = non_literal_reason(text)
        if reason:
            raise _refuse(
                rule=reason,
                path=item_path,
                expected="a literal value",
                got="a reference to a server secret",
            )


def _check_host_parts(settings: Dict[str, Any]) -> None:
    for key, pattern in _HOST_PART_PATTERNS.items():
        value = settings.get(key)
        if value in (None, ""):
            continue
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise _refuse(
                rule="host_part_format",
                path=f"connection.provider.extras.{key}",
                expected="a region, location or project name",
                got="another value",
            )


def _check_vertex_credentials(extras: Dict[str, Any]) -> None:
    """Require a Vertex credential, and accept it only as an inline service-account document.

    The connection must carry its own credential. Only a service-account document with
    Google's token URI is accepted; other credential types and file names are refused.
    """
    present = [
        key for key in _VERTEX_CREDENTIAL_KEYS if extras.get(key) not in (None, "")
    ]
    if not present:
        if env_provider_keys_enabled() and not extras.get("api_base"):
            return
        raise _refuse(
            rule="missing_credential",
            path="connection.provider.extras.vertex_ai_credentials",
            expected="a service-account JSON document",
            got="missing credential",
        )
    for key in present:
        value = extras[key]
        if not inline_service_account(value):
            raise _refuse(
                rule="credential_format",
                path=f"connection.provider.extras.{key}",
                expected="a service-account JSON document",
                got="another credential format",
            )
        document = json.loads(value) if isinstance(value, str) else value
        _check_literal_values(document, f"connection.provider.extras.{key}")


def _check_aws_credentials(family: str, settings: Dict[str, Any]) -> None:
    """Require the connection's own AWS credential.

    The connection must carry its own AWS credential. LiteLLM reads a Bedrock API key from
    `api_key` only, so the stored token moves there.
    """
    token = settings.pop("aws_bearer_token_bedrock", None)
    if family == "bedrock" and token and not _filled(settings, "api_key"):
        settings["api_key"] = token

    if _filled(settings, "aws_access_key_id") and _filled(
        settings, "aws_secret_access_key"
    ):
        return
    if family == "bedrock" and _filled(settings, "api_key"):
        return
    # The host's identity may serve the call, but not one to the connection's own endpoint.
    if env_provider_keys_enabled() and not settings.get("api_base"):
        return
    raise _refuse(
        rule="missing_credential",
        path="connection.provider.extras",
        expected=(
            "an AWS access key pair or a Bedrock API key"
            if family == "bedrock"
            else "an AWS access key pair"
        ),
        got="missing credential",
    )


def _url_allowed(url: str) -> bool:
    try:
        assert_endpoint_url_allowed(
            url, allow_insecure=custom_provider_egress_allowed()
        )
    except ValueError:
        return False
    return True


class SecretsManager:
    @staticmethod
    def _normalize_provider_kind(provider_kind: str) -> str:
        return normalize_provider_kind(provider_kind)

    @staticmethod
    def get_from_route(scope: str = "all") -> Optional[List[Dict[str, Any]]]:
        context = RoutingContext.get()

        if scope == "local":
            secrets = context.local_secrets
        elif scope == "vault":
            secrets = context.vault_secrets
        else:
            secrets = context.secrets

        if not secrets:
            return []

        return secrets

    @staticmethod
    def _stripped(value: Any) -> Optional[str]:
        if value is None:
            return None
        text = str(value).strip()
        return text or None

    @staticmethod
    def _saved_models(data: Dict[str, Any]) -> Optional[List[str]]:
        """The connection's saved model slugs, or ``None`` when it saved no list.

        ``None`` (use Agenta's defaults) and ``[]`` (offer nothing) mean different things, so
        the absent case stays distinguishable from the empty one.
        """
        models = data.get("models")
        if models is None:
            return None
        slugs = [
            SecretsManager._stripped(
                model.get("slug") if isinstance(model, dict) else model
            )
            for model in models
        ]
        return [slug for slug in slugs if slug]

    @staticmethod
    def _parse_standard_secrets(
        secret: Dict[str, Any], standard_secrets: List[Dict[str, Any]]
    ):
        data = secret.get("data", {})
        standard_secrets.append(
            {
                "kind": secret.get("kind", ""),
                # Records created since named connections carry a stable slug and are addressed
                # by it, so a project can hold several keys per provider. Older records (and the
                # env-var locals) have none and stay addressable by their provider family — the
                # same identity rule the agent resolver uses.
                "slug": SecretsManager._stripped(secret.get("slug"))
                or SecretsManager._stripped(data.get("kind")),
                "models": SecretsManager._saved_models(data),
                "data": data,
            }
        )

    @staticmethod
    def _parse_custom_secrets(
        secret: Dict[str, Any],
        custom_secrets: List[Dict[str, Any]],
    ):
        data = secret.get("data", {})
        provider = data.get("provider", {})
        extras = _allowed_extras(data.get("kind", ""), provider.get("extras"))
        # The target comes from the checked URL only, never from the stored extras.
        url = provider.get("url")
        url_blocked = bool(url) and not _url_allowed(url)
        if url and not url_blocked:
            extras["api_base"] = url
            extras["api_version"] = provider.get("version")
        custom_secrets.append(
            {
                "kind": secret.get("kind", ""),
                # `provider_slug` mirrors `header.name`, which is what a custom connection was
                # addressed by before stable slugs existed.
                "slug": SecretsManager._stripped(secret.get("slug"))
                or SecretsManager._stripped(data.get("provider_slug")),
                "data": {
                    "provider_slug": data.get("provider_slug"),
                    "provider": {
                        "kind": data.get("kind", ""),
                        "extras": extras,
                        "url_blocked": url_blocked,
                    },
                    "models": data.get("model_keys", []),
                },
            }
        )

    @staticmethod
    def _parse_secrets(secrets: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        standard_secrets: List[dict] = []
        custom_secrets: List[dict] = []

        for secret in secrets:
            if secret.get("kind") == "provider_key":
                SecretsManager._parse_standard_secrets(
                    secret=secret,
                    standard_secrets=standard_secrets,
                )  # append secret to standard_secrets
            elif secret.get("kind") == "custom_provider":
                SecretsManager._parse_custom_secrets(
                    secret=secret,
                    custom_secrets=custom_secrets,
                )  # append secret to custom_secrets

        secrets = standard_secrets + custom_secrets

        return secrets

    @staticmethod
    def _get_compatible_model(*, model: str, provider_slug: str):
        """Return the model string used by litellm.

        Args:
            model (str): The complete model string (e.g. `mybedrock/bedrock/model_name`).
                         In the format provider_slug/kind/model_name (See SecretResponseDTO)
            provider_slug (str): The provider slug (e.g. `mybedrock`)

        Returns:
            str: The model string used by litellm
        """
        # Custom providers are OpenAI-compatible, so litellm calls them as `openai/<model>`.
        # Only the leading namespace is removed: a model slug may itself contain slashes.
        prefix = f"{provider_slug}/" if provider_slug else ""
        if not model.startswith(prefix):
            return model
        modified_model = model[len(prefix) :]
        if modified_model.startswith("custom/"):
            modified_model = "openai/" + modified_model[len("custom/") :]

        return modified_model

    @staticmethod
    def _litellm_model(*, model: str, family: Optional[str]) -> str:
        """Give a standard provider's model the litellm prefix its family expects.

        A safety net for callers that hand us a bare id — a picker that stores "claude-fable-5"
        against an Anthropic connection means the same model as "anthropic/claude-fable-5", but
        only the latter tells litellm which API to call. Idempotent, so an id that already
        carries its prefix passes through untouched.

        Catalog first: a model the prompt catalog knows uses its own family, so a record whose
        kind is spelled differently ("mistralai") cannot mis-prefix it. `family` is the fallback
        for ids the catalog has never heard of, which is the case this exists for.

        Only ever called for `provider_key` records. A custom connection's model string has
        already been rewritten by `_get_compatible_model` into litellm's `openai/<model>` form,
        and prefixing that again would corrupt it — see both call sites.
        """
        resolved = _standard_providers.get(model) or family
        if not resolved:
            return model

        return litellm_model_id(
            model, SecretsManager._normalize_provider_kind(resolved)
        )

    @staticmethod
    def _claims_model(
        *, secret: Dict[str, Any], model: str, family: Optional[str]
    ) -> bool:
        """Does this record's saved model list name `model`?

        The two sides are spelled differently by design: a saved list stores the provider's own
        spelling ("claude-sonnet-5") so it reads the same in every harness, while a config
        stores the litellm one ("anthropic/claude-sonnet-5"). Compared raw, an explicit claim on
        a model never matches for any family but OpenAI, and the tiebreak below quietly falls
        through to the first record of the family — a different connection's key, with no error.

        `family` is None for a model that resolved through a custom connection, which keeps the
        exact comparison it has always had.
        """
        saved = secret.get("models") or []

        if model in saved:
            return True

        if not family:
            return False

        target = SecretsManager._litellm_model(model=model, family=family)

        return any(
            SecretsManager._litellm_model(model=slug, family=family) == target
            for slug in saved
        )

    # ------------------------------------------------------------------
    # Resolution
    #
    # One implementation behind both context entry points below. The order is:
    #
    #   1. An explicit connection slug selects that vault record outright, standard or custom.
    #      An unknown slug raises rather than falling back — see `UnknownConnectionV0Error`.
    #   2. With no slug, the model maps to a provider family (the prompt catalog first, then a
    #      custom connection's own model list) and, among that family's standard records, the
    #      one whose saved model list names the requested model wins; otherwise the FIRST
    #      record of the family — first-wins, which is the pre-connections behavior and is what
    #      the picker relies on when it leaves a lone-connection family's slug unwritten.
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_provider_settings(
        *,
        secrets: Optional[List[Dict[str, Any]]],
        model: str,
        connection: Optional[str],
    ) -> Optional[Dict]:
        if not secrets:
            return None

        parsed = SecretsManager._parse_secrets(secrets=secrets)

        if connection:
            settings = SecretsManager._settings_by_connection(
                secrets=parsed, model=model, connection=connection
            )
        else:
            settings = SecretsManager._settings_by_family(secrets=parsed, model=model)

        # Covers standard keys and every custom value, because all of it reaches LiteLLM.
        _check_literal_values(settings, "connection")
        return settings

    @staticmethod
    def _settings_by_connection(
        *, secrets: List[Dict[str, Any]], model: str, connection: str
    ) -> Optional[Dict]:
        record = next(
            (secret for secret in secrets if secret.get("slug") == connection), None
        )
        if record is None:
            raise UnknownConnectionV0Error(
                connection,
                [secret["slug"] for secret in secrets if secret.get("slug")],
            )

        data = record.get("data", {})
        provider_info = data.get("provider", {})

        if record.get("kind") == "provider_key":
            SecretsManager._assert_model_matches_family(
                record=record, model=model, connection=connection
            )
            if "key" not in provider_info:
                return None
            return dict(
                model=SecretsManager._litellm_model(
                    model=model, family=data.get("kind", "")
                ),
                api_key=provider_info["key"],
            )

        return SecretsManager._settings_for_custom_record(record=record, model=model)

    @staticmethod
    def _settings_for_custom_record(
        *, record: Dict[str, Any], model: str
    ) -> Optional[Dict]:
        data = record.get("data", {})
        provider_info = data.get("provider", {})

        # A custom connection's model string encodes its namespace
        # (`provider_slug/kind/model`), so the slug and the model have to agree or the litellm
        # rewrite below produces nonsense. They disagree after the connection is renamed, which
        # rewrites `provider_slug` and therefore every model key. Fail the same way the family
        # path already does — a loud InvalidSecrets in the caller — rather than calling out with
        # a mangled model name.
        if model not in (data.get("models") or []):
            return None

        if provider_info.get("url_blocked"):
            raise _refuse(
                rule="endpoint_blocked",
                path="connection.provider.url",
                expected="a public https endpoint",
                got="a blocked address",
            )

        family = provider_info.get("kind") or data.get("kind")
        provider_settings = dict(
            model=SecretsManager._get_compatible_model(
                model=model, provider_slug=data.get("provider_slug") or ""
            )
        )
        provider_settings.update(provider_info.get("extras") or {})
        # litellm takes the provider from this argument, so the call goes to the provider
        # of the connection's kind whatever the model name is.
        provider_settings["custom_llm_provider"] = _CUSTOM_KIND_PROVIDERS.get(
            family, family
        )
        _check_host_parts(provider_settings)

        # Every custom connection carries its own credential. These three providers use
        # structured cloud credentials rather than an API key.
        if family == "vertex_ai":
            _check_vertex_credentials(provider_settings)
        elif family in {"bedrock", "sagemaker"}:
            _check_aws_credentials(family, provider_settings)
        elif not _filled(provider_settings, "api_key"):
            raise _refuse(
                rule="missing_credential",
                path="connection.provider.extras.api_key",
                expected="an explicit API key for the custom provider",
                got="missing or empty key",
            )

        return provider_settings

    @staticmethod
    def _assert_model_matches_family(
        *, record: Dict[str, Any], model: str, connection: str
    ) -> None:
        """A slug picks the credential, but the model still has to belong to that provider.

        An Anthropic connection asked for `gpt-4o-mini` would hand litellm an OpenAI model with
        an Anthropic key, and come back as an opaque downstream 401. A model the catalog does
        not know passes through untouched — manual and freshly released ids must keep working.
        """
        model_family = _standard_providers.get(model)
        record_family = record.get("data", {}).get("kind", "")
        if not model_family or not record_family:
            return

        if SecretsManager._normalize_provider_kind(
            model_family
        ) != SecretsManager._normalize_provider_kind(record_family):
            raise ConnectionModelMismatchV0Error(
                slug=connection,
                connection_family=record_family,
                model=model,
                model_family=model_family,
            )

    @staticmethod
    def _settings_by_family(
        *, secrets: List[Dict[str, Any]], model: str
    ) -> Optional[Dict]:
        # A custom model selects one complete connection. Never combine its endpoint
        # with a standard provider record, including an environment-backed record.
        custom = next(
            (
                secret
                for secret in secrets
                if secret.get("kind") == "custom_provider"
                and model in (secret.get("data", {}).get("models") or [])
            ),
            None,
        )
        if custom is not None:
            return SecretsManager._settings_for_custom_record(
                record=custom, model=model
            )

        request_provider_model = model
        standard_family = _standard_providers.get(model)
        if not standard_family:
            return None
        request_provider_kind = SecretsManager._normalize_provider_kind(standard_family)
        provider_settings = dict(
            model=SecretsManager._litellm_model(model=model, family=standard_family)
        )

        # Standard credentials (openai/anthropic/gemini, ...). A connection that saved
        # the requested model wins over a bare family match; ties fall back to the first record.
        family_records = [
            secret
            for secret in secrets
            if secret.get("kind") == "provider_key"
            and SecretsManager._normalize_provider_kind(
                secret.get("data", {}).get("kind", "")
            )
            == request_provider_kind
        ]
        chosen = next(
            (
                secret
                for secret in family_records
                if SecretsManager._claims_model(
                    secret=secret,
                    model=request_provider_model,
                    family=standard_family,
                )
            ),
            next(
                # No saved list means "follow Agenta's defaults", so the record still offers this
                # model. A record that saved a list without it was narrowed away from the model
                # by the user, so it loses to a list-less one even when it comes first.
                (secret for secret in family_records if secret.get("models") is None),
                family_records[0] if family_records else None,
            ),
        )
        if chosen:
            provider_info = chosen.get("data", {}).get("provider", {})
            if "key" in provider_info:
                provider_settings["api_key"] = provider_info["key"]

        if len(provider_settings.keys()) <= 1:
            return None

        return provider_settings

    @staticmethod
    def get_provider_settings(
        model: str, scope: str = "all", connection: Optional[str] = None
    ) -> Optional[Dict]:
        """
        Builds the LLM request with appropriate kwargs based on the custom provider/model

        Args:
            model (str): The name of the model
            connection (Optional[str]): Slug of the saved provider connection to use. When
                omitted, the model resolves through its provider family (legacy behavior).

        Returns:
            Dict: A dictionary containing all parameters needed for litellm.completion
        """

        return SecretsManager._resolve_provider_settings(
            secrets=SecretsManager.get_from_route(scope=scope),
            model=model,
            connection=connection,
        )

    @staticmethod
    async def retrieve_secrets() -> tuple[list, list, list]:
        host = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.host
        scope_type = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.scope_type
        scope_id = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.scope_id

        return await get_secrets(
            f"{host}/api",
            RunningContext.get().credentials,
            host,
            scope_type,
            scope_id,
        )

    @staticmethod
    async def ensure_secrets_in_workflow():
        ctx = RunningContext.get()

        # First check if secrets are already available in RunningContext
        # (populated by decorators/running.py via workflow.invoke)
        if ctx.secrets:
            return ctx.secrets

        # Then check RoutingContext (populated by old serving.py decorator)
        routing_ctx = RoutingContext.get()
        if routing_ctx.secrets:
            ctx.secrets = routing_ctx.secrets
            ctx.vault_secrets = routing_ctx.vault_secrets
            ctx.local_secrets = routing_ctx.local_secrets

            RunningContext.set(ctx)

            return ctx.secrets

        # Fall back to fetching via retrieve_secrets() for non-HTTP workflow contexts
        secrets, vault_secrets, local_secrets = await SecretsManager.retrieve_secrets()

        ctx.secrets = secrets
        ctx.vault_secrets = vault_secrets
        ctx.local_secrets = local_secrets

        RunningContext.set(ctx)

        return ctx.secrets

    @staticmethod
    def get_provider_settings_from_workflow(
        model: str, scope: str = "all", connection: Optional[str] = None
    ) -> Optional[Dict]:
        """
        Builds the LLM request with appropriate kwargs based on the custom provider/model

        Args:
            model (str): The name of the model
            connection (Optional[str]): Slug of the saved provider connection to use. When
                omitted, the model resolves through its provider family (legacy behavior).

        Returns:
            Dict: A dictionary containing all parameters needed for litellm.completion
        """

        ctx = RunningContext.get()
        if scope == "local":
            secrets = ctx.local_secrets
        elif scope == "vault":
            secrets = ctx.vault_secrets
        else:
            secrets = ctx.secrets

        return SecretsManager._resolve_provider_settings(
            secrets=secrets,
            model=model,
            connection=connection,
        )
