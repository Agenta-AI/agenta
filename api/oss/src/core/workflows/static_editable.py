"""The fields a project may change on a static workflow, and how its changes combine with
the code version.

A catalogue entry's ``editable`` maps a dotted path (from the root of revision ``data``) to
a merge mode:

- ``replace``: the project stores the value, and a read puts it in place of the code value.
- ``extend``: a keyed list. The project stores only its own items, and a read adds them
  after the code's items. The code's items stay as they are.
- ``override``: a map inside one code item of an ``extend`` list, addressed by the item's
  key (``parameters.agent.tools.agenta_tools.tools``). The project stores the keys whose
  value differs from code, plus earlier stored keys it keeps unchanged, and a read applies
  them to the keys code still has.

Code items and project items never share a key. In ``tools`` the entry type decides the
owner: a project adds only ``gateway_connection`` entries, and code has none. In the other
lists every code item's key starts with a reserved prefix, and a project item's key may not.
A project item that is an ``@ag.embed`` has the key of the item it resolves to.

A project item appears once in its list, and a project integration or MCP server asks or
denies every call (`check_project_items`).

A delta commit that touches a code-owned part is refused. A full-data commit ignores the
code-owned parts it sends, and every tool entry that is not the project's type, because a
client that read the builder before a release sends the older code content back.
"""

import copy
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

from oss.src.core.workflows.change_set import (
    _EMBED_KEY,
    _MISSING,
    _value_at,
    item_key,
)
from oss.src.core.workflows.types import (
    InvalidAgentConfigurationError,
    StaticItemNameReservedError,
    StaticItemNotAllowedError,
    StaticItemNotEditableError,
)

MergeMode = Literal["replace", "override", "extend"]
MERGE_MODES: Tuple[str, ...] = ("replace", "override", "extend")

# The tool entry types a project owns in an `extend` tools list. Code holds none of them.
PROJECT_TOOL_TYPES = frozenset({"gateway_connection"})
# The key prefix of the builder's code items in the other `extend` lists; the builder is the
# only static workflow with `extend` fields. Skill names allow no `_`, so not the platform's
# `__ag__`; a credential's key is an environment variable name. A user never creates an
# `__ag__` drive slug, so the builder's own drives keep theirs.
BUILDER_ITEM_PREFIXES: Dict[str, str] = {
    "skills": "builder-",
    "mcps": "builder-",
    "credentials": "BUILDER_",
    "drives": "__ag__",
}
# The permissions a project item that runs tools may set: the builder runs for every member,
# so a project item never runs a tool without a person's approval.
PROJECT_ITEM_PERMISSIONS = frozenset({"ask", "deny"})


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


def check_code_items(
    *, slug: str, data: Dict[str, Any], editable: Dict[str, MergeMode]
):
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
            prefix = BUILDER_ITEM_PREFIXES.get(list_name)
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
            # Only project-owned items: a code item a release removed stays removed, even
            # when the project stored an override container for it.
            items.extend(
                copy.deepcopy(item)
                for item in stored_items
                if item_key(list_name, item) not in code_keys
                and _owned_by_project(list_name, item)
            )
            if items or _value_at(code, segments) is not _MISSING:
                _set_at(merged, segments, items)
    return merged


