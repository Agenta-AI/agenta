"""What a read route may show of a channel connection's `data`."""

from typing import Optional

from oss.src.core.channels.dtos import ChannelConnection
from oss.src.core.secrets.redaction import mask_secret_value


# `data` keys the platform mints at connect time and shows once, in the create response.
# Reads return them masked (`public_connection`), and an edit never changes them, so a
# form that sends the masked value back cannot overwrite the stored one.
ONE_TIME_DATA_KEYS = ("webhook_verify_token",)


def public_connection(
    connection: Optional[ChannelConnection],
) -> Optional[ChannelConnection]:
    """The connection as a read route returns it: one-time `data` values masked."""
    data = connection.data if connection is not None else None
    if not isinstance(data, dict) or not any(key in data for key in ONE_TIME_DATA_KEYS):
        return connection
    return connection.model_copy(
        update={
            "data": {
                key: (
                    mask_secret_value(value)
                    if key in ONE_TIME_DATA_KEYS and isinstance(value, str)
                    else value
                )
                for key, value in data.items()
            }
        }
    )
