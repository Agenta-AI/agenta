import os
from typing import TYPE_CHECKING

from agenta.sdk.engines.running.runners.base import CodeRunner
from agenta.sdk.engines.running.runners.local import LocalRunner
from agenta.sdk.engines.running.runners.restricted import RestrictedRunner
from agenta.sdk.utils.logging import get_module_logger

if TYPE_CHECKING:
    from agenta.sdk.engines.running.runners.daytona import DaytonaRunner

log = get_module_logger(__name__)


def _get_daytona_runner() -> "DaytonaRunner":
    from agenta.sdk.engines.running.runners.daytona import DaytonaRunner

    return DaytonaRunner()


# Runners that execute code in a sandbox. Every other runner, "local" and "restricted" today
# and any runner added later, executes code inside the calling process.
SANDBOXED_RUNNER_TYPES = ("daytona",)

# The values of AGENTA_UNSANDBOXED_CODE_ALLOWED that count as true. The runner and the API
# accept the same set.
UNSANDBOXED_CODE_ALLOWED_VALUES = {"true", "1", "yes", "on"}


def selected_runner_type() -> str:
    """The configured code runner, lowercased. Unset means "local"."""
    return (
        os.getenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER")
        or os.getenv("AGENTA_SERVICES_SANDBOX_RUNNER")
        or "local"
    ).lower()


def unsandboxed_code_allowed() -> bool:
    """Whether code may run outside a sandbox (AGENTA_UNSANDBOXED_CODE_ALLOWED).

    Allowed when the variable is unset or exactly empty, so an install without a sandbox
    vendor keeps working. Any other value that is not exactly a true value (in any
    letter case) turns it off. The value is not trimmed, so the API, this check and the
    runner cannot disagree on what counts as blank.
    """
    raw = os.getenv("AGENTA_UNSANDBOXED_CODE_ALLOWED") or "true"
    return raw.lower() in UNSANDBOXED_CODE_ALLOWED_VALUES


def require_sandboxed_code_runner() -> None:
    """Stop a platform process from starting when it would run user code outside a sandbox.

    The services container calls this at start. The SDK's own `get_runner()` does not, so
    code run with the SDK on a person's own machine keeps working without the setting.

    Raises:
        RuntimeError: the runner is not "daytona" and AGENTA_UNSANDBOXED_CODE_ALLOWED
            is set to a value that is not true.
    """
    runner_type = selected_runner_type()
    if runner_type in SANDBOXED_RUNNER_TYPES or unsandboxed_code_allowed():
        return
    message = (
        f"AGENTA_SERVICES_CODE_SANDBOX_RUNNER is '{runner_type}', which does not run "
        "evaluator code in a sandbox. Set AGENTA_SERVICES_CODE_SANDBOX_RUNNER=daytona (with "
        "DAYTONA_API_KEY) to run it in a sandbox, or remove "
        "AGENTA_UNSANDBOXED_CODE_ALLOWED=false when everyone who can create evaluators is "
        "trusted."
    )
    log.error(
        "Refusing to start: evaluator code would run outside a sandbox.",
        component="services",
        setting="AGENTA_SERVICES_CODE_SANDBOX_RUNNER",
        value=runner_type,
    )
    raise RuntimeError(message)


def get_runner() -> CodeRunner:
    """
    Registry to get the appropriate code runner based on environment configuration.

    Reads AGENTA_SERVICES_CODE_SANDBOX_RUNNER (canonical, v0.100.3+) with a
    fallback to the legacy AGENTA_SERVICES_SANDBOX_RUNNER.
    - "local" (default): Raw exec in the current process — no sandbox. The permissive
      zero-config self-host default; a warning is logged while it's active.
    - "restricted": In-process RestrictedPython with allowlisted imports. Not an
      isolation boundary.
    - "daytona": Remote Daytona sandbox (strongest isolation).

    Returns:
        CodeRunner: An instance of RestrictedRunner, LocalRunner, or DaytonaRunner

    Raises:
        ValueError: If an unknown runner is selected, or Daytona is selected but its
            required environment variables are missing.
    """
    runner_type = selected_runner_type()

    if runner_type == "restricted":
        return RestrictedRunner()
    elif runner_type == "local":
        log.warning(
            "Custom-code evaluators are using the 'local' runner (default): user code "
            "runs with raw exec() and no limits in this process. Use this runner only when "
            "everyone who can create evaluators is trusted. Set "
            "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=daytona to isolate code from users you "
            "do not fully trust."
        )
        return LocalRunner()
    elif runner_type == "daytona":
        try:
            return _get_daytona_runner()
        except ImportError as exc:
            raise ValueError(
                "Daytona runner requires the 'daytona' package. "
                "Install the 'daytona' package (or optional dependencies) to run "
                "evaluators in isolated sandboxes. The in-process 'restricted' "
                "and 'local' runners are not isolation boundaries and should only "
                "be used when everyone who can create evaluators is trusted."
            ) from exc
    else:
        raise ValueError(
            f"Unknown AGENTA_SERVICES_CODE_SANDBOX_RUNNER value: {runner_type}. "
            f"Supported values: 'restricted', 'local', 'daytona'"
        )
