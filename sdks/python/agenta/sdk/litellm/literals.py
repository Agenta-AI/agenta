"""Values passed to litellm are literal values.

litellm's `get_secret` (litellm/secret_managers/main.py) turns some strings into other
values: a name that starts with `os.environ/` or `oidc/` names an environment variable, a
file or an identity token, and any other name is read from the environment. Provider
connection settings are stored values of a project, so they must reach litellm as they are.

Two rules keep them literal:

- `non_literal_reason` names a stored value that `get_secret` would read as a name. The
  connection resolver refuses such a value before any call.
- `restrict_secret_references` makes litellm's `get_secret` refuse `os.environ/` and `oidc/`
  names in this process. litellm still reads its own settings by plain environment names.
"""

import json
import os
import sys
from typing import Any, Callable, Iterator, Optional, Tuple

# The name forms `get_secret` resolves before it reads the environment.
SECRET_REFERENCE_PREFIXES = ("os.environ/", "oidc/")

# Name forms of secret managers that earlier litellm versions resolved.
_EARLIER_REFERENCE_PREFIXES = (
    "hashicorp_vault/",
    "aws_secret_manager/",
    "google_secret_manager/",
)

_RESTRICTED_MARK = "_agenta_restricted"


def non_literal_reason(value: str) -> Optional[str]:
    """The reason `value` is not a literal value, or None when it is one."""
    text = value.strip()
    if text.lower().startswith(SECRET_REFERENCE_PREFIXES + _EARLIER_REFERENCE_PREFIXES):
        return "secret_reference"
    if text and text in os.environ:
        return "environment_name"
    return None


def string_values(value: Any, path: str) -> Iterator[Tuple[str, str]]:
    """Every string inside `value`, with its path."""
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from string_values(item, f"{path}.{key}")
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            yield from string_values(item, f"{path}.{index}")


def _restricted(get_secret: Callable[..., Any]) -> Callable[..., Any]:
    def get_secret_without_references(secret_name, *args, **kwargs):
        if isinstance(secret_name, str) and secret_name.strip().lower().startswith(
            SECRET_REFERENCE_PREFIXES
        ):
            from agenta.sdk.litellm.refusals import log_refused

            log_refused(rule="secret_reference", field="litellm.get_secret")
            raise ValueError("Secret references are not resolved in this process.")
        return get_secret(secret_name, *args, **kwargs)

    setattr(get_secret_without_references, _RESTRICTED_MARK, True)
    get_secret_without_references.__wrapped__ = get_secret  # type: ignore[attr-defined]
    return get_secret_without_references


GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"


def inline_service_account(value: Any) -> bool:
    """Whether `value` is an inline Google service-account document with Google's token URI.

    A string that is not such a document (a file name, another credential type) is not one.
    """
    document = value
    if isinstance(value, str):
        try:
            document = json.loads(value)
        except ValueError:
            return False
    return (
        isinstance(document, dict)
        and document.get("type") == "service_account"
        and "credential_source" not in document
        and document.get("token_uri") == GOOGLE_TOKEN_URI
        and document.get("universe_domain", "googleapis.com") == "googleapis.com"
    )


def secret_references_restricted() -> bool:
    """Whether litellm's `get_secret` in this process is the restricted one."""
    from litellm.secret_managers import main as secret_managers

    return bool(getattr(secret_managers.get_secret, _RESTRICTED_MARK, False))


def require_secret_references_restricted() -> None:
    """Restrict litellm's secret references, and stop when the restriction is not in place."""
    restrict_secret_references()
    if not secret_references_restricted():
        raise RuntimeError("litellm secret references could not be restricted")


def restrict_secret_references() -> int:
    """Make litellm's `get_secret` refuse `os.environ/` and `oidc/` names in this process.

    Replaces the function in its module and in every loaded litellm module that holds it
    under its own name. A module loaded later imports the replaced one. Returns the number
    of modules changed.
    """
    from litellm.secret_managers import main as secret_managers

    original = secret_managers.get_secret
    if getattr(original, _RESTRICTED_MARK, False):
        return 0

    restricted = _restricted(original)
    changed = 0
    for name, module in list(sys.modules.items()):
        if not (name == "litellm" or name.startswith("litellm.")) or module is None:
            continue
        for attribute, value in list(vars(module).items()):
            if value is original:
                setattr(module, attribute, restricted)
                changed += 1
    return changed


