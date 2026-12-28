"""Masking of stored HTTP header values, and the rule that keeps them on a write.

Several objects store literal header values that a caller set: a workflow revision's
``data.headers``, an agent MCP server's ``connection.headers``, a gateway endpoint's
``route.headers`` and a webhook subscription's ``data.headers``. A header value is often a
credential, so the API returns every value that is not on a short allow-list masked, with
the same preview the vault uses.

A header map is the ``headers`` map of any dict. On a read every string value in it is
masked, whatever the dict around it looks like, so an unknown shape fails closed. A JSON
schema's ``properties`` (the ``properties`` of a dict that has a ``type``), a workflow's
``schemas``, a webhook's payload and payload template, and the ``meta`` and ``tags`` of an
entity are not walked, so a field named ``headers`` is left alone.

A client reads the masked value and sends it back. ``restore_header_values`` puts the stored
value back in place of a mask, but only from a stored header of the same name, at the same
path (the field names from the root), under the same chain of addresses: every ``base_url``,
``url``, ``uri`` and URL-valued field of the map's own dict and of every dict around it (an
MCP server's headers are bound to the MCP URL and to the workflow URL the configuration is
sent to). In a dict that names no ``base_url``, ``url`` or ``uri`` and does not sit under
``data`` or ``route``, the address is not known, so a mask is kept only while the rest of
that dict is unchanged. A mask that matches nothing is refused. So a mask is never stored
or sent as a value, and a stored value cannot follow a changed address or move to another
field.

Shared by the API (read routes, writes) and the SDK runtime (traces, the inspect answer,
the refusal of masks in a run's inline configuration).
"""

import json
import re
from dataclasses import fields, is_dataclass
from datetime import date, time
from decimal import Decimal
from enum import Enum
from typing import Any, Dict, Iterable, Iterator, List, Mapping, Set, Tuple
from uuid import UUID

# Header names whose values describe the request format, never a credential. Kept short
# on purpose: an unknown header is masked.
PUBLIC_HEADER_NAMES = frozenset(
    {
        "accept",
        "accept-encoding",
        "accept-language",
        "cache-control",
        "content-type",
        "mcp-protocol-version",
        "user-agent",
    }
)

# The text every masked value contains (see `mask_secret_value`).
MASK_MARK = "****"

_DESTINATION_KEYS = ("base_url", "url", "uri")
# Keys whose value is a header owner even when a response dropped its None destination.
_OWNER_PATHS = (("data",), ("route",))

# The dict keys from the root to a header map, list positions left out, so reordering a
# list keeps a value and moving a map to another field does not.
Path = Tuple[str, ...]


class MaskedHeaderValueError(ValueError):
    """A header value is a mask that no stored value of the same address matches."""

    def __init__(self, name: str):
        self.name = name
        super().__init__(
            f"The header {name!r} holds a hidden value that cannot be kept, because "
            "its address or its stored value changed. Enter the header value again."
        )


