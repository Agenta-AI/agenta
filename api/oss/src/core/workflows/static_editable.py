"""The fields a project may change on a static workflow, and how its changes combine with
the code version.

A catalogue entry's ``editable`` maps a dotted path (from the root of revision ``data``) to
a merge mode:

- ``replace``: the project stores the value, and a read puts it in place of the code value.
- ``extend``: a keyed list. The project stores only its own items, and a read adds them
  after the code's items. The code's items stay as they are.
- ``override``: a map inside one code item of an ``extend`` list, addressed by the item's
  key (``parameters.agent.tools.agenta_tools.tools``). The project stores only the keys
  whose value differs from code, and a read applies them to the keys code still has.

Code items and project items never share a key. In ``tools`` the entry type decides the
owner: a project adds only ``gateway_connection`` entries, and code has none. In the other
lists every code item's key starts with a reserved prefix, and a project item's key may not.

A delta commit that touches a code-owned part is refused. A full-data commit ignores the
code-owned parts it sends, because a client that read the builder before a release sends
the older code content back.
"""

import copy
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

from oss.src.core.workflows.change_set import _MISSING, _value_at, item_key
from oss.src.core.workflows.types import (
    InvalidAgentConfigurationError,
    StaticFieldNotEditableError,
    StaticItemNameReservedError,
    StaticItemNotEditableError,
)

MergeMode = Literal["replace", "override", "extend"]
MERGE_MODES: Tuple[str, ...] = ("replace", "override", "extend")

# The tool entry types a project owns in an `extend` tools list. Code holds none of them.
PROJECT_TOOL_TYPES = frozenset({"gateway_connection"})
# The key prefix of the code's items in the other `extend` lists. Skill names allow no `_`,
# so not the platform's `__ag__`; a credential's key is an environment variable name.
RESERVED_ITEM_PREFIXES: Dict[str, str] = {
    "skills": "builder-",
    "mcps": "builder-",
    "credentials": "BUILDER_",
}


def _segments(path: str) -> List[str]:
    return path.split(".")


def _set_at(tree: Dict[str, Any], path: Sequence[str], value: Any) -> None:
    node = tree
    for key in path[:-1]:
        child = node.get(key)
        if not isinstance(child, dict):
            child = {}
            node[key] = child
        node = child
    node[path[-1]] = value


def _overrides_in(
    editable: Dict[str, MergeMode], list_path: str
) -> Dict[str, List[str]]:
    """The ``override`` paths inside the items of one ``extend`` list: item key -> the
    path inside that item."""
    prefix = _segments(list_path)
    found: Dict[str, List[str]] = {}
    for path, mode in editable.items():
        segments = _segments(path)
        if mode == "override" and segments[: len(prefix)] == prefix:
            found[segments[len(prefix)]] = segments[len(prefix) + 1 :]
    return found


def _list_at(tree: Dict[str, Any], path: str) -> List[Any]:
    value = _value_at(tree, _segments(path))
    if value is _MISSING or value is None:
        return []
    if not isinstance(value, list):
        raise InvalidAgentConfigurationError(issues=[f"{path} must be a list."])
    return value


def _keyed(list_name: str, items: List[Any]) -> Dict[str, Any]:
    return {
        key: item for item in items if (key := item_key(list_name, item)) is not None
    }


def _without(item: Any, inner: List[str]) -> Any:
    """The item with the value at ``inner`` taken out, to compare the rest of it."""
    if not inner or not isinstance(item, dict):
        return item
    copied = copy.deepcopy(item)
    node = copied
    for key in inner[:-1]:
        node = node.get(key) if isinstance(node, dict) else None
    if isinstance(node, dict):
        node.pop(inner[-1], None)
    return copied


