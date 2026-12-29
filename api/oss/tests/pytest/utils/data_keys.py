"""A data key for an organization of a test, wrapped by the local master key.

It moves the organization to the new format, as a later release does for every install."""

import os
from uuid import UUID, uuid4

from sqlalchemy import text

from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.sealing import KEY_BYTES, DataKey


async def add_local_data_key(
    engine, *, organization_id: UUID, crypt_key: str
) -> DataKey:
    local = await DataKeyRing(crypt_key=crypt_key)._local_master_key()
    data_key = DataKey(
        id=uuid4(), organization_id=organization_id, key=os.urandom(KEY_BYTES)
    )
    await insert_data_key(
        engine,
        data_key,
        wrapped_key=await local.wrap(
            key=data_key.key,
            organization_id=organization_id,
            data_key_id=data_key.id,
        ),
        master_key_name=local.name,
    )
    return data_key


async def insert_data_key(engine, data_key, *, wrapped_key, master_key_name) -> None:
    async with engine.transaction() as connection:
        await connection.execute(
            text(
                "INSERT INTO secret_data_keys "
                "(id, organization_id, wrapped_key, master_key_name) "
                "VALUES (:id, :organization_id, :wrapped_key, :master_key_name)"
            ),
            {
                "id": data_key.id,
                "organization_id": data_key.organization_id,
                "wrapped_key": wrapped_key,
                "master_key_name": master_key_name,
            },
        )