def mask_secret_value(value: str) -> str:
    """A short, non-reversible display preview like ``sk-****9Qa``.

    Policy: values under 20 characters mask entirely; longer ones disclose at most 3+3
    characters and never more than 25% of the value (so a 20-character value shows 5).
    """
    if len(value) < 20:
        return MASK_MARK

    disclosed = min(6, len(value) // 4)
    prefix = disclosed - disclosed // 2
    suffix = disclosed // 2

    return f"{value[:prefix]}{MASK_MARK}{value[-suffix:]}"


# Added to a typed value in the preview of a change (`mask_typed_revision_data`).
_NEW_VALUE_MARK = " (new value)"
# Every text `mask_secret_value` can return, also with an authorization scheme before it or
# the mark of a new value after it.
_MASK = re.compile(
    r"(?:[A-Za-z]+ )?(?:\*{4}|.{3}\*{4}.{2,3})(?:" + re.escape(_NEW_VALUE_MARK) + r")?",
    re.DOTALL,
)


def is_mask(value: str) -> bool:
    """Whether the text is a mask and not a value. A value that only contains asterisks,
    such as ``account-****-production``, is a value everywhere."""
    return _MASK.fullmatch(value) is not None


def is_public_header(name: str) -> bool:
    return str(name).strip().lower() in PUBLIC_HEADER_NAMES


# Shorter values match ordinary text by coincidence, so an answer is not searched for them.
_MIN_SEARCHED_LENGTH = 8


_AUTHORIZATION_HEADERS = frozenset({"authorization", "proxy-authorization"})
_AUTHORIZATION_SCHEMES = frozenset({"apikey", "basic", "bearer", "token"})


def searched_text(name: str, value: str) -> str:
    """The part of a header value to search an answer for. The scheme of an authorization
    value is dropped (``Bearer sk-x`` gives ``sk-x``), so the bare token is found too. Any
    other value stays whole: its last words can be ordinary text."""
    text = value.strip()
    scheme, _, token = text.partition(" ")
    if token and (
        name.strip().lower() in _AUTHORIZATION_HEADERS
        or scheme.lower() in _AUTHORIZATION_SCHEMES
    ):
        return token.strip()
    return text


def stored_values(headers: Dict[str, str]) -> Tuple[str, ...]:
    """The non-public values of a header map to search an answer for, longest first."""
    found = {
        text
        for name, value in headers.items()
        if not is_public_header(name)
        and len(text := searched_text(name, value)) >= _MIN_SEARCHED_LENGTH
    }
    return tuple(sorted(found, key=len, reverse=True))


# Words that say a stored header holds a credential. `X-Title` or `X-Client-Name` has none.
_CREDENTIAL_WORDS = frozenset(
    {
        "auth",
        "authentication",
        "authorization",
        "bearer",
        "cookie",
        "cookies",
        "credential",
        "credentials",
        "jwt",
        "oauth",
        "passcode",
        "passphrase",
        "passwd",
        "pat",
        "sig",
        "signature",
    }
)
# These also count at the end of a word: `apikey`, `authtoken`.
_CREDENTIAL_WORD_ENDINGS = (
    "key",
    "keys",
    "password",
    "passwords",
    "secret",
    "secrets",
    "token",
    "tokens",
)
# A product name, not a key: the Portkey gateway returns `x-portkey-provider`.
_ORDINARY_WORDS = frozenset({"portkey"})


def is_credential_header(name: str) -> bool:
    """Whether a header's name says that its value is a credential."""
    return any(
        word in _CREDENTIAL_WORDS or word.endswith(_CREDENTIAL_WORD_ENDINGS)
        for word in re.split(r"[^a-z0-9]+", name.lower())
        if word not in _ORDINARY_WORDS
    )


def credential_values(headers: Dict[str, str]) -> Tuple[str, ...]:
    """The ``stored_values`` of the headers whose name says that they hold a credential:
    what an answer that goes back to a caller must not show.

    Narrower than what a read masks. A mask too many on a read costs little, but an answer
    can repeat an app name or a site address, and must stay as it is.
    """
    return stored_values(
        {name: value for name, value in headers.items() if is_credential_header(name)}
    )


def hide_values(value: Any, hidden: Tuple[str, ...]) -> Any:
    """A decoded answer (text or JSON) with every ``hidden`` value in it replaced by the
    mask, so a server that returns the headers it got does not show them to the caller."""
    if not hidden:
        return value
    if isinstance(value, str):
        for text in hidden:
            value = value.replace(text, MASK_MARK)
        return value
    if isinstance(value, (int, float)) and str(value) in hidden:
        return MASK_MARK
    if isinstance(value, list):
        return [hide_values(item, hidden) for item in value]
    if isinstance(value, dict):
        shown: Dict[Any, Any] = {}
        for key, item in value.items():
            new_key = hide_values(key, hidden)
            # Two keys can hide to the same text; no field is dropped.
            while new_key != key and (new_key in shown or new_key in value):
                new_key += MASK_MARK
            shown[new_key] = hide_values(item, hidden)
        return shown
    return value


Address = Tuple[Tuple[str, str], ...]

_URL_VALUE = re.compile(r"\s*[A-Za-z][A-Za-z0-9+.\-]*://\S+\s*")


def _address(value: Dict[str, Any]) -> Address:
    """Every address the dict names: its address keys, and every other field whose whole
    value is a URL. An address key of another type than a string still counts (as its
    text), so adding one changes the address."""
    named = [
        (key, item if isinstance(item, str) else repr(item))
        for key in _DESTINATION_KEYS
        if (item := value.get(key)) is not None
    ]
    others = sorted(
        (str(key), item)
        for key, item in value.items()
        if key not in _DESTINATION_KEYS
        and isinstance(item, str)
        and _URL_VALUE.fullmatch(item)
    )
    return tuple(named + others)


# A credential block whose `headers` map names vault secrets, never values
# (`MCPHeaderSecretRefs`): its names stay readable.
_SECRET_REF_TYPES = frozenset({"header_secret_refs"})


def _has_headers(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("headers"), dict)
        and not (
            isinstance(value.get("type"), str) and value["type"] in _SECRET_REF_TYPES
        )
    )


