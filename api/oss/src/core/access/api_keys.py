"""API key material and the cached state of an authenticated key.

A key is `<prefix>.<secret>`; the database stores `<prefix>.<sha256(secret)>`. The auth
middleware caches what it read for a key under that stored value, so a key delete can
clear the entry without knowing the secret. A personal key's principal is its user and
a service key's is its account: neither record goes away with the key, so this entry is
what a key delete must clear.

Three kinds of key, by two columns: a service key (`service_account_id` set), a personal
key (`is_personal`, set only by this release's code), and a legacy key (neither: made
before this release, or by an old pod during the rollout), which acts as its creator as
before, with no private reads and no ownership.
"""

import hashlib
import secrets
import string
from typing import Iterable, Optional, Tuple

from oss.src.utils.caching import invalidate_cache
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

API_KEY_STATE_NAMESPACE = "verify_api_key"

_PREFIX_ALPHABET = string.ascii_letters + string.digits
_PREFIX_LENGTH = 8


def new_api_key_prefix() -> str:
    return "".join(secrets.choice(_PREFIX_ALPHABET) for _ in range(_PREFIX_LENGTH))


def hash_api_key(*, prefix: str, secret: str) -> str:
    """The stored form of a key: its prefix and the hash of its secret."""

    return f"{prefix}.{hashlib.sha256(secret.encode()).hexdigest()}"


def new_api_key(*, prefix: str) -> Tuple[str, str]:
    """(stored hashed key, raw key shown once)."""

    secret = secrets.token_hex(32)
    return hash_api_key(prefix=prefix, secret=secret), f"{prefix}.{secret}"


def hashed_key_of_token(token: str) -> Optional[str]:
    """The stored form of a presented key, or `None` when it is not `<prefix>.<secret>`.
    A `Bearer ` before the prefix is ignored, as before."""

    try:
        head, secret = token.split(".", 1)
    except ValueError:
        return None
    prefix = head.split(" ")[-1] if "Bearer" in head else head
    return hash_api_key(prefix=prefix, secret=secret)


def api_key_state_cache_key(hashed_key: str) -> dict:
    return {"hashed_key": hashed_key}


async def invalidate_api_key_states(*, hashed_keys: Iterable[Optional[str]]) -> None:
    """After a key delete committed: the cached middleware state of each key. A failure
    is logged; the entry then expires with its TTL."""

    for hashed_key in hashed_keys:
        if not hashed_key:
            continue
        try:
            await invalidate_cache(
                namespace=API_KEY_STATE_NAMESPACE,
                key=api_key_state_cache_key(hashed_key),
            )
        except Exception:  # pylint: disable=broad-exception-caught
            log.warning("[access] api key state invalidation failed")