# AWS_* and AZURE_* settings that litellm reads and that do not choose an identity or hold a
# key: regions, API versions, API types, host-set endpoints, prices, timeouts, storage names
# for batch jobs.
SETTINGS_THAT_ARE_NOT_IDENTITY = frozenset(
    {
        "AWS_BEDROCK_RUNTIME_ENDPOINT",
        "AWS_DEFAULT_REGION",
        "AWS_REGION",
        "AWS_REGION_NAME",
        "AWS_S3_BUCKET_NAME",
        "AWS_S3_BUCKET_OWNER",
        "AWS_S3_ENCRYPTION_KEY_ID",
        "AWS_S3_OUTPUT_BUCKET_NAME",
        "AZURE_AI_API_BASE",
        "AZURE_AI_API_VERSION",
        "AZURE_API_BASE",
        "AZURE_API_TYPE",
        "AZURE_API_VERSION",
        "AZURE_COMPUTER_USE_INPUT_COST_PER_1K_TOKENS",
        "AZURE_COMPUTER_USE_OUTPUT_COST_PER_1K_TOKENS",
        "AZURE_DEFAULT_RESPONSES_API_VERSION",
        "AZURE_DOCUMENT_INTELLIGENCE_API_VERSION",
        "AZURE_DOCUMENT_INTELLIGENCE_DEFAULT_DPI",
        "AZURE_FILE_SEARCH_COST_PER_GB_PER_DAY",
        "AZURE_OPERATION_POLLING_TIMEOUT",
        "AZURE_SPEECH_API_BASE",
        "AZURE_VECTOR_STORE_COST_PER_GB_PER_DAY",
    }
)

# Parts of litellm that the services program does not load: the proxy server, logging and
# cache callbacks, and type stubs.
_NOT_SCANNED = ("proxy/", "enterprise", "integrations/", "caching/", "types/")


def cloud_setting_names(root=None) -> set:
    """Every AWS_* and AZURE_* name in litellm's source, outside the parts not loaded here.

    Raises when the folder holds no Python file, so a moved package cannot pass empty.
    """
    import pathlib
    import re

    if root is None:
        import litellm

        root = pathlib.Path(litellm.__file__).parent
    root = pathlib.Path(root)
    files = [
        path
        for path in root.rglob("*.py")
        if not str(path.relative_to(root)).startswith(_NOT_SCANNED)
    ]
    if not files:
        raise RuntimeError(f"no litellm source found under {root}")
    names = set()
    for path in files:
        names |= set(
            re.findall(
                r"[\"']((?:AWS|AZURE)_[A-Z0-9_]+)[\"']", path.read_text(errors="ignore")
            )
        )
    return names


# Key-like settings that a call rule covers instead of a list: the Google default identity
# (a Vertex call needs its own service-account document where keys are not shared, and never
# runs on the host identity at a named endpoint).
SETTINGS_COVERED_BY_CALL_RULES = frozenset({"GOOGLE_APPLICATION_CREDENTIALS"})


# A setting name that may hold a key, a token, a credential, or the place of one.
_KEY_SETTING_PATTERN = (
    r"[\"']([A-Z][A-Z0-9_]*"
    r"(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?|_FILE|_SOURCE|_ID|_DIR|_PATH))[\"']"
)

# litellm providers whose code lives in another provider's folder.
_PROVIDER_FOLDERS = {
    "cohere_chat": "cohere",
    "sagemaker_chat": "sagemaker",
    "sagemaker_nova": "sagemaker",
    "vertex_ai_beta": "vertex_ai",
}


# Shared litellm modules that pick a provider's key, and the name prefixes of the providers a
# connection can name; names of other providers in these modules do not matter here, because
# a call to another provider is refused.
_SHARED_MODULES = (
    "main.py",
    "utils.py",
    "litellm_core_utils/get_llm_provider_logic.py",
)
# Setting-name prefixes for connection providers whose setting names do not start with the
# upper-case provider name (CO_API_KEY for Cohere, OR_API_KEY for OpenRouter, ...).
_PROVIDER_NAME_ALIASES = (
    "AWS",
    "BEDROCK",
    "CO_",
    "GOOGLE",
    "OR_",
    "PALM",
    "TOGETHER",
    "VERTEX",
)


def _connection_provider_name_prefixes() -> tuple:
    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    names = {provider.upper() for provider in CONNECTION_PROVIDERS}
    return tuple(sorted(names)) + _PROVIDER_NAME_ALIASES