# Every field of a webhook subscription's or delivery's `data`. A dict with any other key is
# not one, so its payload is walked.
_WEBHOOK_DATA_KEYS = frozenset(
    {
        "auth_mode",
        "error",
        "event_type",
        "event_types",
        "headers",
        "payload",
        "payload_fields",
        "response",
        "url",
    }
)


# The fields of a workflow's `schemas`, each a JSON schema.
_SCHEMAS_KEYS = frozenset({"inputs", "outputs", "parameters"})


def _children(value: Dict[str, Any]) -> Iterator[Tuple[str, Any]]:
    """The dict's children, without a JSON schema's ``properties``, a workflow's
    ``schemas``, a webhook's payload and payload template, and an entity's ``meta`` and
    ``tags``: a ``headers`` key there names a field, not a header map. A write stores
    ``meta`` and ``tags`` as sent, so a mask in them would replace the person's value."""
    skipped: Tuple[str, ...] = ("properties",) if "type" in value else ()
    if "url" in value and _WEBHOOK_DATA_KEYS.issuperset(value):
        skipped = ("payload", "payload_fields")
    if "id" in value:
        skipped += ("meta", "tags")
    for key, item in value.items():
        if key in skipped:
            continue
        if (
            key == "schemas"
            and isinstance(item, dict)
            and _SCHEMAS_KEYS.issuperset(item)
        ):
            continue
        yield key, item


def _masked_headers(headers: Dict[str, Any]) -> Dict[str, Any]:
    return {
        name: (
            mask_secret_value(value)
            if isinstance(value, str) and value and not is_public_header(name)
            else value
        )
        for name, value in headers.items()
    }


def mask_header_values(value: Any) -> Any:
    """A copy of ``value`` with every non-public header value masked.

    Walks nested dicts and lists. Returns the input object itself when nothing in it is a
    header map, so a response without headers is not copied.
    """
    if isinstance(value, list):
        items = [mask_header_values(item) for item in value]
        if all(new is old for new, old in zip(items, value)):
            return value
        return items
    if not isinstance(value, dict):
        return value
    changed = False
    result: Dict[str, Any] = dict(value)
    for key, item in _children(value):
        new = mask_header_values(item)
        if new is not item:
            changed = True
            result[key] = new
    if _has_headers(value):
        result["headers"] = _masked_headers(result["headers"])
        changed = True
    return result if changed else value


def _plain(value: Any) -> Any:
    """A copy of any Python value as dicts, lists and scalars. A value of an unknown type
    becomes the mask, because its text could hold a header value."""
    if isinstance(value, Enum):
        return _plain(value.value)
    if value is None or isinstance(value, (str, int, float)):
        return value
    if isinstance(value, (UUID, date, time, Decimal)):
        return str(value)
    if hasattr(value, "model_dump") and not isinstance(value, type):
        return _plain(value.model_dump(exclude_none=True))
    if is_dataclass(value) and not isinstance(value, type):
        return _plain({item.name: getattr(value, item.name) for item in fields(value)})
    if isinstance(value, Mapping):
        plain = {
            key if isinstance(key, (str, int, float)) else str(key): _plain(item)
            for key, item in value.items()
        }
        headers = plain.get("headers")
        if isinstance(headers, list) and all(
            isinstance(pair, list) and len(pair) == 2 and isinstance(pair[0], str)
            for pair in headers
        ):
            plain["headers"] = dict(headers)
        elif headers is not None and not isinstance(headers, dict):
            plain["headers"] = MASK_MARK
        return plain
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_plain(item) for item in value]
    return MASK_MARK


