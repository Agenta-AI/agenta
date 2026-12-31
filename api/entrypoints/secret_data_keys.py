"""Moves the stored secrets of organizations to a new data key.

    python -m entrypoints.secret_data_keys status
    python -m entrypoints.secret_data_keys replace [--organization ID] [--master-key local]

It runs with the settings of the API. It prints counts and ids, never a value or a key. The
exit code is 1 when an organization is not finished. Every command can run again.

`replace` does not change AGENTA_CRYPT_KEY. After an operator changed that value, the command
opens the secrets with the former one in AGENTA_CRYPT_KEY_FORMER.

The migration job calls `move_old_format`, which moves only what is still in the old format.
"""

import argparse
import asyncio
import sys
from typing import List, Optional, Sequence
from uuid import UUID

from asyncpg import PostgresError
from sqlalchemy.exc import DBAPIError, SQLAlchemyError

from oss.src.core.secrets.data_keys import DataKeyRing, create_data_key_ring
from oss.src.core.secrets.master_keys import (
    LOCAL_PREFIX,
    LocalMasterKey,
    MasterKey,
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
    DatabaseLogsParameters,
    DataKeyReplacement,
    DataKeyStatus,
    Moved,
    ReplacementNotFinished,
)
from oss.src.dbs.postgres.secrets.data_keys import check_data_keys
from oss.src.dbs.postgres.shared.engine import (
    PROFILE_WORKER,
    get_transactions_engine,
    set_pool_profile,
)
from oss.src.utils.env import env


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


def _describe(moved: Moved) -> str:
    line = f"moved {moved.secrets} secrets"
    if moved.unreadable:
        ids = ", ".join(str(one) for one in moved.unreadable)
        line += (
            f", left {len(moved.unreadable)} in the old format that do not open: {ids}"
        )
    return line


async def run(args: argparse.Namespace, *, engine) -> int:
    ring = create_data_key_ring(former_crypt_key=env.agenta.crypt_key_former)
    await check_data_keys(workload="secret-data-keys", ring=ring, engine=engine)
    replacement = DataKeyReplacement(engine=engine, ring=ring)

    if args.command == "status":
        _print_status(await replacement.status())
        return 0

    master_key = await ring.master_key_for_replacement(local=args.master_key == "local")
    if isinstance(master_key, LocalMasterKey):
        await replacement.check_crypt_key(await replacement.status())
    organization_ids = (
        [args.organization]
        if args.organization
        else await replacement.organization_ids()
    )
    return await _move_all(organization_ids, replacement, master_key=master_key)


async def move_old_format(*, ring: DataKeyRing, engine) -> None:
    """The step of the migration job: a data key for each organization with a readable
    secret in the old format. A second run finds nothing to do.

    It fails only when `check_crypt_key` does. A secret that stays in the old format is as
    readable as before, so nothing else stops an upgrade."""
    if not ring.accepts_old_format:
        # Only KMS counts, and nobody may read the old format.
        return
    replacement = DataKeyReplacement(engine=engine, ring=ring)
    try:
        status = await replacement.status()
        master_key = await ring.master_key_for_new(
            [key.name for key in status.master_keys]
        )
        if isinstance(master_key, LocalMasterKey):
            await replacement.check_crypt_key(status)
        if status.unreadable:
            ids = ", ".join(str(one) for one in status.unreadable)
            print(
                f"{len(status.unreadable)} secrets in the old format do not open with "
                f"AGENTA_CRYPT_KEY and stay as they are: {ids}"
            )
        if not status.to_move:
            return
        if await _move_all(status.to_move, replacement, master_key=master_key) == 0:
            return
    except (DatabaseLogsParameters, SecretStorageError) as error:
        print(error)
    except (SQLAlchemyError, PostgresError, OSError) as error:
        # Only the type: the text of a database error can quote parameters.
        print(f"The database connection failed: {type(error).__name__}")
    print(
        "Not every stored secret moved to a data key. The others stay readable in the old "
        "format. The next upgrade tries again, or run "
        "`python -m entrypoints.secret_data_keys replace`."
    )


async def _move_all(
    organization_ids: Sequence[UUID],
    replacement: DataKeyReplacement,
    *,
    master_key: MasterKey,
) -> int:
    print(f"New data keys are encrypted with the master key {master_key.name}")
    vault = VaultService(
        SecretsDAO(engine=replacement.engine, data_key_ring=replacement.ring)
    )
    failed: List[UUID] = []
    for number, organization_id in enumerate(organization_ids, start=1):
        try:
            try:
                moved = await replacement.replace(
                    organization_id, master_key=master_key
                )
                result = _describe(moved)
            finally:
                # Also after a failure: an earlier attempt may have committed.
                await vault.invalidate_organization(organization_id=organization_id)
        except (MasterKeyUnavailable, MasterKeyRefused) as error:
            print(f"organization {organization_id}: NOT finished. {error}")
            print(
                f"Stopped at organization {number} of {len(organization_ids)}, because "
                "the master key cannot be used. The ones before it are saved."
            )
            return 1
        except MasterKeyNotAccepted:
            result = (
                "NOT finished. The settings do not accept secrets in the old format, so "
                "the command did not try to open them. Run `status` to see how many "
                "there are and if they are readable."
            )
            failed.append(organization_id)
        except (ReplacementNotFinished, SecretStorageError) as error:
            result = f"NOT finished. {error}"
            failed.append(organization_id)
        print(f"organization {organization_id}: {result}", flush=True)
    print(
        f"Done: {len(organization_ids) - len(failed)} of {len(organization_ids)} "
        f"organizations, {len(failed)} NOT finished"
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
    replace.add_argument(
        "--organization", type=UUID, help="only this organization, by id"
    )
    return parser.parse_args(argv)


async def _main(args: argparse.Namespace) -> int:
    set_pool_profile(PROFILE_WORKER)
    engine = get_transactions_engine()
    try:
        return await run(args, engine=engine)
    finally:
        await engine.close()


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse_args(argv)
    try:
        return asyncio.run(_main(args))
    except (
        DatabaseLogsParameters,
        MasterKeyMisconfigured,
        SecretStorageError,
    ) as error:
        print(f"Stopped: {error}", file=sys.stderr)
    except (DBAPIError, PostgresError, OSError) as error:
        # Only the type: a driver error can quote the statement and its parameters.
        name = type(getattr(error, "orig", None) or error).__name__
        print(
            f"Stopped: the database gave an error or did not answer ({name})",
            file=sys.stderr,
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())
