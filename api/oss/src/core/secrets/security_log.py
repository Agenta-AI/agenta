"""The log lines of refused values, refused data keys and unchecked deletes, and the name of
this process in them. A line names the caller, the place and the reason, never a value or a
key."""

from typing import Any, Dict

from oss.src.core.access.context import get_request_access
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# The start check of each process sets it.
_workload = "unknown"


def set_workload(name: str) -> None:
    global _workload
    _workload = name


def get_workload() -> str:
    return _workload


def log_refusal(reason: str, **place: Any) -> None:
    log.warning("[secrets] refused", reason=reason, **_fields(place))


def log_unchecked_delete(**place: Any) -> None:
    log.warning(
        "[secrets] deleting a value that does not open, without the check of a managed "
        "secret",
        **_fields(place),
    )


def _fields(place: Dict[str, Any]) -> Dict[str, Any]:
    access = get_request_access()
    fields = {
        "workload": _workload,
        "principal_id": str(access.principal.id) if access else None,
    }
    for name, value in place.items():
        if value is None:
            continue
        is_list = isinstance(value, (list, tuple))
        fields[name] = [str(item) for item in value] if is_list else str(value)
    return fields