def mask_recorded_values(value: Any) -> Any:
    """``mask_header_values`` for a trace, which can get any Python value from a handler:
    every non-public header value is masked, whatever its type. Never raises, so one value
    that cannot be read does not stop the recording of the others."""
    try:
        shown = mask_header_values(_plain(value))
        for _, _, owner in _owners(shown):
            for name, header in owner["headers"].items():
                if (
                    header is not None
                    and not isinstance(header, str)
                    and not is_public_header(name)
                ):
                    owner["headers"][name] = MASK_MARK
        return shown
    except Exception:  # pylint: disable=broad-except
        return MASK_MARK


Chain = Tuple[Address, ...]


def _bound_chain(
    owner: Dict[str, Any], chain: Chain, path: Path, *, sent: bool
) -> Chain:
    """The chain a header map's values are bound to. When the owner's address is not known
    (no address key, and not at a place where an address-less owner is known to sit), any
    of its other fields may be the address, so all of them are part of the chain. A stored
    owner is compared as a read shows it. In a ``sent`` one a mask stays as it is, and a
    typed header value is marked, so it differs from every stored one."""
    if any(name in owner for name in _DESTINATION_KEYS) or path[-1:] in _OWNER_PATHS:
        return chain
    rest = {key: item for key, item in owner.items() if key != "headers"}
    shown = _marked(rest) if sent else mask_header_values(rest)
    return chain + ((("", json.dumps(shown, sort_keys=True, default=str)),),)


def _owners(
    value: Any, chain: Chain = (), path: Path = ()
) -> Iterator[Tuple[Chain, Path, Dict[str, Any]]]:
    """Every header map owner in ``value`` with its chain of addresses (outermost first)
    and its path."""
    if isinstance(value, list):
        for item in value:
            yield from _owners(item, chain, path)
    elif isinstance(value, dict):
        address = _address(value)
        if address:
            chain = chain + (address,)
        if _has_headers(value):
            yield chain, path, value
        for child_key, item in _children(value):
            yield from _owners(item, chain, path + (child_key,))


def has_masked_header_values(value: Any) -> bool:
    """Whether any header value in ``value`` is a mask."""
    return any(
        isinstance(header, str) and is_mask(header)
        for _, _, owner in _owners(value)
        for header in owner["headers"].values()
    )


Slot = Tuple[Chain, Path, str]


def _stored_values(priors: Iterable[Any]) -> List[Dict[Slot, Set[Tuple[Chain, str]]]]:
    """Per prior object: (destination chain, path, lowercased header name) -> stored values,
    each with the chain it is bound to. A stored value that is itself a mask (a prior read
    without the grant) is no value and is left out."""
    found = []
    for prior in priors:
        values: Dict[Slot, Set[Tuple[Chain, str]]] = {}
        for chain, path, owner in _owners(prior):
            bound = _bound_chain(owner, chain, path, sent=False)
            for name, header in owner["headers"].items():
                if isinstance(header, str) and header and not is_mask(header):
                    slot = (chain, path, name.strip().lower())
                    values.setdefault(slot, set()).add((bound, header))
        found.append(values)
    return found