def check_code_items(*, slug: str, data: Dict[str, Any], editable: Dict[str, Any]):
    """The catalogue check of a code version: under each ``extend`` list, every code item
    has a key and is one a project could never add."""
    for path, mode in editable.items():
        if mode != "extend":
            continue
        list_name = _segments(path)[-1]
        for item in _list_at(data, path):
            key = item_key(list_name, item)
            if key is None:
                raise ValueError(
                    f"Static workflow {slug!r}: an item of {path} has no key."
                )
            if list_name == "tools":
                if item.get("type") in PROJECT_TOOL_TYPES:
                    raise ValueError(
                        f"Static workflow {slug!r}: {path} item {key!r} has a type that "
                        "only a project may add."
                    )
                continue
            prefix = RESERVED_ITEM_PREFIXES.get(list_name)
            if prefix is None or not key.startswith(prefix):
                raise ValueError(
                    f"Static workflow {slug!r}: {path} item {key!r} must start with "
                    f"{prefix!r}."
                )


def merge_stored(
    *, code: Dict[str, Any], stored: Dict[str, Any], editable: Dict[str, MergeMode]
) -> Dict[str, Any]:
    """The data a read answers: the code version with the project's stored changes on
    top. An override of a key that code no longer has is ignored."""
    merged = copy.deepcopy(code)
    for path, mode in editable.items():
        segments = _segments(path)
        if mode == "replace":
            value = _value_at(stored, segments)
            if value is not _MISSING:
                _set_at(merged, segments, copy.deepcopy(value))
        elif mode == "extend":
            list_name = segments[-1]
            code_items = _list_at(code, path)
            code_keys = set(_keyed(list_name, code_items))
            stored_items = _list_at(stored, path)
            items = copy.deepcopy(code_items)
            for key, inner in _overrides_in(editable, path).items():
                stored_item = _keyed(list_name, stored_items).get(key)
                target = _keyed(list_name, items).get(key)
                values = _value_at(stored_item, inner) if stored_item else _MISSING
                current = _value_at(target, inner) if target else _MISSING
                if isinstance(values, dict) and isinstance(current, dict):
                    current.update(
                        {k: copy.deepcopy(v) for k, v in values.items() if k in current}
                    )
            items.extend(
                copy.deepcopy(item)
                for item in stored_items
                if item_key(list_name, item) not in code_keys
            )
            if items or _value_at(code, segments) is not _MISSING:
                _set_at(merged, segments, items)
    return merged


def stored_changes(
    *,
    code: Dict[str, Any],
    result: Dict[str, Any],
    editable: Dict[str, MergeMode],
    full_data: bool,
) -> Dict[str, Any]:
    """What a project stores for a commit whose result is ``result``: the ``replace``
    values, the ``override`` keys that differ from code, and the project's own items of
    each ``extend`` list.

    Both modes refuse a project item that uses the reserved prefix, and a tool entry of a
    type the project does not own. A delta (``full_data`` false) names what it changes,
    so it is also refused when it changes a field outside ``editable`` or a code item. A
    full-data commit sends the whole configuration its client read, which after a release
    holds stale code content; its code-owned parts are ignored whatever they hold."""
    if not full_data:
        _reject_other_fields(code=code, result=result, editable=editable)
    stored: Dict[str, Any] = {}
    for path, mode in editable.items():
        segments = _segments(path)
        if mode == "replace":
            value = _value_at(result, segments)
            if value is not _MISSING:
                _set_at(stored, segments, copy.deepcopy(value))
        elif mode == "extend":
            items = _extend_changes(
                path=path,
                code_items=_list_at(code, path),
                result_items=_list_at(result, path),
                overrides=_overrides_in(editable, path),
                strict=not full_data,
            )
            if items:
                _set_at(stored, segments, items)
    return stored