def stored_changes(
    *,
    code: Dict[str, Any],
    result: Dict[str, Any],
    previous: Dict[str, Any],
    editable: Dict[str, MergeMode],
    full_data: bool,
) -> Dict[str, Any]:
    """What a project stores for a commit whose result is ``result``: the ``replace``
    values, the ``override`` keys that differ from code or that ``previous`` (the
    project's stored changes before this commit) holds with the same value, and the
    project's own items of each ``extend`` list. A stored override survives a release that
    makes code equal to it, so a later release that changes code again does not undo the
    project's choice.

    Both modes refuse a project item that uses the reserved prefix. A delta (``full_data``
    false) names what it changes, so it is also refused when it changes a code item or adds
    a tool entry of a type the project does not own; `editable_scope` already refused a
    delta outside ``editable``. A full-data commit sends the whole configuration its client
    read, which after a release holds stale code content (older text, or tool entries of an
    older shape); its code-owned parts and its tool entries of other types are ignored."""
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
                previous_items=_list_at(previous, path),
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
    previous_items: List[Any],
    overrides: Dict[str, List[str]],
    strict: bool,
) -> List[Any]:
    list_name = _segments(path)[-1]
    result_keyed = _keyed(list_name, result_items)
    previous_keyed = _keyed(list_name, previous_items)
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
                previous_values=(
                    _value_at(previous_keyed[key], inner)
                    if key in previous_keyed
                    else _MISSING
                ),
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
        if _is_project_item(
            path=path, list_name=list_name, item=item, key=key, strict=strict
        ):
            stored.append(copy.deepcopy(item))
    return stored


def _override_changes(
    *,
    path: str,
    code_values: Any,
    result_values: Any,
    previous_values: Any,
    strict: bool,
) -> Dict:
    """The keys whose value differs from code, or equals the value stored before. A key
    that code does not have, or a code key the result lacks, is refused under ``strict``
    and ignored otherwise."""
    code_values = code_values if isinstance(code_values, dict) else {}
    result_values = result_values if isinstance(result_values, dict) else {}
    previous_values = previous_values if isinstance(previous_values, dict) else {}
    if strict:
        for key in [*code_values, *result_values]:
            if (key in code_values) != (key in result_values):
                raise StaticItemNotEditableError(field=path, item_key=key)
    return {
        key: copy.deepcopy(value)
        for key, value in result_values.items()
        if key in code_values
        and (value != code_values[key] or previous_values.get(key, _MISSING) == value)
    }


def _owned_by_project(list_name: str, item: Any) -> bool:
    """Whether an item that is not a code item is one a project may own."""
    if list_name == "tools":
        return isinstance(item, dict) and item.get("type") in PROJECT_TOOL_TYPES
    prefix = BUILDER_ITEM_PREFIXES.get(list_name)
    key = item_key(list_name, item)
    return prefix is None or key is None or not key.startswith(prefix)


def _is_project_item(
    *, path: str, list_name: str, item: Any, key: Optional[str], strict: bool
) -> bool:
    """Whether a result item that is not a code item is the project's to store. In
    ``tools`` only some entry types are; another type is refused under ``strict`` and
    ignored otherwise. In the other lists a key with the reserved prefix is refused."""
    if list_name == "tools":
        kind = item.get("type") if isinstance(item, dict) else None
        if kind in PROJECT_TOOL_TYPES:
            return True
        if strict:
            raise StaticItemNotEditableError(
                field=path, item_key=key or str(kind), entry_type=str(kind)
            )
        return False
    check_project_item_key(path=path, key=key)
    return True


def check_project_item_key(*, path: str, key: Optional[str]) -> None:
    """Refuse a project item of the ``extend`` list at ``path`` whose key has the
    reserved prefix."""
    prefix = BUILDER_ITEM_PREFIXES.get(_segments(path)[-1])
    if prefix is not None and key is not None and key.startswith(prefix):
        raise StaticItemNameReservedError(
            field=path, item_key=key, reserved_prefix=prefix
        )