def restore_header_values(value: Any, *, priors: Iterable[Any]) -> Any:
    """A copy of ``value`` where each masked header value is the stored value it masks.

    ``priors`` are stored objects in order of preference (for a revision: the target
    variant's head first). A mask is replaced by the value of the FIRST prior that holds a
    value of the same destination chain, path and header name whose mask equals it. Two
    different values with the same mask can only be told apart by their place in a list, so
    they are kept when the whole list comes back as a read showed it, and refused otherwise.

    Raises :class:`MaskedHeaderValueError` when a value is a mask and no prior
    resolves it. Returns ``value`` itself when it holds no masked value.
    """
    if not has_masked_header_values(value):
        return value
    priors = list(priors)
    stored = _stored_values(priors)

    def _resolve(
        slot: Slot, bound: Chain, masked: str, name: str, twins: List[Any]
    ) -> str:
        for values, twin in zip(stored, twins):
            matches = {
                (chain, header)
                for chain, header in values.get(slot, ())
                if mask_secret_value(header) == masked
            }
            if len({header for _, header in matches}) > 1:
                if _has_headers(twin) and (bound, twin["headers"].get(name)) in matches:
                    return twin["headers"][name]
                raise MaskedHeaderValueError(name)
            for chain, header in matches:
                if chain == bound:
                    return header
        raise MaskedHeaderValueError(name)

    def _walk(item: Any, chain: Chain, path: Path, twins: List[Any]) -> Any:
        if isinstance(item, list):
            unchanged = [
                twin
                if isinstance(twin, list) and mask_header_values(twin) == item
                else [None] * len(item)
                for twin in twins
            ]
            return [
                _walk(entry, chain, path, [twin[index] for twin in unchanged])
                for index, entry in enumerate(item)
            ]
        if not isinstance(item, dict):
            return item
        address = _address(item)
        if address:
            chain = chain + (address,)
        walked = dict(item)
        for child_key, entry in _children(item):
            walked[child_key] = _walk(
                entry,
                chain,
                path + (child_key,),
                [
                    twin.get(child_key) if isinstance(twin, dict) else None
                    for twin in twins
                ],
            )
        if _has_headers(walked):
            bound = _bound_chain(item, chain, path, sent=True)
            headers = {}
            for name, header in walked["headers"].items():
                if isinstance(header, str) and is_mask(header):
                    header = _resolve(
                        (chain, path, name.strip().lower()), bound, header, name, twins
                    )
                headers[name] = header
            walked["headers"] = headers
        return walked

    return _walk(value, (), (), priors)


def restore_data_header_values(edit: Any, *, stored: Any) -> Any:
    """``edit`` (a model with ``data``) with masked header values in ``data`` replaced by
    the values in ``stored.data``, the row the edit replaces.

    ``stored`` is None on a create: a mask there is refused, because there is no stored
    value it may stand for.
    """
    data = getattr(edit, "data", None)
    if data is None:
        return edit
    dumped = {"data": data.model_dump(mode="json", exclude_none=True)}
    if not has_masked_header_values(dumped):
        return edit
    stored_data = getattr(stored, "data", None) if stored is not None else None
    priors = (
        [{"data": stored_data.model_dump(mode="json", exclude_none=True)}]
        if stored_data is not None
        else []
    )
    restored = restore_header_values(dumped, priors=priors)["data"]
    return edit.model_copy(update={"data": type(data).model_validate(restored)})


def _as_data(prior: Any) -> Any:
    if isinstance(prior, list):
        return [{"data": item} for item in prior]
    return {"data": prior}


def mask_revision_data(data: Dict[str, Any]) -> Dict[str, Any]:
    """``mask_header_values`` for a revision's ``data`` dict, which is a header owner by
    its place even when it names no address."""
    return mask_header_values({"data": data})["data"]


def _marked(value: Any) -> Any:
    """``value`` with its masks as they are, and every typed header value masked and marked
    as new."""
    shown = mask_header_values(value)
    for (_, _, owner), (_, _, masked) in zip(_owners(value), _owners(shown)):
        for name, header in owner["headers"].items():
            if (
                isinstance(header, str)
                and header
                and not is_mask(header)
                and not is_public_header(name)
            ):
                masked["headers"][name] += _NEW_VALUE_MARK
            else:
                masked["headers"][name] = header
    return shown


def mask_typed_revision_data(data: Dict[str, Any]) -> Dict[str, Any]:
    """``mask_revision_data`` for a change before its masks are restored, with every header
    value the caller typed marked as new. A review then shows a replaced value also when
    both values have the same mask. The mark never depends on a stored value, so it does
    not say whether a typed value equals one."""
    return _marked({"data": data})["data"]


def has_masked_revision_data(data: Dict[str, Any]) -> bool:
    return has_masked_header_values({"data": data})


def restore_revision_data(
    data: Dict[str, Any], *, priors: Iterable[Any]
) -> Dict[str, Any]:
    """``restore_header_values`` for a revision's ``data`` dict. Each prior is a stored
    ``data`` dict, or a list of them that counts as one prior."""
    return restore_header_values(
        {"data": data}, priors=[_as_data(prior) for prior in priors]
    )["data"]