def _extend_changes(
    *,
    path: str,
    code_items: List[Any],
    result_items: List[Any],
    overrides: Dict[str, List[str]],
    strict: bool,
) -> List[Any]:
    list_name = _segments(path)[-1]
    result_keyed = _keyed(list_name, result_items)
    stored: List[Any] = []
    for key, code_item in _keyed(list_name, code_items).items():
        result_item = result_keyed.get(key)
        inner = overrides.get(key, [])
        if strict and (
            result_item is None
            or _without(result_item, inner) != _without(code_item, inner)
        ):
            raise StaticItemNotEditableError(field=path, item_key=key)
        if inner and result_item is not None:
            changed = _override_changes(
                path=".".join([path, key, *inner]),
                code_values=_value_at(code_item, inner),
                result_values=_value_at(result_item, inner),
                strict=strict,
            )
            if changed:
                container = copy.deepcopy(result_item)
                _set_at(container, inner, changed)
                stored.append(container)

    code_keys = set(_keyed(list_name, code_items))
    for item in result_items:
        key = item_key(list_name, item)
        if key in code_keys:
            continue
        _check_project_item(path=path, list_name=list_name, item=item, key=key)
        stored.append(copy.deepcopy(item))
    return stored


def _override_changes(
    *, path: str, code_values: Any, result_values: Any, strict: bool
) -> Dict:
    """The keys whose value differs from code. A key that code does not have, or a code
    key the result lacks, is refused under ``strict`` and ignored otherwise."""
    code_values = code_values if isinstance(code_values, dict) else {}
    result_values = result_values if isinstance(result_values, dict) else {}
    if strict:
        for key in [*code_values, *result_values]:
            if (key in code_values) != (key in result_values):
                raise StaticItemNotEditableError(field=path, item_key=key)
    return {
        key: copy.deepcopy(value)
        for key, value in result_values.items()
        if key in code_values and value != code_values[key]
    }


def _check_project_item(*, path: str, list_name: str, item: Any, key: Optional[str]):
    if list_name == "tools":
        kind = item.get("type") if isinstance(item, dict) else None
        if kind not in PROJECT_TOOL_TYPES:
            raise StaticItemNotEditableError(
                field=path,
                item_key=key or str(kind),
                message=(
                    f"Only {', '.join(sorted(PROJECT_TOOL_TYPES))} entries can be added "
                    f"to '{path}'; '{key or kind}' is a {kind} entry."
                ),
            )
        return
    prefix = RESERVED_ITEM_PREFIXES.get(list_name)
    if prefix is not None and key is not None and key.startswith(prefix):
        raise StaticItemNameReservedError(
            field=path, item_key=key, reserved_prefix=prefix
        )


def _reject_other_fields(
    *, code: Dict[str, Any], result: Dict[str, Any], editable: Dict[str, MergeMode]
) -> None:
    """Refuse a result whose ``parameters`` differ from code outside the editable fields.
    Only ``parameters`` is compared: the rest of ``data`` is never stored."""
    skipped = [
        tuple(_segments(path))
        for path, mode in editable.items()
        if mode != "override"  # inside an `extend` list, checked with it
    ]
    changed = _first_difference(
        code.get("parameters", _MISSING),
        result.get("parameters", _MISSING),
        path=("parameters",),
        skipped=skipped,
    )
    if changed is not None:
        raise StaticFieldNotEditableError(
            field=".".join(changed), editable=list(editable)
        )


def _first_difference(
    code: Any, result: Any, *, path: Tuple[str, ...], skipped: List[Tuple[str, ...]]
) -> Optional[Tuple[str, ...]]:
    if path in skipped:
        return None
    above_editable = any(other[: len(path)] == path for other in skipped)
    if above_editable and isinstance(code, dict) and isinstance(result, dict):
        for key in [*code, *(k for k in result if k not in code)]:
            found = _first_difference(
                code.get(key, _MISSING),
                result.get(key, _MISSING),
                path=(*path, key),
                skipped=skipped,
            )
            if found is not None:
                return found
        return None
    if above_editable and code is _MISSING and isinstance(result, dict):
        return _first_difference({}, result, path=path, skipped=skipped)
    return None if code == result else path
