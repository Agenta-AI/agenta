from oss.src.core.service_accounts.dtos import ServiceAccount, ServiceAccountKey
from oss.src.dbs.postgres.service_accounts.dbes import ServiceAccountDBE


def map_service_account_dbe_to_dto(
    dbe: ServiceAccountDBE, *, key_count: int = 0
) -> ServiceAccount:
    return ServiceAccount(
        id=dbe.id,
        name=dbe.name,
        description=dbe.description,
        role=dbe.role,
        key_count=key_count,
        created_at=dbe.created_at,
        updated_at=dbe.updated_at,
        created_by_id=dbe.created_by_id,
        updated_by_id=dbe.updated_by_id,
    )


def map_api_key_row_to_dto(row) -> ServiceAccountKey:
    # `api_keys.updated_at` is the last use, as `GET /keys/` reads it.
    return ServiceAccountKey(
        id=row.id,
        prefix=row.prefix,
        created_at=row.created_at,
        last_used_at=row.updated_at,
        expires_at=row.expiration_date,
        created_by_id=row.created_by_id,
    )