def check_project_items(
    *,
    code: Dict[str, Any],
    stored: Dict[str, Any],
    previous: Dict[str, Any],
    editable: Dict[str, MergeMode],
) -> None:
    """Refuse a project item of an ``extend`` list that repeats another item of the merged
    list, or a new or changed integration or MCP server with a permission that is not
    ``ask`` or ``deny``. An unset permission is refused too: it falls back to the run's
    default, which may allow. An item ``previous`` holds unchanged passes the permission
    check, so a stored item keeps saving."""
    for path, mode in editable.items():
        if mode != "extend":
            continue
        list_name = _segments(path)[-1]
        code_keys = set(_keyed(list_name, _list_at(code, path)))
        previous_items = _list_at(previous, path)
        seen_keys: set = set()
        seen_embeds: set = set()
        for item in _list_at(stored, path):
            key = item_key(list_name, item)
            if key in code_keys:
                continue
            embeds = _embed_identifiers(item)
            if (key is not None and key in seen_keys) or embeds & seen_embeds:
                raise StaticItemNotAllowedError(
                    field=path, item_key=key, reason="duplicate"
                )
            if key is not None:
                seen_keys.add(key)
            seen_embeds |= embeds
            if item not in previous_items and not _asks_or_denies(list_name, item):
                raise StaticItemNotAllowedError(
                    field=path, item_key=key, reason="permission_not_allowed"
                )


def _asks_or_denies(list_name: str, item: Any) -> bool:
    """Whether every permission of an integration or MCP server item is ``ask`` or
    ``deny``; true for an item of any other list. An omitted map is empty, and a map that
    is not an object, ``null`` included, is false, so a malformed item is refused like an
    unset permission."""
    if not isinstance(item, dict):
        return True
    if list_name == "tools":
        policy = _map_at(item, "policy")
        permissions = _map_at(policy, "permissions")
        tools = _map_at(permissions, "tools")
        if tools is None:
            return False
        values = [permissions.get("default"), *tools.values()]
    elif list_name == "mcps":
        policy = _map_at(item, "policy")
        tool_permissions = _map_at(policy, "tool_permissions")
        if tool_permissions is None:
            return False
        values = [policy.get("permission"), *tool_permissions.values()]
        if policy.get("new_tool_permission") is not None:
            values.append(policy["new_tool_permission"])
    else:
        return True
    return all(
        isinstance(value, str) and value in PROJECT_ITEM_PERMISSIONS for value in values
    )


def _map_at(container: Optional[Dict[str, Any]], key: str) -> Optional[Dict[str, Any]]:
    """The map at ``key``: empty when ``key`` is omitted, None when ``container`` is None
    or the value is not an object."""
    if container is None:
        return None
    if key not in container:
        return {}
    value = container[key]
    return value if isinstance(value, dict) else None


def new_project_embeds(
    *,
    stored: Dict[str, Any],
    previous: Dict[str, Any],
    editable: Dict[str, MergeMode],
) -> List[Tuple[str, Dict[str, Any]]]:
    """The ``@ag.embed`` items the project stores in the ``extend`` lists that reserve a
    prefix, with each list's path, leaving out those ``previous`` already stored. An embed
    has no key until it is resolved, and its resolved name is the one the run uses, so the
    caller resolves it and checks that name with `check_project_item_key`. An embed already
    stored passes whatever its skill is called now: a later rename in the registry must not
    block every save of the project."""
    found: List[Tuple[str, Dict[str, Any]]] = []
    for path, mode in editable.items():
        if mode != "extend" or _segments(path)[-1] not in BUILDER_ITEM_PREFIXES:
            continue
        known = {
            identifier
            for item in _list_at(previous, path)
            for identifier in _embed_identifiers(item)
        }
        found.extend(
            (path, item)
            for item in _list_at(stored, path)
            if (identifiers := _embed_identifiers(item)) and not identifiers & known
        )
    return found


def _embed_identifiers(item: Any) -> set:
    """The ids and slugs an ``@ag.embed`` item references; empty for any other item."""
    embed = item.get(_EMBED_KEY) if isinstance(item, dict) else None
    references = embed.get("@ag.references") if isinstance(embed, dict) else None
    if not isinstance(references, dict):
        return set()
    return {
        (field, value)
        for reference in references.values()
        if isinstance(reference, dict)
        for field in ("id", "slug")
        if isinstance(value := reference.get(field), str) and value
    }
