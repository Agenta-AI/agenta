import contextvars
from contextlib import contextmanager


# `AGENTA_CRYPT_KEY` for the code that reads and writes the old format of stored secrets.
crypt_key_context = contextvars.ContextVar("crypt_key_context", default=None)


@contextmanager
def set_crypt_key(crypt_key):
    """Set `AGENTA_CRYPT_KEY` for the reads and writes inside the block."""

    token = crypt_key_context.set(crypt_key)
    try:
        yield
    finally:
        crypt_key_context.reset(token)


def get_crypt_key():
    """The value set by `set_crypt_key`. Raises ValueError outside of one."""

    crypt_key = crypt_key_context.get()
    if crypt_key is None:
        raise ValueError("The crypt key must be set in the context.")
    return crypt_key
