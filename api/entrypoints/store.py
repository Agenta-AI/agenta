from oss.src.core.store.storage import ObjectStore
from oss.src.utils.env import env


def build_object_store() -> ObjectStore:
    return ObjectStore(
        endpoint_url=env.store.endpoint_url,
        access_key=env.store.access_key,
        secret_key=env.store.secret_key,
        region=env.store.region,
        sts_endpoint_url=env.store.sts_endpoint_url,
        signing_key=env.store.signing_key,
    )
