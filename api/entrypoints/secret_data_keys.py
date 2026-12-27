"""Moves the stored secrets of organizations to a new data key, or back to the old format.

    python -m entrypoints.secret_data_keys status
    python -m entrypoints.secret_data_keys replace [--organization ID] [--master-key local]
    python -m entrypoints.secret_data_keys restore-old-format [--organization ID]

It runs with the settings of the API. It prints counts and ids, never a value or a key. The
exit code is 1 when an organization was not moved. Every command can run again.

`replace` does not change AGENTA_CRYPT_KEY. After an operator changed that value, the command
opens the secrets with the former one in AGENTA_CRYPT_KEY_FORMER.
"""

import argparse
import asyncio
import sys
from typing import List, Optional, Sequence
from uuid import UUID

from oss.src.core.secrets.data_keys import DataKeyRing
from oss.src.core.secrets.master_keys import (
    LOCAL_PREFIX,
    KmsMasterKey,
    LocalMasterKey,
)
from oss.src.core.secrets.services import VaultService
from oss.src.core.secrets.types import (
    MasterKeyMisconfigured,
    MasterKeyNotAccepted,
    MasterKeyRefused,
    MasterKeyUnavailable,
    SecretStorageError,
)
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.secrets.data_key_replacement import (
    DataKeyReplacement,
    DataKeyStatus,
    Moved,
    OrganizationNotMoved,
)
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.shared.engine import (
    PROFILE_WORKER,
    get_transactions_engine,
    set_pool_profile,
)
from oss.src.utils.env import env

_CRYPT_KEY_OPENS_NOTHING = (
    "AGENTA_CRYPT_KEY opens nothing that is stored, so it is not the value that protects "
    "the secrets. Set it to that value. If you changed it, set AGENTA_CRYPT_KEY_FORMER to "
    "the former value."
)


def _data_key_ring() -> DataKeyRing:
    name = env.agenta.secrets_kms_key_name
    return DataKeyRing(
        crypt_key=env.agenta.crypt_key,
        kms=KmsMasterKey(name=name) if name else None,
        local_key_allowed=env.agenta.secrets_local_key_allowed,
        former_crypt_key=env.agenta.crypt_key_former,
    )


def _print_status(status: DataKeyStatus) -> None:
    print(
        f"Secrets in the old format: {status.old_format}, "
        f"of which {status.old_format_readable} are readable"
    )
    print(f"Secrets in the new format: {sum(k.secrets for k in status.master_keys)}")
    print(f"Data keys: {sum(key.data_keys for key in status.master_keys)}")
    for key in status.master_keys:
        kind = "local" if key.name.startswith(LOCAL_PREFIX) else "KMS"
        print(
            f"  {kind} master key {key.name}: {key.data_keys} data keys, "
            f"{key.secrets} secrets"
        )


async def _check_crypt_key(status: DataKeyStatus, ring: DataKeyRing) -> None:
    """With the wrong value, an organization without secrets would get a data key that no
    other process can open."""
    local = [k.name for k in status.master_keys if k.name.startswith(LOCAL_PREFIX)]
    if local:
        fits = not set(local).isdisjoint(await ring.local_master_key_names())
    else:
        fits = status.master_keys or not status.old_format or status.old_format_readable
    if not fits:
        raise MasterKeyMisconfigured(_CRYPT_KEY_OPENS_NOTHING)


def _describe(moved: Optional[Moved]) -> str:
    if moved is None:
        return "has no data key, nothing to do"
    line = f"moved {moved.secrets} secrets"
    if moved.unreadable:
        ids = ", ".join(str(one) for one in moved.unreadable)
        line += (
            f", left {len(moved.unreadable)} in the old format that do not open: {ids}"
        )
    return line


async def run(args: argparse.Namespace, *, ring: DataKeyRing, engine) -> int:
    await check_data_keys(workload="secret-data-keys", ring=ring, engine=engine)
    replacement = DataKeyReplacement(engine=engine, ring=ring)

    if args.command == "status":
        _print_status(await replacement.status())
        return 0

    if args.command == "replace":
        master_key = await ring.master_key_for_replacement(
            local=args.master_key == "local"
        )
        if isinstance(master_key, LocalMasterKey):
            await _check_crypt_key(await replacement.status(), ring)
        print(f"New data keys are encrypted with the master key {master_key.name}")

        async def move(organization_id: UUID) -> Optional[Moved]:
            return await replacement.replace(organization_id, master_key=master_key)

    else:
        if env.agenta.secrets_kms_key_name:
            raise MasterKeyMisconfigured(
                "restore-old-format does not run while AGENTA_SECRETS_KMS_KEY_NAME is "
                "set. Run `replace --master-key local` first, then remove the setting."
            )
        move = replacement.restore_old_format

    organization_ids = (
        [args.organization]
        if args.organization
        else await replacement.organization_ids()
    )
    return await _move_all(
        organization_ids,
        move=move,
        vault=VaultService(SecretsDAO(engine=engine, data_key_ring=ring)),
    )


async def _move_all(
    organization_ids: Sequence[UUID], *, move, vault: VaultService
) -> int:
    failed: List[UUID] = []
    for number, organization_id in enumerate(organization_ids, start=1):
        try:
            try:
                result = _describe(await move(organization_id))
            finally:
                # Also after a failure: an earlier attempt may have committed.
                await vault.invalidate_organization(organization_id=organization_id)
        except (MasterKeyUnavailable, MasterKeyRefused) as error:
            print(f"organization {organization_id}: NOT moved. {error}")
            print(
                f"Stopped at organization {number} of {len(organization_ids)}, because "
                "the master key cannot be used. The ones before it are saved."
            )
            return 1
        except MasterKeyNotAccepted:
            result = (
                "NOT moved. The settings do not accept what protects its secrets. The "
                "log line above names the reason."
            )
            failed.append(organization_id)
        except (OrganizationNotMoved, SecretStorageError) as error:
            result = f"NOT moved. {error}"
            failed.append(organization_id)
        print(f"organization {organization_id}: {result}", flush=True)
    print(
        f"Done: {len(organization_ids) - len(failed)} of {len(organization_ids)} "
        f"organizations, {len(failed)} NOT moved"
    )
    return 1 if failed else 0


def _parse_args(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m entrypoints.secret_data_keys",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status", help="count the secrets per format and master key")
    replace = commands.add_parser("replace", help="give organizations a new data key")
    replace.add_argument(
        "--master-key",
        choices=["local"],
        help="use the master key from AGENTA_CRYPT_KEY although KMS is set",
    )
    restore = commands.add_parser(
        "restore-old-format", help="encrypt with AGENTA_CRYPT_KEY again, without KMS"
    )
    for command in (replace, restore):
        command.add_argument(
            "--organization", type=UUID, help="only this organization, by id"
        )
    return parser.parse_args(argv)


async def _main(args: argparse.Namespace) -> int:
    set_pool_profile(PROFILE_WORKER)
    engine = get_transactions_engine()
    try:
        return await run(args, ring=_data_key_ring(), engine=engine)
    finally:
        await engine.close()


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse_args(argv)
    try:
        return asyncio.run(_main(args))
    except (MasterKeyMisconfigured, SecretStorageError) as error:
        print(f"Stopped: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
