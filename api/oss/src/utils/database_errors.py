"""Which database errors a new try can outlast."""

from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

# Postgres SQLSTATEs a retry can outlast: connection exceptions (08),
# insufficient resources (53), operator intervention such as a shutdown or a
# failover (57), a serialization failure or deadlock, and a write that reached
# a primary demoted to read-only during a failover. asyncpg raises these as a
# plain `DBAPIError`, often with the connection still open.
_TRANSIENT_SQLSTATE_CLASSES = ("08", "53", "57")
_TRANSIENT_SQLSTATES = ("40001", "40P01", "25006")


def is_transient_database_error(error: BaseException) -> bool:
    if isinstance(
        error,
        (
            # asyncpg raises a refused or lost connection as an OSError. TimeoutError
            # and ConnectionError are OSError subclasses.
            OSError,
            OperationalError,
            InterfaceError,
            # No connection free in the pool before the checkout timeout.
            PoolTimeoutError,
        ),
    ):
        return True
    if isinstance(error, DBAPIError):
        sqlstate = str(getattr(error.orig, "sqlstate", None) or "")
        return (
            bool(error.connection_invalidated)
            or sqlstate[:2] in _TRANSIENT_SQLSTATE_CLASSES
            or sqlstate in _TRANSIENT_SQLSTATES
        )
    return False
