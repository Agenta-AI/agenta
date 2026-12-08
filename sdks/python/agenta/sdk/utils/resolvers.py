"""Lightweight JSON Path / JSON Pointer / dot-notation resolution helpers.

These live in ``agenta.sdk.utils`` (not ``agenta.sdk.workflows.handlers``)
so that API-side code can import them without pulling in the full
``agenta`` package initialisation chain (which eagerly loads LiteLLM).
"""

from collections.abc import Callable
from typing import Any, Dict, Optional

from agenta.sdk.utils.lazy import _load_jsonpath
from agenta.sdk.utils.logging import get_module_logger

log = get_module_logger(__name__)

MAX_RESOLVE_DEPTH = 10


# ========= Scheme detection =========


def detect_scheme(expr: str) -> str:
    """Return 'json-path', 'json-pointer', or 'dot-notation' based on the placeholder prefix."""
    if expr.startswith("$"):
        return "json-path"
    if expr.startswith("/"):
        return "json-pointer"
    return "dot-notation"


# ========= Resolvers =========
#
# Exception convention (consistent across all three resolvers):
#   - Absence (key / path / pointer does not resolve) -> KeyError
#   - Malformed expression                            -> ValueError
#   - Missing optional dependency                     -> ImportError


def resolve_dot_notation(expr: str, data: dict) -> object:
    if not expr:
        # Treat empty ``{{}}`` as an unresolvable reference. Without this the
        # ``split(".")`` loop would never run and ``cur`` would still be the
        # whole context dict, so the rendered prompt would silently contain a
        # JSON dump of every variable the runtime has access to.
        raise KeyError("Empty variable reference is not allowed (e.g. '{{}}')")
    if "[" in expr or "]" in expr:
        raise ValueError(f"Bracket syntax is not supported in dot-notation: {expr!r}")

    # First, check if the expression exists as a literal key (e.g., "topic.story" as a single key)
    # This allows users to use dots in their variable names without nested access
    if expr in data:
        return data[expr]

    # If not found as a literal key, try to parse as dot-notation path
    tokens = [p for p in expr.split(".") if p]
    if not tokens:
        raise KeyError("Empty variable reference is not allowed (e.g. '{{}}', '{{.}}')")

    cur = data
    for token in tokens:
        if isinstance(cur, list) and token.isdigit():
            idx = int(token)
            if idx >= len(cur):
                raise KeyError(f"Index {idx} out of range while resolving {expr!r}")
            cur = cur[idx]
        else:
            if not isinstance(cur, dict):
                raise KeyError(
                    f"Cannot access key {token!r} on non-dict while resolving {expr!r}"
                )
            if token not in cur:
                raise KeyError(f"Missing key {token!r} while resolving {expr!r}")
            cur = cur[token]
    return cur


def resolve_json_path(expr: str, data: dict) -> object:
    json_path, _ = _load_jsonpath()
    if json_path is None:
        raise ImportError("python-jsonpath is required for json-path ($...)")

    if not (expr == "$" or expr.startswith("$.") or expr.startswith("$[")):
        raise ValueError(
            f"Invalid json-path expression {expr!r}. "
            "Must start with '$', '$.' or '$[' (no implicit normalization)."
        )

    results = json_path.findall(expr, data)
    if not results:
        raise KeyError(f"JSONPath {expr!r} matched no values")
    return results[0] if len(results) == 1 else results


def resolve_json_pointer(expr: str, data: Dict[str, Any]) -> Any:
    """Resolve a JSON Pointer; raises KeyError if the pointer does not resolve."""
    _, json_pointer = _load_jsonpath()
    if json_pointer is None:
        raise ImportError("python-jsonpath is required for json-pointer (/...)")
    try:
        return json_pointer(expr).resolve(data)
    except Exception as e:
        # python-jsonpath raises its own JSONPointerResolutionError family on
        # absence; normalize to KeyError so callers can rely on one contract.
        raise KeyError(f"JSON Pointer {expr!r} did not resolve: {e}") from e


def resolve_any(expr: str, data: Dict[str, Any]) -> Any:
    """Dispatch to the right resolver based on detected scheme."""
    scheme = detect_scheme(expr)
    if scheme == "json-path":
        return resolve_json_path(expr, data)
    if scheme == "json-pointer":
        return resolve_json_pointer(expr, data)
    return resolve_dot_notation(expr, data)


def resolve_json_selector(value: Any, data: Dict[str, Any]) -> Any:
    """Resolve a value that may be a JSON Path or JSON Pointer expression.

    - Strings starting with ``$`` are resolved as JSON Path against *data*.
    - Strings starting with ``/`` are resolved as JSON Pointer against *data*.
    - Everything else (plain strings, numbers, dicts, ...) is returned as-is.

    On resolution failure (missing library, invalid syntax, missing path, etc.),
    this helper returns ``None`` instead of raising, as expected by webhook
    callers and design spec.
    """
    if isinstance(value, str):
        try:
            if value.startswith("$"):
                return resolve_json_path(value, data)
            if value.startswith("/"):
                return resolve_json_pointer(value, data)
        except Exception as exc:
            log.debug("Failed to resolve JSON selector %r: %s", value, exc)
            return None
    return value


def resolve_target_fields(
    template: Any,
    context: Dict[str, Any],
    *,
    is_selector: Optional[Callable[[str], bool]] = None,
    _depth: int = 0,
) -> Any:
    """Resolve a template into a target by resolving its selector leaves.

    Walks ``template`` (arbitrary JSON); each leaf is passed through
    ``resolve_json_selector`` against *context* (``$``/``/`` selectors resolved,
    everything else returned literally). Null-on-miss, depth-capped at
    ``MAX_RESOLVE_DEPTH``.
    """
    if _depth > MAX_RESOLVE_DEPTH:
        return None
    if isinstance(template, dict):
        return {
            k: resolve_target_fields(
                v, context, is_selector=is_selector, _depth=_depth + 1
            )
            for k, v in template.items()
        }
    if isinstance(template, list):
        return [
            resolve_target_fields(
                item, context, is_selector=is_selector, _depth=_depth + 1
            )
            for item in template
        ]
    if (
        isinstance(template, str)
        and is_selector is not None
        and not is_selector(template)
    ):
        return template
    try:
        return resolve_json_selector(template, context)
    except Exception:
        return None