def key_setting_names(root=None) -> set:
    """Every key-like setting name (ending in KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL,
    _FILE, _SOURCE, _ID, _DIR or _PATH) in the litellm code of the providers a connection can name.

    Raises when a provider's code is missing, so a moved folder cannot pass empty.
    """
    import pathlib
    import re

    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    if root is None:
        import litellm

        root = pathlib.Path(litellm.__file__).parent
    root = pathlib.Path(root)
    folders = []
    for provider in sorted(CONNECTION_PROVIDERS | {"bedrock_mantle"}):
        folder = root / "llms" / _PROVIDER_FOLDERS.get(provider, provider)
        if not folder.is_dir():
            raise RuntimeError(f"no litellm code found for provider {provider}")
        folders.append(folder)
    names = set()
    for module in _SHARED_MODULES:
        path = root / module
        if not path.is_file():
            raise RuntimeError(f"no litellm module {module}")
        names |= {
            name
            for name in re.findall(
                _KEY_SETTING_PATTERN,
                path.read_text(errors="ignore"),
            )
            if name.startswith(_connection_provider_name_prefixes())
        }
    for folder in folders:
        for path in folder.rglob("*.py"):
            names |= set(
                re.findall(
                    _KEY_SETTING_PATTERN,
                    path.read_text(errors="ignore"),
                )
            )
    return names


def unreviewed_cloud_settings(root=None) -> set:
    """AWS_* and AZURE_* names litellm reads that no list here covers: the host identity
    settings, the names removed or held at startup, and the names reviewed as not choosing
    an identity. Empty for the reviewed litellm version."""
    from agenta.sdk.litellm.mockllm import _AMBIENT_IDENTITY_SELECTORS
    from agenta.sdk.middlewares.running import vault

    known = (
        {name for group in _AMBIENT_IDENTITY_SELECTORS.values() for name in group}
        | set(vault._HOST_AWS_CREDENTIAL_NAMES)
        | set(vault._HOST_AZURE_CREDENTIAL_NAMES)
        | set(vault.env_provider_key_names())
        | set(vault._HOST_ALTERNATE_PROVIDER_KEY_NAMES)
        | SETTINGS_THAT_ARE_NOT_IDENTITY
        | SETTINGS_COVERED_BY_CALL_RULES
    )
    return (cloud_setting_names(root) | key_setting_names(root)) - known


# The litellm code this module and the call guard were checked against. When litellm changes
# any of it, review this module and mockllm's host identity rules against the new code, then
# record the new values.
REVIEWED_LITELLM = {
    "secret_managers.main": (
        "7155020d962267d844dd697c3dceeded8970819b3c3822db083cc24de7df3624"
    ),
    "get_secret": "0b2e962c629e2117843fdfdafb48d9457eb383e5640a234b0404a8bb03580654",  # gitleaks:allow
    "get_secret_str": (
        "20a700d43eeeeef176ae141e3d59e680fac04bdd2c51f83dd5d28fa3b8a89cf1"
    ),
    "resolver_call_sites": (271, 1047),
    "BaseAWSLLM.get_credentials": (
        "c90cad4156bff8025f5f0b35301d3d2b6bfa1ab990dacaa181a078739026c4ed"
    ),
    "BaseAzureLLM.initialize_azure_sdk_client": (
        "aadc9aa2129600edb1994290d2e0efaadfd460433d9b258d34f92f09241d4ca3"
    ),
}


def litellm_fingerprint() -> dict:
    """The same values as REVIEWED_LITELLM, computed from the litellm installed here."""
    import hashlib
    import inspect
    import pathlib
    import re

    import litellm
    from litellm.llms.azure.common_utils import BaseAzureLLM
    from litellm.llms.bedrock.base_aws_llm import BaseAWSLLM
    from litellm.secret_managers import main as secret_managers

    def digest(item) -> str:
        return hashlib.sha256(inspect.getsource(item).encode()).hexdigest()

    get_secret = secret_managers.get_secret
    get_secret = getattr(get_secret, "__wrapped__", get_secret)
    root = pathlib.Path(litellm.__file__).parent
    counts = [
        len(
            re.findall(
                r"\bget_secret(?:_str|_bool)?\(", path.read_text("utf-8", "ignore")
            )
        )
        for path in sorted(root.rglob("*.py"))
        if "proxy" not in path.parts
    ]
    counts = [count for count in counts if count]
    return {
        "secret_managers.main": digest(secret_managers),
        "get_secret": digest(get_secret),
        "get_secret_str": digest(secret_managers.get_secret_str),
        "resolver_call_sites": (len(counts), sum(counts)),
        "BaseAWSLLM.get_credentials": digest(BaseAWSLLM.get_credentials),
        "BaseAzureLLM.initialize_azure_sdk_client": digest(
            BaseAzureLLM.initialize_azure_sdk_client
        ),
    }
