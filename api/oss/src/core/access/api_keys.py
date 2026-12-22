"""API key material and the cached state of an authenticated key.

A key is `<prefix>.<secret>`; the database stores `<prefix>.<sha256(secret)>`. The auth
middleware caches what it read for a key under that stored value, so a key delete can
replace the entry with a refusal without knowing the secret. A personal key's principal is its user and
a service key's is its account: neither record goes away with the key, so this entry is
what a key delete must clear.

Three kinds of key, by two columns: a service key (`service_account_id` set), a personal
key (`is_personal`, set only by this release's code), and a legacy key (neither: made
before this release, or by an old pod during the rollout), which acts as its creator as
before, with no private reads and no ownership.
"""

import hashlib
import time
import secrets
import string
from typing import Iterable, Optional, Tuple

from oss.src.utils.caching import (
    AGENTA_CACHE_TTL,
    delete_cache_many_if_equal,
    set_cache,
    set_cache_many,
)
from oss.src.utils.env import env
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


def split_api_key_token(token: str) -> Optional[Tuple[str, str]]:
    """(prefix, secret) of a presented key, or `None` when it is not `<prefix>.<secret>`.
    A `Bearer ` before the prefix is ignored, as before."""

    try:
        head, secret = token.split(".", 1)
    except ValueError:
        return None
    prefix = head.split(" ")[-1] if "Bearer" in head else head
    return prefix, secret


def hashed_key_of_token(token: str) -> Optional[str]:
    """The stored form of a presented key, or `None` when it is not `<prefix>.<secret>`."""

    parts = split_api_key_token(token)
    if parts is None:
        return None
    prefix, secret = parts
    return hash_api_key(prefix=prefix, secret=secret)


def api_key_state_cache_key(hashed_key: str) -> dict:
    return {"hashed_key": hashed_key}


async def undo_api_key_refusals(
    *, hashed_keys: Iterable[Optional[str]], attempt: str
) -> None:
    await delete_cache_many_if_equal(
        namespace=API_KEY_STATE_NAMESPACE,
        keys=[api_key_state_cache_key(key) for key in hashed_keys if key],
        value={"deny": True, "attempt": attempt},
    )


async def deny_api_key_states(
    *, hashed_keys: Iterable[Optional[str]], attempt: Optional[str] = None
) -> bool:
    """Replace the cached middleware state of each key with a refusal, on a key delete.
    A request that read the key before the delete writes its state only where no entry
    exists (`set_cache(nx=True)` in the middleware), so it cannot put the deleted key
    back. With `attempt` the refusal is provisional: the delete is not committed yet, and
    the middleware asks the database. Returns False when a write failed."""

    keys = [api_key_state_cache_key(key) for key in hashed_keys if key]
    if not keys:
        return True
    value = {"deny": True, "attempt": attempt} if attempt else {"deny": True}
    if len(keys) > 1:
        return await set_cache_many(
            namespace=API_KEY_STATE_NAMESPACE, keys=keys, value=value
        )
    written = await set_cache(
        namespace=API_KEY_STATE_NAMESPACE,
        key=keys[0],
        value=value,
        release_lock=False,
    )
    return written is True or not env.agenta.api.caching.enabled


# A refusal lives AGENTA_CACHE_TTL seconds from its write. The commit must come while
# every refusal of the delete has at least half of that left, so a request that read a
# key before the commit still finds the refusal when it writes its state.
_REFUSAL_COMMIT_BUDGET_SECONDS = AGENTA_CACHE_TTL / 2


class ApiKeyStatesUnavailable(Exception):
    """The cached key states could not be updated, so a key delete was rolled back."""


async def commit_key_delete(
    session,
    *,
    hashed_keys: Iterable[Optional[str]],
) -> None:
    """Commit a transaction that deleted the keys `hashed_keys`, after a refusal is in
    the cached state of each. A request that reads a key before the commit then finds
    the refusal and cannot cache the key as valid.

    On a pre-commit failure, remove this attempt's refusals after rollback.
    Once commit starts, keep them because the database outcome may be unknown. They are
    provisional, so one that stays never refuses a key that the database still has.

    The commit must come within `_REFUSAL_COMMIT_BUDGET_SECONDS` of the first refusal;
    a slower delete rolls back and raises `ApiKeyStatesUnavailable`. After the commit the
    refusals are written once more, so each lives a full TTL from the commit for a
    request that read its key before the commit. A failure of that write is logged.

    A stop halfway could leave refusals on keys that were not deleted, so each route
    that ends here carries `finishes_before_cancel`."""

    hashed_keys = [hashed_key for hashed_key in hashed_keys if hashed_key]
    # A delete that the database refuses fails here, before any refusal is written.
    await session.flush()

    attempt = secrets.token_hex(16)
    committing = False
    started = time.monotonic()
    try:
        if not await deny_api_key_states(hashed_keys=hashed_keys, attempt=attempt):
            raise ApiKeyStatesUnavailable()
        if time.monotonic() - started > _REFUSAL_COMMIT_BUDGET_SECONDS:
            raise ApiKeyStatesUnavailable()
        committing = True
        await session.commit()
    except BaseException:
        try:
            await session.rollback()
        finally:
            # Also when the rollback fails: nothing was committed.
            if not committing:
                await undo_api_key_refusals(hashed_keys=hashed_keys, attempt=attempt)
        raise
    if not await deny_api_key_states(hashed_keys=hashed_keys):
        log.warning(
            "[access] api key state refusal rewrite failed after a delete",
            api_key_count=len(hashed_keys),
        )
