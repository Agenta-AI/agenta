"""One log line for each refused or dropped provider setting.

The line names the caller (organization, project and user ids from the run's credential),
the rule and the field. It never holds the value.
"""

import base64
import json
import re
from typing import Any, Dict, Optional

from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.utils.logging import get_module_logger

log = get_module_logger(__name__)

_CREDENTIAL_KINDS = frozenset({"Secret", "ApiKey", "Bearer", "Access"})

# The public part of an Agenta API key (`<prefix>.<secret>`), which names the key.
_API_KEY_PREFIX = re.compile(r"[A-Za-z0-9]{1,32}")


def _credential_fields(credentials: Optional[str]) -> Dict[str, Any]:
    """The ids in the run's credential. The token is not verified here; the API made it
    and checked the caller."""
    if not isinstance(credentials, str) or not credentials:
        return {"credential_kind": None}
    kind = credentials.split(" ", 1)[0]
    if kind not in _CREDENTIAL_KINDS:
        return {"credential_kind": "other"}
    if kind == "ApiKey":
        prefix = (
            credentials.split(" ", 1)[1].split(".", 1)[0] if " " in credentials else ""
        )
        if "." in credentials and _API_KEY_PREFIX.fullmatch(prefix):
            return {"credential_kind": kind, "api_key_prefix": prefix}
        return {"credential_kind": kind}
    if kind != "Secret":
        return {"credential_kind": kind}
    try:
        payload = credentials.split(" ", 1)[1].split(".")[1]
        claims = json.loads(
            base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        )
    except (IndexError, ValueError):
        claims = None
    if not isinstance(claims, dict):
        return {"credential_kind": kind}
    return {
        "credential_kind": kind,
        "organization_id": claims.get("organization_id"),
        "project_id": claims.get("project_id"),
        "user_id": claims.get("user_id"),
    }


def caller_fields() -> Dict[str, Any]:
    return _credential_fields(getattr(RunningContext.get(), "credentials", None))


_UNSAFE = re.compile(r"[^A-Za-z0-9_.\-]")


def safe_text(value: Any) -> Optional[str]:
    """A log-safe form of text that may come from stored data: 64 characters at most, and
    only letters, digits, "_", "." and "-"."""
    if value is None:
        return None
    return _UNSAFE.sub("?", str(value)[:64])


def log_refused(*, rule: str, field: Optional[str] = None, **details: Any) -> None:
    log.warning(
        "[security] provider setting refused",
        rule=rule,
        field=safe_text(field),
        **{key: safe_text(value) for key, value in details.items()},
        **caller_fields(),
    )


def log_dropped(*, keys: list, field: str) -> None:
    log.warning(
        "[security] provider setting dropped",
        rule="key_not_allowed",
        field=safe_text(field),
        keys=[safe_text(key) for key in keys[:20]],
        dropped_count=len(keys),
        **caller_fields(),
    )
