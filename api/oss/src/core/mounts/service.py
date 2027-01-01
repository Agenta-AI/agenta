import asyncio
from bisect import bisect_left, bisect_right
from contextlib import asynccontextmanager
from collections import deque
from posixpath import basename
from re import sub
from typing import (
    AsyncIterator,
    TYPE_CHECKING,
    Callable,
    List,
    Optional,
    Protocol,
    Tuple,
)
from uuid import UUID, uuid4, uuid5, NAMESPACE_DNS

import pathspec

if TYPE_CHECKING:
    from oss.src.core.workflows.service import WorkflowsService

from oss.src.core.mounts.dtos import (
    MountArchiveSource,
    Mount,
    MountBoundedTree,
    MountCreate,
    MountCredentials,
    MountEdit,
    MountFile,
    MountFileContent,
    MountFileDeleted,
    MaterializeEntriesResult,
    MountFileList,
    MountFileSeed,
    MountFileWritten,
    MountFolderCreated,
    MountQuery,
    MountShallowEntries,
)
from oss.src.core.mounts.agent_drives import agent_drive_slug
from oss.src.core.mounts.interfaces import MountsDAOInterface
from oss.src.core.sharing.dtos import OWNERLESS_PROJECT_POLICY, AccessPolicy
from oss.src.core.store.dtos import StoreObject
from oss.src.core.store.interfaces import FileStore, StoreCredentialSigner
from oss.src.core.store.types import StoreObjectTooLarge, StorePreconditionFailed
from oss.src.core.mounts.types import (
    ATTACHMENTS_MOUNT_NAME,
    ATTACHMENTS_MOUNT_PURPOSE,
    RESERVED_AGENT_SLUG_PREFIX,
    RESERVED_SLUG_PREFIX,
    SESSION_SLUG_PREFIX,
    MountArtifactIdInvalid,
    MountFileNotFound,
    MountFileTooLarge,
    MountImmutableField,
    MountNameInvalid,
    MountNotFound,
    MountPathInvalid,
    MountPreconditionFailed,
    MountProtected,
    MountSlugConflict,
    MountSlugReserved,
    MountStorageUnavailable,
    organization_storage_prefix,
)
from oss.src.core.shared.dtos import Windowing
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# Deterministic UUIDv5 namespace: the project-wide root (uuid5(NAMESPACE_DNS, "agenta"))
# sub-namespaced under "mounts". Stable across instances/restarts so the same session id
# always derives the same slug. The same derived-root style as static_catalog's "catalog".
_MOUNTS_NAMESPACE = uuid5(uuid5(NAMESPACE_DNS, "agenta"), "mounts")

# The single session-bound mount: the agent's durable working directory.
_SESSION_CWD_NAME = "cwd"

# The name the runner symlinks the agent mount into the cwd as (runner: `AGENT_FILES_LINK_NAME`).
# The runner unlinks whatever else sits at that path on every attach, so the name is reserved AT THE
# CWD MOUNT ROOT and nowhere else. geesefs degrades the symlink to a plain object of the same name in
# the cwd store; that object is a runner artifact, never user content.
_AGENT_FILES_LINK_NAME = "agent-files"


def _slugify(value: str) -> str:
    return sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")


def slugify_mount_name(name: str) -> str:
    """The slug a mount name maps to. Rejects names that slugify to nothing.

    Aliasing is intended: the session mount is an upsert keyed on unique(project_id, slug), so
    'CWD' and 'cwd' resolving to one row returns that row rather than corrupting it. Only an
    empty slug is malformed — it would mint a nameless `__ag__<uuid5>__` prefix.
    """
    slug = _slugify(name)
    if not slug:
        raise MountNameInvalid(name)
    return slug


def mint_session_slug(*, session_id: str, name: str) -> str:
    """Stored slug for a session mount: __ag__session__<uuid5(session)>__<slugified-name>.

    The uuid5 keeps it deterministic (re-attach the same files) and project-unique
    without truncation, so the existing unique(project_id, slug) constraint holds
    for both session and non-session mounts.
    """
    return f"{SESSION_SLUG_PREFIX}{uuid5(_MOUNTS_NAMESPACE, session_id)}__{slugify_mount_name(name)}"


def is_protected_mount(mount: Mount) -> bool:
    # Purpose is durable classification; slug is the transitional fallback for pre-column rows.
    if mount.purpose == ATTACHMENTS_MOUNT_PURPOSE:
        return True
    if not mount.session_id:
        return False
    return mount.slug == mint_session_slug(
        session_id=mount.session_id,
        name=ATTACHMENTS_MOUNT_NAME,
    )


def is_organization_keyed(*, mount: Mount, organization_id: UUID) -> bool:
    """True exactly when the stored prefix is the organization layout of this mount.

    A mount for which it is false keeps its files under another scope (the project layout of
    mounts created by earlier versions); moving such a mount to another project must be refused.
    """
    return mount.storage_prefix == organization_storage_prefix(
        organization_id=organization_id,
        mount_id=mount.id,
    )


def mint_agent_id(*, artifact_id: str) -> str:
    """Canonicalize an artifact id: UUID-parsed, rendered lowercase, as the `agent_id`
    column stores it."""
    try:
        return str(UUID(str(artifact_id)))
    except (ValueError, TypeError, AttributeError) as e:
        raise MountArtifactIdInvalid(str(artifact_id)) from e


def reject_reserved_slug(slug: str) -> None:
    """A caller may not author a slug in the reserved namespace (the service mints those)."""
    if slug.startswith(RESERVED_SLUG_PREFIX):
        raise MountSlugReserved(slug)


def validate_file_path(path: str) -> None:
    """Guard a caller-supplied file/folder path against escaping the mount or corrupting a store key.

    Denylist, not allowlist: reject absolute paths, empty / `.` / `..` segments, and NUL or control
    characters. Every other character real filenames contain — parentheses, brackets, `@ + , # ~ '`,
    non-ASCII — is accepted, because the lazy-browse flow round-trips these paths on every expansion.
    """
    if path.startswith("/"):
        raise MountPathInvalid("File path must not be absolute.")
    if not path.strip("/"):
        raise MountPathInvalid("File path must not be empty.")
    if any(ord(c) < 0x20 or c == "\x7f" for c in path):
        raise MountPathInvalid("File path must not contain control characters.")
    for segment in path.strip("/").split("/"):
        if segment in ("", ".", ".."):
            raise MountPathInvalid()


def _zip_segments(path: str) -> List[str]:
    """Split a zip entry path on BOTH separators — a backslash is a separator to Windows extractors,
    so `..\\x` traverses just like `../x`."""
    return path.replace("\\", "/").split("/")


def _has_unsafe_zip_segment(segments: List[str]) -> bool:
    """True if any segment is empty / `.` / `..` — i.e. the path could traverse out of the zip root
    (zip-slip for whoever extracts)."""
    return any(s in ("", ".", "..") for s in segments)


def _safe_zip_segments(path: str) -> List[str]:
    """Segments safe to place in a zip entry name: drop empty / `.` / `..` (both separators) so a
    prefix can't mint a `../x` or `..\\x` entry."""
    return [s for s in _zip_segments(path) if s not in ("", ".", "..")]


def _is_session_cwd_mount(mount: Mount) -> bool:
    """The session's durable working directory — the one mount the runner links `agent-files` into."""
    return mount.session_id is not None and mount.name == _SESSION_CWD_NAME


def _resolve_zip_namespace(
    work: List[Tuple[str, str, int, Optional[int]]],
) -> List[Tuple[str, str, int, Optional[int]]]:
    """Drop members that cannot coexist in ONE zip namespace.

    The archive carries no directory entries: `a/b` IMPLIES the directory `a`, so a member that is a
    FILE named `a` blocks it and everything under `a/` is lost on extraction. An object store holds
    `a` and `a/b` side by side happily, and the drive merges several mounts into one zip (cwd at the
    root, the agent mount under `agent-files/`), so the collision is reachable across sources — it is
    how the degraded `agent-files` symlink swallowed the agent's files (#5482). Directories win; a
    duplicate path keeps the first member.
    """
    directories: set[str] = set()
    for zip_path, *_rest in work:
        segments = zip_path.split("/")
        for i in range(1, len(segments)):
            directories.add("/".join(segments[:i]))

    resolved: List[Tuple[str, str, int, Optional[int]]] = []
    seen: set[str] = set()
    for member in work:
        zip_path = member[0]
        if zip_path in directories:
            log.warning(
                "mounts.archive: skipping file member shadowed by a directory",
                zip_path=zip_path,
            )
            continue
        if zip_path in seen:
            log.warning(
                "mounts.archive: skipping duplicate member",
                zip_path=zip_path,
            )
            continue
        seen.add(zip_path)
        resolved.append(member)
    return resolved


def _is_internal_mount_path(path: str) -> bool:
    """Runner-owned runtime artifacts written into the durable cwd — hidden from flat file listings.
    Mirrors the web `isInternalDrivePath`: the whole `agents/` namespace plus `.agenta-*` markers."""
    rel = path.strip("/")
    if not rel:
        return False
    if rel == "agents" or rel.startswith("agents/"):
        return True
    return any(segment.startswith(".agenta-") for segment in rel.split("/"))


# Backstop on how many `.gitignore` files we read per listing (each is an object fetch). Real repos
# have a handful once ignored dirs are pruned; this only guards a pathological tree.
_MAX_GITIGNORE_FILES = 100

# How many directory levels to list concurrently while descending a mount (see `_list_pruned_files`).
# Bounds fan-out against the object store; the tree is walked level by level, siblings in parallel.
_LIST_CONCURRENCY = 24

# Largest file `read_file` returns as text. Matches the HTML app bridge READ_CAP
# (web/packages/agenta-entities/src/drive/htmlApp/protocol.ts); bigger files use the download route.
_TEXT_READ_MAX_BYTES = 4 * 1024 * 1024

# How many file bodies to read AHEAD while streaming a "download all" archive (see
# `iter_archive_members`). Kept modest so a big drive isn't strictly sequential without loading the
# object store — a handful of reads in flight, not all at once.
_ARCHIVE_READ_CONCURRENCY = 8

# Count-only (`limit=0`) view stops scanning after this many files and reports the count as a FLOOR
# (`total_capped`). Keeps the always-shown "N files" badge cheap even for a pathologically large tree
# the repo does NOT gitignore — the summary shows "N+", never blocking on a full enumeration.
_COUNT_CAP = 20000
# Wall-clock budget for the same count: a tree with thousands of folders costs one listing per folder,
# so stop and report a floor well before the web client's 30 s request timeout.
_COUNT_TIME_BUDGET_S = 8.0


def _is_git_plumbing(path: str) -> bool:
    """The `.git` metadata directory. Git itself never lists it, so neither do we — this is git
    plumbing, not a user file (and it can hold thousands of objects that would swamp the count)."""
    return any(segment == ".git" for segment in path.strip("/").split("/"))


def _is_hidden_path(path: str) -> bool:
    """A dot-prefixed (hidden) file or folder anywhere in the path — `.claude/…`, `.gitignore`, etc.
    Mirrors the web `isHiddenPath`. Dropped from the curated FLAT view (count + recency): those read
    like "what is in my drive / what did I just work on", not dotfile plumbing. The browsable tree
    and `depth=1` levels still list them (dimmed), behind the UI's "show hidden" toggle."""
    return any(
        segment.startswith(".") for segment in path.strip("/").split("/") if segment
    )


def _path_gitignored(
    rel_path: str,
    is_dir: bool,
    specs: List[Tuple[str, "pathspec.PathSpec"]],
) -> bool:
    """Is `rel_path` ignored by any in-scope `.gitignore`?

    Tests the path AND every ancestor directory: git ignores everything under an ignored directory
    and never descends into it, but pathspec's per-path `match_file` can miss deeply-nested
    descendants (e.g. pnpm's `node_modules/.pnpm/<pkg>/node_modules/...`, which the pattern
    `**/*/node_modules` matches as the `node_modules` DIRECTORY but not as that leaf file). Walking
    the ancestors replicates git's directory-based model. Each spec is scoped to the directory its
    `.gitignore` lives in; a trailing slash is added for directories so `dir/` patterns match.
    Short-circuits on the first ignored ancestor. (Additive across levels; within-file negation is
    handled by pathspec.)
    """
    segments = rel_path.split("/")
    for i in range(1, len(segments) + 1):
        # A `.gitignore` file is the repo's own config: git keeps a TRACKED one even when a broad
        # pattern (`.*`) would match it, and it's the signal the UI uses to detect a git folder.
        # So never match it by its OWN name — an IGNORED ANCESTOR (tested in earlier iterations)
        # still prunes it, matching git's directory-based model.
        if i == len(segments) and not is_dir and segments[-1] == ".gitignore":
            continue
        prefix = "/".join(segments[:i])
        # Ancestors are always directories; only the final segment keeps the caller's `is_dir`.
        prefix_is_dir = is_dir if i == len(segments) else True
        for dir_rel, spec in specs:
            if dir_rel:
                if prefix == dir_rel or prefix.startswith(dir_rel + "/"):
                    sub_path = prefix[len(dir_rel) + 1 :]
                else:
                    continue
            else:
                sub_path = prefix
            if not sub_path:
                continue
            if spec.match_file(sub_path + "/" if prefix_is_dir else sub_path):
                return True
    return False


def _rollup_recent_entries(
    files: List[MountFile],
    limit: Optional[int],
) -> List[MountFile]:
    """Collapse a freshly-written directory into ONE folder row for the "recent files" view.

    Without this, a `git clone` / `pnpm install` (thousands of files stamped at once) floods the
    latest-N list with arbitrary leaves. Instead a directory that was written as one cohesive batch
    is shown as a single folder entry, while a directory that mixes old and new files keeps its
    individual new file visible.

    "Cohesive batch" is decided per directory by single-linkage, with NO absolute time window to
    tune: a directory collapses when its leaves are packed together in time MORE tightly than they
    are separated from the nearest write OUTSIDE it — internal spread ≤ the gap to the neighbouring
    activity on its better-separated side. Looking at BOTH sides matters: a clone is the OLDEST thing
    in its mount (nothing predates it), yet it is cleanly separated from the edits made AFTER it, so
    the whole `repo/` collapses rather than its inner subdirs. A directory that also holds an old
    file (large internal spread) fails the test, so its lone fresh file still shows. Resolved
    shallow→deep, so a full clone rolls up to `repo/` while a partial regen rolls up to `repo/web/`.
    The mount root is never collapsed (it has no outside neighbour), and a directory needs ≥2 leaves.
    """
    if not files:
        return []

    # Distinct global mtimes → nearest-outside lookup. Every leaf of a directory D sits within D's
    # [min,max], so any global time strictly below D.min (or strictly above D.max) is a file OUTSIDE
    # D — the neighbouring activity D is measured against.
    distinct = sorted({f.mtime for f in files if f.mtime is not None})

    # Per ancestor directory: leaf count (the ≥2 guard), rolled size, min/max mtime (the spread),
    # direct children (the folder's displayed item count), and whether any leaf lacks a timestamp.
    leaf_count: dict[str, int] = {}
    size: dict[str, int] = {}
    min_mtime: dict[str, int] = {}
    max_mtime: dict[str, int] = {}
    direct: dict[str, set] = {}
    has_untimed: dict[str, bool] = {}
    for f in files:
        segments = f.path.split("/")
        for i in range(
            1, len(segments)
        ):  # ancestor directories only (exclude the leaf itself)
            d = "/".join(segments[:i])
            leaf_count[d] = leaf_count.get(d, 0) + 1
            size[d] = size.get(d, 0) + (f.size or 0)
            direct.setdefault(d, set()).add(segments[i])
            if f.mtime is None:
                has_untimed[d] = True
            else:
                if d not in min_mtime or f.mtime < min_mtime[d]:
                    min_mtime[d] = f.mtime
                if d not in max_mtime or f.mtime > max_mtime[d]:
                    max_mtime[d] = f.mtime

    def _cohesive(d: str) -> bool:
        if leaf_count.get(d, 0) < 2 or has_untimed.get(d) or d not in min_mtime:
            return False
        lo, hi = min_mtime[d], max_mtime[d]
        i = bisect_left(distinct, lo)
        pred = distinct[i - 1] if i > 0 else None  # newest write older than D
        j = bisect_right(distinct, hi)
        succ = distinct[j] if j < len(distinct) else None  # oldest write newer than D
        gaps = []
        if pred is not None:
            gaps.append(lo - pred)
        if succ is not None:
            gaps.append(succ - hi)
        # Distinct on at least ONE side (max): a clone with a lone later edit just above it is still
        # a batch thanks to its clean separation from the old baseline below.
        return bool(gaps) and (hi - lo) <= max(gaps)

    # Resolve each leaf to its highest cohesive ancestor (shallow→deep, first match wins); many
    # leaves fold into the one folder entry (deduped by path). A leaf with no cohesive ancestor
    # stays a file row.
    chosen: dict[str, MountFile] = {}
    for f in files:
        segments = f.path.split("/")
        rep: Optional[MountFile] = f
        for i in range(1, len(segments)):
            d = "/".join(segments[:i])
            if _cohesive(d):
                if d not in chosen:
                    chosen[d] = MountFile(
                        path=d,
                        size=size.get(d, 0),
                        is_folder=True,
                        mtime=max_mtime.get(d),
                        item_count=len(direct.get(d, ())),
                    )
                rep = None  # represented by the folder
                break
        if rep is not None and rep.path not in chosen:
            chosen[rep.path] = rep

    entries = list(chosen.values())
    entries.sort(key=lambda e: (e.mtime is None, -(e.mtime or 0), e.path))
    if limit is not None:
        entries = entries[: max(0, limit)]
    return entries


class _MountMaterializeLock(Protocol):
    async def set(self, *args, **kwargs): ...

    async def eval(self, *args, **kwargs): ...


_RELEASE_MATERIALIZE_LOCK = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""


class MountsService:
    def __init__(
        self,
        *,
        mounts_dao: MountsDAOInterface,
        mounts_store: Optional[FileStore] = None,
        credential_signer: Optional[StoreCredentialSigner] = None,
        bucket: Optional[str] = None,
        namespace: Optional[str] = None,
        workflows_service: Optional["WorkflowsService"] = None,
        lock_engine: Optional[_MountMaterializeLock] = None,
    ):
        self.mounts_dao = mounts_dao
        self.mounts_store = mounts_store
        self.credential_signer = credential_signer
        self.bucket = bucket
        self.namespace = namespace
        self.workflows_service = workflows_service
        self.lock_engine = lock_engine

    def _storage_key(self, *, mount: Mount, path: str = "") -> str:
        """Object key for a mount: [<namespace>/]<mount.storage_prefix>/<path>.

        The only place that builds a mount key, and only from the row's stored prefix, so a
        row whose `project_id` changes later keeps its files. With no path, the key is the
        prefix and one trailing slash. The optional namespace is the per-deployment "database"
        prefix that lets ephemeral environments share one bucket; it is omitted entirely when
        unset (no empty leading segment).
        """
        ns = (self.namespace or "").strip("/")
        base = f"{ns}/{mount.storage_prefix}" if ns else mount.storage_prefix
        return f"{base}/{path.lstrip('/')}" if path else f"{base}/"

    async def create_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_create: MountCreate,
    ) -> Mount:
        if mount_create.purpose is not None:
            raise MountImmutableField("purpose")

        # The caller may not author a reserved slug; the service mints those for session mounts.
        reject_reserved_slug(mount_create.slug)

        # Session mounts share a flat per-project slug namespace with hand-named mounts: keep the
        # human handle as `name` and mint a deterministic, project-unique reserved slug from the
        # session id, so unique(project_id, slug) holds for both without a scope-aware constraint.
        if mount_create.session_id is not None:
            name = mount_create.name or mount_create.slug
            if ATTACHMENTS_MOUNT_NAME in {
                slugify_mount_name(mount_create.slug),
                slugify_mount_name(name),
            }:
                raise MountNameInvalid(name)
            mount_create = mount_create.model_copy(
                update={
                    "name": name,
                    "slug": mint_session_slug(
                        session_id=mount_create.session_id, name=mount_create.slug
                    ),
                }
            )

        return await self.mounts_dao.create_mount(
            project_id=project_id,
            user_id=user_id,
            #
            mount_create=mount_create,
            #
            visibility=(
                None
                if mount_create.session_id is not None
                else OWNERLESS_PROJECT_POLICY
            ),
        )

    async def get_or_create_session_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
        name: str = _SESSION_CWD_NAME,
        purpose: Optional[str] = None,
    ) -> Mount:
        """Bind (idempotently) one durable mount for a session, keyed by `name`.

        The minted session slug is deterministic per (session_id, slugify(name)), so the
        upsert keys on unique(project_id, slug): the same (session, name) always resolves to
        the same row and the same durable storage prefix. No explicit create/edit, no 409
        dance. `name="cwd"` is the original single-mount case; any other name (e.g. a
        harness's transcript dir) is an additional session-scoped mount sharing the same
        shape with its own prefix. Names that slugify alike share the row by design; the
        stored `name` is the slug so it never disagrees with it.
        """
        slug_name = slugify_mount_name(name)
        if purpose is None and slug_name == ATTACHMENTS_MOUNT_NAME:
            raise MountNameInvalid(name)
        mount_create = MountCreate(
            slug=mint_session_slug(session_id=session_id, name=slug_name),
            name=slug_name,
            session_id=session_id,
            purpose=purpose,
        )
        return await self.mounts_dao.upsert_mount(
            project_id=project_id,
            user_id=user_id,
            mount_create=mount_create,
        )

    async def fetch_session_mount(
        self,
        *,
        project_id: UUID,
        session_id: str,
        name: str = _SESSION_CWD_NAME,
    ) -> Optional[Mount]:
        """The session's live mount with this name, or None. Reads only: an archived row
        is not returned and is not reactivated."""
        return await self.mounts_dao.fetch_mount_by_slug(
            project_id=project_id,
            slug=mint_session_slug(
                session_id=session_id, name=slugify_mount_name(name)
            ),
        )

    async def create_session_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
        name: str = _SESSION_CWD_NAME,
    ) -> Mount:
        """Create the session's mount with this name. Insert only: an existing row, live
        or archived, raises `MountSlugConflict` and is left unchanged."""
        return await self.create_mount(
            project_id=project_id,
            user_id=user_id,
            mount_create=MountCreate(
                slug=slugify_mount_name(name),
                name=slugify_mount_name(name),
                session_id=session_id,
            ),
        )

    @asynccontextmanager
    async def _materialize_lock(
        self,
        *,
        project_id: UUID,
        workflow_id: UUID,
    ) -> AsyncIterator[None]:
        if self.lock_engine is None:
            yield
            return

        key = f"agenta:mount:materialize:{project_id}:{workflow_id}"
        token = uuid4().hex
        acquired = False
        try:
            for _ in range(100):
                acquired = bool(await self.lock_engine.set(key, token, nx=True, ex=30))
                if acquired:
                    break
                await asyncio.sleep(0.05)
        except Exception as exc:
            log.warning(
                "mount materialization lock unavailable; refusing an unsafe write",
                exc_info=True,
            )
            raise MountStorageUnavailable() from exc
        if not acquired:
            raise MountStorageUnavailable()

        try:
            yield
        finally:
            if acquired:
                try:
                    await self.lock_engine.eval(
                        _RELEASE_MATERIALIZE_LOCK,
                        1,
                        key,
                        token,
                    )
                except Exception:
                    log.warning(
                        "mount materialization lock release failed; waiting for TTL",
                        exc_info=True,
                    )

    async def materialize_entries_if_absent(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        workflow_id: UUID,
        mount: Mount,
        directories: List[str],
        files: List[MountFileSeed],
    ) -> MaterializeEntriesResult:
        """Create declared agent files once in `mount` without replacing any existing path.

        A retry re-lists the mount under the same distributed lock. Objects from
        a partial prior attempt and files edited by the user are preserved.
        """
        normalized_directories = sorted(
            {path.strip("/") for path in directories},
            key=lambda path: (path.count("/"), path),
        )
        normalized_files = sorted(files, key=lambda item: item.path)

        for path in normalized_directories:
            validate_file_path(path)
        for item in normalized_files:
            validate_file_path(item.path)
            if item.path != item.path.strip("/"):
                raise MountPathInvalid(
                    "Workspace file paths must not end with a slash."
                )

        directory_set = set(normalized_directories)
        file_paths = [item.path for item in normalized_files]
        if len(file_paths) != len(set(file_paths)):
            raise MountPathInvalid("Workspace file paths must be unique.")
        if directory_set.intersection(file_paths):
            raise MountPathInvalid(
                "A workspace path cannot be both a file and a folder."
            )

        declared_files = set(file_paths)
        for path in [*normalized_directories, *file_paths]:
            segments = path.split("/")
            for index in range(1, len(segments)):
                parent = "/".join(segments[:index])
                if parent in declared_files:
                    raise MountPathInvalid(
                        "A workspace file cannot contain another declared path."
                    )

        if self.mounts_store is None:
            raise MountStorageUnavailable()

        async with self._materialize_lock(
            project_id=project_id,
            workflow_id=workflow_id,
        ):
            base = self._storage_key(mount=mount)
            objects = await self.mounts_store.list_objects_v2(
                bucket=self._bucket(),
                prefix=base,
            )
            existing = {
                item.key[len(base) :]
                for item in objects
                if item.key.startswith(base) and item.key != base
            }

            def path_exists(path: str) -> bool:
                prefix = path.rstrip("/") + "/"
                return (
                    path in existing
                    or prefix in existing
                    or any(key.startswith(prefix) for key in existing)
                )

            created: List[str] = []
            preserved: List[str] = []
            for path in normalized_directories:
                display = path + "/"
                if path_exists(path):
                    preserved.append(display)
                    continue
                key = (
                    self._storage_key(
                        mount=mount,
                        path=path,
                    )
                    + "/"
                )
                was_created = await self.mounts_store.put_object_if_absent(
                    bucket=self._bucket(),
                    key=key,
                    body=b"",
                )
                existing.add(display)
                (created if was_created else preserved).append(display)

            for item in normalized_files:
                if path_exists(item.path):
                    preserved.append(item.path)
                    continue
                key = self._storage_key(
                    mount=mount,
                    path=item.path,
                )
                was_created = await self.mounts_store.put_object_if_absent(
                    bucket=self._bucket(),
                    key=key,
                    body=item.content,
                )
                existing.add(item.path)
                (created if was_created else preserved).append(item.path)

            return MaterializeEntriesResult(
                mount_id=mount.id,
                created=created,
                preserved=preserved,
            )

    async def get_or_create_session_cwd(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
    ) -> Mount:
        """Bind (idempotently) the one durable `cwd` mount for a session. Thin alias of
        `get_or_create_session_mount` kept for call-site clarity at the cwd sign endpoint."""
        return await self.get_or_create_session_mount(
            project_id=project_id,
            user_id=user_id,
            session_id=session_id,
            name=_SESSION_CWD_NAME,
        )

    # These narrow operations are the only protected-mount bypass.
    async def get_or_create_attachment_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
    ) -> UUID:
        mount = await self.get_or_create_session_mount(
            project_id=project_id,
            user_id=user_id,
            session_id=session_id,
            name=ATTACHMENTS_MOUNT_NAME,
            purpose=ATTACHMENTS_MOUNT_PURPOSE,
        )
        return mount.id

    async def write_attachment_original(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
        data: bytes,
    ) -> None:
        if self.mounts_store is None:
            raise MountStorageUnavailable()

        validate_file_path(path)
        mount = await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_id,
            allow_protected=True,
        )
        key = self._storage_key(mount=mount, path=path)
        await self.mounts_store.put_object(
            bucket=self._bucket(),
            key=key,
            body=data,
        )

    async def read_attachment_original(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
    ) -> bytes:
        if self.mounts_store is None:
            raise MountStorageUnavailable()

        validate_file_path(path)
        mount = await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_id,
            allow_protected=True,
        )
        key = self._storage_key(mount=mount, path=path)
        return await self.mounts_store.get_object(bucket=self._bucket(), key=key)

    async def delete_attachment_original(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
    ) -> None:
        if self.mounts_store is None:
            raise MountStorageUnavailable()

        validate_file_path(path)
        mount = await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_id,
            allow_protected=True,
        )
        key = self._storage_key(mount=mount, path=path)
        await self.mounts_store.delete_keys(bucket=self._bucket(), keys=[key])

    async def fetch_mount(
        self,
        *,
        project_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        mount = await self.mounts_dao.fetch_mount(
            project_id=project_id,
            mount_id=mount_id,
        )
        if mount and is_protected_mount(mount):
            return None
        return mount

    async def fetch_mount_by_slug(
        self,
        *,
        project_id: UUID,
        slug: str,
    ) -> Optional[Mount]:
        """The active drive with this slug, or None. Never a session drive (by its
        `session_id`, not its slug). A reserved agent slug
        (`__ag__agent__<artifact id>__...`) resolves by the agent id it holds, so a
        configuration that names it keeps its drive after release 2 renames the drive."""
        if slug.startswith(RESERVED_AGENT_SLUG_PREFIX):
            try:
                agent_id = mint_agent_id(
                    artifact_id=slug[len(RESERVED_AGENT_SLUG_PREFIX) :].split("__")[0]
                )
            except MountArtifactIdInvalid:
                return None
            mount = await self.mounts_dao.fetch_mount_by_agent_id(
                project_id=project_id, agent_id=agent_id
            )
        else:
            mount = await self.mounts_dao.fetch_mount_by_slug(
                project_id=project_id,
                slug=slug,
            )
        if mount is None or mount.session_id or is_protected_mount(mount):
            return None
        return mount

    async def fetch_agent_drive(
        self,
        *,
        project_id: UUID,
        artifact_id: str,
    ) -> Optional[Mount]:
        """The active drive created with this agent (`agent_id`), or None."""
        return await self.mounts_dao.fetch_mount_by_agent_id(
            project_id=project_id,
            agent_id=mint_agent_id(artifact_id=artifact_id),
        )

    async def create_agent_drive(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        artifact_id: str,
        agent_slug: Optional[str],
        agent_name: Optional[str],
        visibility: AccessPolicy,
        slug: Optional[str] = None,
    ) -> Mount:
        """Create the agent's drive with its visibility row, or return the agent's row.
        The one owner of creating an agent's drive. `slug` is a fixed slug in the
        reserved namespace, for a static catalog agent; without it the slug comes from
        the agent's slug, with a suffix on a collision."""
        agent_id = mint_agent_id(artifact_id=artifact_id)
        if slug is not None:
            return await self.mounts_dao.create_agent_mount(
                project_id=project_id,
                user_id=user_id,
                mount_create=MountCreate(
                    slug=slug,
                    name=agent_name or slug,
                    agent_id=agent_id,
                ),
                visibility=visibility,
            )
        for attempt in range(2):
            base = agent_drive_slug(agent_slug, ())
            taken = await self.mounts_dao.list_slugs_with_prefix(
                project_id=project_id, prefix=base
            )
            try:
                return await self.mounts_dao.create_agent_mount(
                    project_id=project_id,
                    user_id=user_id,
                    mount_create=MountCreate(
                        slug=agent_drive_slug(agent_slug, set(taken)),
                        name=agent_name or agent_slug or "Agent files",
                        agent_id=agent_id,
                    ),
                    visibility=visibility,
                )
            except MountSlugConflict:
                # Another drive took the slug between the read and the insert.
                if attempt == 1:
                    raise
        raise MountSlugConflict()

    async def edit_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_edit: MountEdit,
    ) -> Optional[Mount]:
        await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_edit.id,
        )

        return await self.mounts_dao.edit_mount(
            project_id=project_id,
            user_id=user_id,
            mount_edit=mount_edit,
        )

    async def archive_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_id,
        )
        return await self.mounts_dao.archive_mount(
            project_id=project_id,
            user_id=user_id,
            mount_id=mount_id,
        )

    async def unarchive_mount(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        mount_id: UUID,
    ) -> Optional[Mount]:
        await self._resolve_mount(
            project_id=project_id,
            mount_id=mount_id,
        )
        return await self.mounts_dao.unarchive_mount(
            project_id=project_id,
            user_id=user_id,
            mount_id=mount_id,
        )

    async def query_mounts(
        self,
        *,
        project_id: UUID,
        #
        mount_query: Optional[MountQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[Mount]:
        mounts = await self.mounts_dao.query_mounts(
            project_id=project_id,
            mount_query=mount_query,
            windowing=windowing,
        )
        # Session lifecycle bypasses this filter to retain protected mounts for teardown and archival.
        return [mount for mount in mounts if not is_protected_mount(mount)]

    async def delete_session_mounts(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> List[Mount]:
        """Hard-delete every mount bound to a session, tearing down each mount's
        object-store prefix. Explicit + session-aware (S7/F1, WP5): mounts are
        semi-independent (optional `session_id`, can outlive a session), so this
        is a targeted fan-out, never a blind cascade."""
        mounts = await self.mounts_dao.delete_by_session_id(
            project_id=project_id,
            session_id=session_id,
        )
        if self.mounts_store is not None and self.bucket:
            for mount in mounts:
                prefix = self._storage_key(mount=mount)
                await self.mounts_store.delete_prefix(
                    bucket=self.bucket,
                    prefix=prefix,
                )
        return mounts

    async def archive_session_mounts(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
    ) -> List[Mount]:
        """Soft-archive every mount bound to a session (reversible; folders
        untouched). Session archive fan-out (S7/F2, WP5)."""
        mounts = await self.mounts_dao.query_mounts(
            project_id=project_id,
            mount_query=MountQuery(session_id=session_id, include_archived=False),
        )
        archived: List[Mount] = []
        for mount in mounts:
            result = await self.mounts_dao.archive_mount(
                project_id=project_id,
                user_id=user_id,
                mount_id=mount.id,
            )
            if result is not None:
                archived.append(result)
        return archived

    async def unarchive_session_mounts(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        session_id: str,
    ) -> List[Mount]:
        """Reverse of `archive_session_mounts`."""
        mounts = await self.mounts_dao.query_mounts(
            project_id=project_id,
            mount_query=MountQuery(session_id=session_id, include_archived=True),
        )
        unarchived: List[Mount] = []
        for mount in mounts:
            if mount.deleted_at is None:
                continue
            result = await self.mounts_dao.unarchive_mount(
                project_id=project_id,
                user_id=user_id,
                mount_id=mount.id,
            )
            if result is not None:
                unarchived.append(result)
        return unarchived

    # --- File ops (durable store contents) --------------------------------- #

    async def _resolve_mount(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        allow_protected: bool = False,
    ) -> Mount:
        mount = await self.mounts_dao.fetch_mount(
            project_id=project_id,
            mount_id=mount_id,
        )
        if not mount:
            raise MountNotFound()
        if not allow_protected and is_protected_mount(mount):
            raise MountProtected()
        return mount

    def _bucket(self) -> str:
        if not self.bucket:
            raise MountStorageUnavailable()
        return self.bucket

    async def sign_mount_credentials(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        read_only: bool = False,
    ) -> MountCredentials:
        """Mint prefix-scoped credentials for one mount.

        The master key signs the STS request API-side and never leaves; the returned
        key pair + session token are scoped to this mount's prefix and expire after
        `AGENTA_MOUNTS_CREDENTIALS_TTL_SECONDS` (12 hours by default, to cover a full run).
        geesefs holds the credentials without refresh, so a turn outliving the TTL hits
        ExpiredToken. `read_only` signs credentials that can read and list but not write.
        """
        if self.credential_signer is None:
            raise MountStorageUnavailable()

        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)
        bucket = self._bucket()
        # `[<namespace>/]<storage_prefix>` — the durable prefix, slug-independent (no trailing slash).
        prefix = self._storage_key(mount=mount).rstrip("/")

        creds = await self.credential_signer.sign_temp_credentials(
            bucket=bucket,
            prefix=prefix,
            duration_seconds=env.mounts.credentials_ttl_seconds,
            read_only=read_only,
        )
        return MountCredentials(
            endpoint=self.credential_signer.endpoint_url,
            region=self.credential_signer.region,
            bucket=bucket,
            prefix=prefix,
            access_key=creds.access_key,
            secret_key=creds.secret_key,
            session_token=creds.session_token,
            expires_at=getattr(creds, "_expiration", None),
        )

    async def _load_gitignore_specs(
        self,
        *,
        gitignore_keys: List[Tuple[str, str]],
    ) -> List[Tuple[str, "pathspec.PathSpec"]]:
        """Read `.gitignore` files (given as `(dir_rel, object_key)`) into per-directory pathspecs.

        Processed SHALLOW→DEEP, skipping any `.gitignore` that lives inside a directory already
        ignored (by a shallower spec) or inside `.git` — so after a dependency install we never fetch
        the hundreds of `.gitignore` files buried in `node_modules/`, which would be hundreds of
        object reads and time the listing out. Capped as a final backstop. Bad ones are skipped.
        """
        ordered = sorted(
            gitignore_keys, key=lambda dk: dk[0].count("/") if dk[0] else -1
        )
        specs: List[Tuple[str, "pathspec.PathSpec"]] = []
        for dir_rel, key in ordered:
            if len(specs) >= _MAX_GITIGNORE_FILES:
                break
            if dir_rel and (
                _is_git_plumbing(dir_rel) or _path_gitignored(dir_rel, True, specs)
            ):
                continue  # this .gitignore is itself inside an ignored/plumbing directory
            try:
                raw = await self.mounts_store.get_object(bucket=self._bucket(), key=key)
                spec = pathspec.PathSpec.from_lines(
                    "gitwildmatch", raw.decode("utf-8", "ignore").splitlines()
                )
                specs.append((dir_rel, spec))
            except Exception:  # noqa: BLE001 - a bad .gitignore must never fail the listing
                continue
        return specs

    async def _read_gitignore_specs(
        self,
        reads: List[Tuple[str, str]],
        existing_specs: List[Tuple[str, "pathspec.PathSpec"]],
    ) -> List[Tuple[str, "pathspec.PathSpec"]]:
        """Read a batch of `.gitignore` objects (as `(dir_rel, key)`) CONCURRENTLY into pathspecs,
        skipping any that live inside an already-ignored/plumbing directory. Bad ones are dropped —
        a malformed `.gitignore` must never fail the listing."""

        async def _read_one(dir_rel: str, key: str):
            if dir_rel and (
                _is_git_plumbing(dir_rel)
                or _path_gitignored(dir_rel, True, existing_specs)
            ):
                return None
            try:
                raw = await self.mounts_store.get_object(bucket=self._bucket(), key=key)
                return (
                    dir_rel,
                    pathspec.PathSpec.from_lines(
                        "gitwildmatch", raw.decode("utf-8", "ignore").splitlines()
                    ),
                )
            except Exception:  # noqa: BLE001
                return None

        results = await asyncio.gather(*(_read_one(d, k) for d, k in reads))
        return [r for r in results if r is not None]

    async def _list_pruned_files(
        self,
        *,
        base_prefix: str,
        mount_base: str,
        cap: Optional[int] = None,
    ) -> Tuple[List[StoreObject], List[Tuple[str, "pathspec.PathSpec"]], bool]:
        """Enumerate a mount's FILES by descending the tree LEVEL BY LEVEL, skipping every directory
        the curated view discards — `.git`, gitignored, runner-internal (`agents/`) and hidden
        (dot-prefixed) — at the store layer, so a dependency dump (`node_modules`, tens of thousands
        of objects) is never enumerated at all. The flat `recursive=True` listing cannot
        exclude a prefix, so it must scan every object; this walks only what survives, listing sibling
        directories concurrently (bounded by `_LIST_CONCURRENCY`) so wall-clock tracks the tree DEPTH,
        not the object count. Each level's `.gitignore` files are read before that level's children are
        pruned, so the repo's own rules drive the prune.

        With `cap` set, the walk also stops at `_COUNT_TIME_BUDGET_S` (after the root level) and
        reports `truncated`, so a tree with thousands of folders answers with a floor in time.

        `cap` early-stops the descent once that many files are collected — for a bounded COUNT of a
        pathologically large (non-ignored) tree, so the cost never runs away regardless of contents.
        Because the prunes above run DURING the walk, what `cap` budgets is (near enough) the files
        the caller will actually count, so a drive only reports "N+" when it genuinely holds that
        many VISIBLE files.

        Returns (kept StoreObjects, specs, truncated). `truncated` is True when the `cap` stopped the
        walk early (the real count is higher). The caller still applies FILE-level gitignore for
        ignored FILES inside kept directories (this only prunes whole directories).
        """
        bucket = self._bucket()
        semaphore = asyncio.Semaphore(_LIST_CONCURRENCY)
        specs: List[Tuple[str, "pathspec.PathSpec"]] = []
        kept: List[StoreObject] = []

        async def _shallow(prefix: str):
            async with semaphore:
                return await self.mounts_store.list_objects_shallow(
                    bucket=bucket, prefix=prefix
                )

        truncated = False
        loop = asyncio.get_running_loop()
        deadline = loop.time() + _COUNT_TIME_BUDGET_S if cap is not None else None
        # Guard against re-listing a prefix: an object store returns a directory's own empty-folder
        # MARKER (a trailing-slash key equal to the prefix) as a "subdir", so without this the walk
        # would re-list the same prefix forever (a hang). `visited` also defends against any other
        # cyclic marker the store might surface.
        visited = {base_prefix}
        frontier = [base_prefix]
        while frontier:
            level = asyncio.gather(*(_shallow(p) for p in frontier))
            if deadline is None or frontier == [base_prefix]:
                listings = await level
            else:
                try:
                    listings = await asyncio.wait_for(
                        level, timeout=max(deadline - loop.time(), 0)
                    )
                except asyncio.TimeoutError:
                    truncated = True
                    break
            gitignore_reads: List[Tuple[str, str]] = []
            subdir_prefixes: List[str] = []
            for level_files, level_subdirs in listings:
                for obj in level_files:
                    rel = (
                        obj.key[len(mount_base) :]
                        if obj.key.startswith(mount_base)
                        else obj.key
                    )
                    # Read BEFORE the prune below: `.gitignore` is itself a hidden file.
                    if rel == ".gitignore" or rel.endswith("/.gitignore"):
                        dir_rel = (
                            "" if rel == ".gitignore" else rel[: -len("/.gitignore")]
                        )
                        gitignore_reads.append((dir_rel, obj.key))
                    # Charge `cap` only for files the caller can actually count, so a root full of
                    # dotfiles can't report "N+" over an exactly countable drive. Gitignored files
                    # still pass here; their specs are not in scope until the level is read.
                    if (
                        _is_git_plumbing(rel)
                        or _is_internal_mount_path(rel)
                        or _is_hidden_path(rel)
                    ):
                        continue
                    kept.append(obj)
                subdir_prefixes.extend(level_subdirs)

            # Bounded COUNT: enough to know it's "more than the cap" — stop before descending further.
            if cap is not None and len(kept) >= cap:
                truncated = True
                break

            # This level's `.gitignore`s must be in scope BEFORE we prune this level's children.
            if gitignore_reads and len(specs) < _MAX_GITIGNORE_FILES:
                specs.extend(await self._read_gitignore_specs(gitignore_reads, specs))

            frontier = []
            for sub_prefix in subdir_prefixes:
                if (
                    sub_prefix in visited
                ):  # already walked (or a self-marker) — never re-list
                    continue
                dir_rel = (
                    sub_prefix[len(mount_base) :]
                    if sub_prefix.startswith(mount_base)
                    else sub_prefix
                ).rstrip("/")
                if not dir_rel:
                    continue
                # Every directory whose files the curated view would discard anyway. Pruning them
                # HERE, not after the walk, is what keeps `cap` a budget of COUNTABLE files: a big
                # `.claude/` or `agents/` tree would otherwise spend the budget and then be filtered
                # out, reporting a needless "N+" on a drive that could be counted exactly.
                if (
                    _is_git_plumbing(dir_rel)
                    or _is_internal_mount_path(dir_rel)
                    or _is_hidden_path(dir_rel)
                    or _path_gitignored(dir_rel, True, specs)
                ):
                    continue
                visited.add(sub_prefix)
                frontier.append(sub_prefix)
        return kept, specs, truncated

    async def list_files(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: Optional[str] = None,
        order: Optional[str] = None,
        limit: Optional[int] = None,
        depth: Optional[int] = None,
        with_counts: bool = False,
        git_aware: bool = False,
        include_gitignored: bool = False,
    ) -> MountFileList:
        """List a mount's files.

        Default (no `order`/`limit`/`depth`): the whole tree — real files plus synthesized folder
        entries — for the browsable explorer. When `order` (`recent`|`name`|`path`) or `limit` is
        given, a FLAT file view instead, sorted and truncated, with `total` reporting the full
        pre-limit count so the UI can show it without fetching the whole tree. When `depth=1`, ONE
        delimiter listing of just the top level (top-level files + folders, no descent) — the cheap
        "what's in this drive" summary.

        `git_aware` (default False) is OFF by design: a plain `list_files` returns the RAW object
        listing — every key under the prefix, `.git` plumbing and `.gitignore`-matched paths included
        — so the endpoint's contract is "list what's actually stored" for any consumer. When ON (the
        Agenta playground opts in on its own queries), the listing becomes the curated developer view:
        the `.git` directory and repo-`.gitignore`-matched paths (e.g. an agent's `npm install`
        output) are pruned, runner-internal artifacts are hidden, and — for perf — the flat/recency
        modes descend level-by-level pruning ignored DIRECTORIES at the store layer instead of
        enumerating a `node_modules` dump. Pruning drives both the count and the tree in that mode.
        The curated FLAT view (count + recency) additionally drops dot-prefixed paths; the browse and
        `depth=1` views keep them, so the explorer can still show them behind its own toggle.

        `include_gitignored` (git_aware only) surfaces `.gitignore`-matched files again — the UI's
        "show git-ignored files" toggle — while STILL hiding `.git` plumbing and runner internals.
        Applies to the `depth=1` and browse views (the drawer + its search); the summary flat/count
        view ignores it. Off by default.
        """
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        base = self._storage_key(mount=mount).rstrip("/")
        prefix = base
        if path:
            validate_file_path(path)
            prefix = self._storage_key(mount=mount, path=path).rstrip("/")

        list_prefix = prefix + "/"
        mount_base = base + "/"

        # SHALLOW view (`depth=1`): ONE delimiter listing of just this level — the immediate files and
        # folders under the prefix, with NO descent. Constant cost regardless of subtree size, so the
        # lazy drawer loads one directory at a time (the whole tree is never fetched to open it) and the
        # always-mounted summary can show "what's in this drive" cheaply.
        #
        # When `git_aware`, immediate children are pruned by `.git`, runner internals, AND repo
        # `.gitignore` — so `node_modules` and friends stay hidden while browsing, consistent with the
        # flat/browse curated views. When `with_counts`, each surviving subdir gets an `item_count` of
        # its own immediate (pruned) children via one bounded shallow list, run concurrently.
        if depth == 1 and order is None and limit is None:
            bucket = self._bucket()
            # git applies every ancestor's `.gitignore` to a path, so read the few that live from the
            # mount root down to THIS dir and prune the level (and the counts) with them.
            # `include_gitignored` keeps `.gitignore`-matched files (the user opted to see them) — so
            # there's nothing to prune with, and we skip the ancestor-`.gitignore` reads entirely.
            # `.git` plumbing and runner internals stay hidden regardless.
            specs: List[Tuple[str, "pathspec.PathSpec"]] = []
            if git_aware and not include_gitignored:
                path_rel = list_prefix[len(mount_base) :].rstrip("/")
                gi_dirs = [""]
                if path_rel:
                    segs = path_rel.split("/")
                    gi_dirs += ["/".join(segs[: i + 1]) for i in range(len(segs))]
                specs = await self._read_gitignore_specs(
                    [
                        (d, f"{mount_base}{d + '/' if d else ''}.gitignore")
                        for d in gi_dirs
                    ],
                    [],
                )

            def _keep(rel: str, is_dir: bool) -> bool:
                if not git_aware:
                    return True
                if _is_git_plumbing(rel) or _is_internal_mount_path(rel):
                    return False
                if include_gitignored:
                    return True
                return not (specs and _path_gitignored(rel, is_dir, specs))

            level_files, level_subdirs = await self.mounts_store.list_objects_shallow(
                bucket=bucket, prefix=list_prefix
            )
            shallow: List[MountFile] = []
            seen: set[str] = set()
            for obj in level_files:
                rel = (
                    obj.key[len(mount_base) :]
                    if obj.key.startswith(mount_base)
                    else obj.key
                )
                if not rel or not _keep(rel, False):
                    continue
                seen.add(rel)
                shallow.append(
                    MountFile(path=rel, size=obj.size, mtime=obj.mtime, etag=obj.etag)
                )
            subdir_rels: List[str] = []
            for sub_key in level_subdirs:
                rel = (
                    sub_key[len(mount_base) :]
                    if sub_key.startswith(mount_base)
                    else sub_key
                ).rstrip("/")
                # The store surfaces the prefix's OWN empty-folder marker as a subdir — that strips to
                # "" and is dropped, so the listing never contains the folder it's listing.
                if not rel or rel in seen or not _keep(rel, True):
                    continue
                seen.add(rel)
                subdir_rels.append(rel)

            counts: dict[str, int] = {}
            if with_counts and subdir_rels:
                semaphore = asyncio.Semaphore(_LIST_CONCURRENCY)

                async def _count_children(sub_rel: str) -> Tuple[str, int]:
                    async with semaphore:
                        c_files, c_subs = await self.mounts_store.list_objects_shallow(
                            bucket=bucket, prefix=f"{mount_base}{sub_rel}/"
                        )
                    child_seen: set[str] = set()
                    n = 0
                    for o in c_files:
                        r = (
                            o.key[len(mount_base) :]
                            if o.key.startswith(mount_base)
                            else o.key
                        )
                        if r and r != sub_rel and _keep(r, False):
                            child_seen.add(r)
                            n += 1
                    for s in c_subs:
                        r = (
                            s[len(mount_base) :] if s.startswith(mount_base) else s
                        ).rstrip("/")
                        if (
                            r
                            and r != sub_rel
                            and r not in child_seen
                            and _keep(r, True)
                        ):
                            child_seen.add(r)
                            n += 1
                    return sub_rel, n

                for sub_rel, n in await asyncio.gather(
                    *(_count_children(s) for s in subdir_rels)
                ):
                    counts[sub_rel] = n

            for rel in subdir_rels:
                shallow.append(
                    MountFile(
                        path=rel, size=0, is_folder=True, item_count=counts.get(rel)
                    )
                )
            return MountFileList(files=shallow, total=len(shallow))

        # RECENCY / FLAT view (order or limit set) — FILES only, the query shown on every load.
        if order is not None or limit is not None:
            # Count-only (`limit=0`, no order): the summary derives its recents from records, so it
            # only needs a BOUNDED count — cap the descent so a huge tree can't run away.
            count_only = limit == 0 and order is None
            cap = _COUNT_CAP if count_only else None
            if git_aware:
                # Descend pruning ignored/plumbing DIRECTORIES at the store level (never enumerate a
                # `node_modules` dump) rather than scanning the whole object set.
                store_files, specs, truncated = await self._list_pruned_files(
                    base_prefix=list_prefix, mount_base=mount_base, cap=cap
                )
            elif cap is not None:
                # RAW count-only: page until MORE than `cap` real files are known to exist (the UI
                # then shows "N+") or the tree is exhausted, so a huge tree can't run away (matches
                # the git-aware branch's bounded-count contract). `has_more` counts OBJECTS, not
                # files, so truncation is decided on the file count alone — folder markers never
                # inflate `total` into a false "N+" (they are assumed sparse; a marker-only tree is
                # the one case still paged to exhaustion).
                store_files = []
                specs: List[Tuple[str, "pathspec.PathSpec"]] = []
                truncated = False
                start_after: Optional[str] = None
                while len(store_files) <= cap:
                    objs, has_more = await self.mounts_store.list_objects_page(
                        bucket=self._bucket(),
                        prefix=list_prefix,
                        start_after=start_after,
                        max_keys=max(cap, 200),
                    )
                    if not objs:
                        break
                    start_after = objs[-1].key
                    store_files.extend(o for o in objs if not o.key.endswith("/"))
                    if not has_more:
                        break
                if len(store_files) > cap:
                    truncated = True
                    store_files = store_files[:cap]
            else:
                # RAW: every object under the prefix, no pruning (matches the plain-endpoint contract).
                objects = await self.mounts_store.list_objects_v2(
                    bucket=self._bucket(), prefix=list_prefix
                )
                store_files = [o for o in objects if not o.key.endswith("/")]
                specs: List[Tuple[str, "pathspec.PathSpec"]] = []
                truncated = False
            files = [
                MountFile(
                    path=(
                        o.key[len(mount_base) :]
                        if o.key.startswith(mount_base)
                        else o.key
                    ),
                    size=o.size,
                    mtime=o.mtime,
                    etag=o.etag,
                )
                for o in store_files
            ]
            if git_aware:
                # The descent already pruned these as whole DIRECTORIES. What is left to drop is the
                # matching FILE sitting in a KEPT directory — a stray `*.pyc`, a root `.gitignore` or
                # `.env`, a `.agenta-*` marker — which no directory prune can reach.
                #
                # Hidden files leave the curated flat view entirely: this is the "N files" badge and
                # the recency list it labels, which are about user content, not plumbing. The
                # browsable tree still lists them (dimmed, behind the UI's "show hidden" toggle),
                # which is why they drop here and not in the browse/`depth=1` views.
                files = [f for f in files if not _is_git_plumbing(f.path)]
                if specs:
                    files = [
                        f for f in files if not _path_gitignored(f.path, False, specs)
                    ]
                files = [f for f in files if not _is_internal_mount_path(f.path)]
                files = [f for f in files if not _is_hidden_path(f.path)]
            total = len(files)
            if count_only:
                return MountFileList(files=[], total=total, total_capped=truncated)
            if order == "recent":
                if git_aware:
                    # Hidden/internal plumbing is already gone above; roll a fresh directory into
                    # one folder row so the list reads as "what did I just work on".
                    entries = _rollup_recent_entries(files, limit)
                    return MountFileList(files=entries, total=total)
                # RAW recency: newest object-store mtime first, no rollup/hidden pruning.
                files.sort(key=lambda f: f.mtime or 0, reverse=True)
                if limit is not None:
                    files = files[: max(0, limit)]
                return MountFileList(files=files, total=total)
            if order == "name":
                files.sort(key=lambda f: basename(f.path).lower())
            elif order == "path":
                files.sort(key=lambda f: f.path.lower())
            if limit is not None:
                files = files[: max(0, limit)]
            return MountFileList(files=files, total=total)

        # BROWSE view (no order/limit): the whole tree + synthesized folder entries, via the flat
        # listing (it must surface empty-folder markers, and only opens on demand — not on every load).
        objects = await self.mounts_store.list_objects_v2(
            bucket=self._bucket(), prefix=list_prefix
        )
        browse_files: List[MountFile] = []
        folders: set[str] = set()
        gitignore_keys: List[Tuple[str, str]] = []
        for obj in objects:
            key = obj.key
            rel = key[len(mount_base) :] if key.startswith(mount_base) else key
            # Hide bare trailing-slash marker objects (empty-folder markers).
            if key.endswith("/"):
                folder_rel = rel.rstrip("/")
                if folder_rel:
                    folders.add(folder_rel)
                continue
            browse_files.append(
                MountFile(path=rel, size=obj.size, mtime=obj.mtime, etag=obj.etag)
            )
            if rel == ".gitignore" or rel.endswith("/.gitignore"):
                dir_rel = "" if rel == ".gitignore" else rel[: -len("/.gitignore")]
                gitignore_keys.append((dir_rel, key))

        # RAW (git_aware off): keep `.git` + gitignored entries — the plain-endpoint contract. When ON,
        # prune `.git` plumbing (always) and repo-`.gitignore`-matched paths (unless `include_gitignored`,
        # where the user opted to see them — `.git` still goes).
        if git_aware:
            browse_files = [f for f in browse_files if not _is_git_plumbing(f.path)]
            folders = {d for d in folders if not _is_git_plumbing(d)}
            if not include_gitignored and gitignore_keys:
                specs = await self._load_gitignore_specs(gitignore_keys=gitignore_keys)
                if specs:
                    browse_files = [
                        f
                        for f in browse_files
                        if not _path_gitignored(f.path, False, specs)
                    ]
                    folders = {
                        d for d in folders if not _path_gitignored(d, True, specs)
                    }

        existing = {f.path for f in browse_files}
        for folder_rel in sorted(folders):
            if folder_rel not in existing:
                browse_files.append(MountFile(path=folder_rel, size=0, is_folder=True))

        return MountFileList(files=browse_files, total=len(browse_files))

    async def read_file_bytes(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
        max_bytes: Optional[int] = None,
    ) -> bytes:
        """Raw object bytes — the basis for binary download (no lossy decode).

        With `max_bytes`, a larger object raises `StoreObjectTooLarge` after buffering at
        most `max_bytes + 1` bytes of it."""
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        key = self._storage_key(mount=mount, path=path)
        if max_bytes is None:
            return await self.mounts_store.get_object(bucket=self._bucket(), key=key)
        body, _ = await self.mounts_store.get_object_with_etag(
            bucket=self._bucket(), key=key, max_bytes=max_bytes
        )
        return body

    def _level_prefix(self, *, mount: Mount, path: str) -> str:
        folder = path.strip("/")
        if not folder:
            return self._storage_key(mount=mount)
        validate_file_path(folder)
        return self._storage_key(mount=mount, path=folder) + "/"

    async def list_shallow_entries(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str = "",
        max_keys: Optional[int] = None,
    ) -> MountShallowEntries:
        """One directory level under `path` ("" is the mount root), reading at most
        `max_keys` entries from the store."""
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)
        return await self._shallow_entries(
            mount=mount,
            prefix=self._level_prefix(mount=mount, path=path),
            max_keys=max_keys,
        )

    async def _shallow_entries(
        self, *, mount: Mount, prefix: str, max_keys: Optional[int]
    ) -> MountShallowEntries:
        base = self._storage_key(mount=mount)
        files, subdirs = await self.mounts_store.list_objects_shallow(
            bucket=self._bucket(), prefix=prefix, max_keys=max_keys
        )
        entries = MountShallowEntries()
        for obj in files:
            rel = obj.key[len(base) :] if obj.key.startswith(base) else obj.key
            if rel:
                entries.files.append(
                    MountFile(path=rel, size=obj.size, mtime=obj.mtime, etag=obj.etag)
                )
        for subdir in subdirs:
            if subdir == prefix:
                continue
            rel = (subdir[len(base) :] if subdir.startswith(base) else subdir).strip(
                "/"
            )
            if rel:
                entries.folders.append(rel)
        return entries

    async def list_tree_bounded(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        max_keys: int,
        skip_folder: Callable[[str], bool],
    ) -> MountBoundedTree:
        """Walk the mount breadth-first, ONE directory at a time, under one entry budget.

        Each listing asks the store for `remaining + 1` entries, so the extra entry proves
        the budget is exceeded without reading further: a level with 50,000 objects costs at
        most `max_keys + 1` of them. A folder `skip_folder` accepts is listed once and
        never descended."""
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)
        tree = MountBoundedTree()
        remaining = max_keys
        queue: deque[str] = deque([self._storage_key(mount=mount)])
        visited: set[str] = set(queue)
        while queue:
            prefix = queue.popleft()
            level = await self._shallow_entries(
                mount=mount, prefix=prefix, max_keys=remaining + 1
            )
            folders = sorted(level.folders)
            files = sorted(level.files, key=lambda f: f.path)
            if len(files) + len(folders) > remaining:
                tree.is_truncated = True
                kept_folders = folders[:remaining]
                files = files[: remaining - len(kept_folders)]
                folders = kept_folders
            for folder in folders:
                tree.entries.append(MountFile(path=folder, is_folder=True))
            tree.entries.extend(files)
            remaining -= len(folders) + len(files)
            if tree.is_truncated:
                break
            for folder in folders:
                child = self._storage_key(mount=mount, path=folder) + "/"
                if child in visited or skip_folder(folder):
                    continue
                visited.add(child)
                queue.append(child)
        return tree

    async def stat_file(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
    ) -> StoreObject:
        """Size and etag of one file, so callers can bound a read before making it."""
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        key = self._storage_key(mount=mount, path=path)
        return await self.mounts_store.stat_object(bucket=self._bucket(), key=key)

    async def build_archive_work_list(
        self,
        *,
        project_id: UUID,
        mounts: List[MountArchiveSource],
    ) -> List[Tuple[str, str, int, Optional[int]]]:
        """Build the ordered archive work list for the given mounts.

        Each mount is a ``(mount_id, zip_prefix, source_path)``:
        ``source_path`` scopes it to a FOLDER within the mount ("" = the whole mount, for "download
        all"); ``zip_prefix`` places its files under ``prefix/`` in the zip (e.g. "agent-files" for
        the folded agent mount). Folder markers are skipped. Each work item is a
        ``(zip_path, storage_key, size, mtime)`` tuple.

        The sources share ONE zip namespace, so the merged list is passed through
        ``_resolve_zip_namespace`` — a member the store allows but a zip cannot carry alongside its
        neighbours (a file shadowing a directory, a duplicate path) is dropped there.
        """
        bucket = self._bucket()

        work: List[Tuple[str, str, int, Optional[int]]] = []
        for source in mounts:
            if source.archive_prefix:
                validate_file_path(source.archive_prefix)
            if source.source_path:
                validate_file_path(source.source_path)
            mount = await self._resolve_mount(
                project_id=project_id, mount_id=source.mount_id
            )
            mount_base = self._storage_key(mount=mount)
            is_session_cwd = _is_session_cwd_mount(mount)
            pfx_segments = _safe_zip_segments(source.archive_prefix)
            src = source.source_path.strip("/")
            # Scope the listing to a folder when `source_path` is set (folder download); the
            # rel path still keeps the folder, so the zip has "<folder>/…" entries.
            list_prefix = f"{mount_base}{src}/" if src else mount_base
            objects = await self.mounts_store.list_objects_v2(
                bucket=bucket, prefix=list_prefix
            )
            for obj in objects:
                if obj.key.endswith("/"):
                    continue
                rel = (
                    obj.key[len(mount_base) :]
                    if obj.key.startswith(mount_base)
                    else obj.key
                )
                # The runner's `agent-files` link, degraded by geesefs into an object in the cwd
                # store. A runner artifact, not user content (the runner unlinks anything else at
                # that path), and the drive hides it — so it has no place in the zip either.
                if is_session_cwd and rel.strip("/") == _AGENT_FILES_LINK_NAME:
                    continue
                rel_segments = _zip_segments(rel)
                # Store keys come from signed-credential writers, so `rel` can carry `..` or a
                # backslash. Don't REWRITE such a key — `a/../report.txt` would collapse onto a real
                # `a/report.txt` and overwrite it on extraction — skip the member instead.
                if _has_unsafe_zip_segment(rel_segments):
                    log.warning(
                        "mounts.archive: skipping member with unsafe store key",
                        key=obj.key,
                    )
                    continue
                zip_path = "/".join([*pfx_segments, *rel_segments])
                work.append((zip_path, obj.key, obj.size or 0, obj.mtime))

        return _resolve_zip_namespace(work)

    async def iter_archive_members(
        self,
        *,
        work: List[Tuple[str, str, int, Optional[int]]],
        concurrency: int = _ARCHIVE_READ_CONCURRENCY,
    ) -> AsyncIterator[Tuple[str, int, Optional[int], bytes]]:
        """Yield ``(zip_path, size, mtime, raw_bytes)`` with bounded ordered prefetch."""
        bucket = self._bucket()

        # Ordered bounded-concurrency prefetch: keep ~`concurrency` reads in flight, yield in order.
        inflight: deque = deque()
        cursor = 0

        def schedule() -> None:
            nonlocal cursor
            while len(inflight) < max(1, concurrency) and cursor < len(work):
                zip_path, key, size, mtime = work[cursor]
                task = asyncio.create_task(
                    self.mounts_store.get_object(bucket=bucket, key=key)
                )
                inflight.append((zip_path, size, mtime, task))
                cursor += 1

        try:
            schedule()
            while inflight:
                zip_path, size, mtime, task = inflight.popleft()
                body = await task
                yield zip_path, size, mtime, body
                schedule()
        finally:
            # Client disconnect / early close: cancel reads still in flight so they don't orphan.
            for _zip_path, _size, _mtime, task in inflight:
                task.cancel()

    async def read_file(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
    ) -> MountFileContent:
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        key = self._storage_key(mount=mount, path=path)
        try:
            body, etag = await self.mounts_store.get_object_with_etag(
                bucket=self._bucket(), key=key, max_bytes=_TEXT_READ_MAX_BYTES
            )
        except StoreObjectTooLarge as e:
            raise MountFileTooLarge(max_bytes=e.max_bytes) from e
        try:
            content, is_utf8 = body.decode("utf-8"), True
        except UnicodeDecodeError:
            content, is_utf8 = body.decode("utf-8", "replace"), False
        return MountFileContent(path=path, content=content, etag=etag, is_utf8=is_utf8)

    async def write_file(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
        content: bytes,
        if_match: Optional[str] = None,
        if_none_match_any: bool = False,
    ) -> MountFileWritten:
        """Write `content` to `path`. `if_match` writes only over the given etag,
        `if_none_match_any` only creates; a failed condition raises `MountPreconditionFailed`
        with the current etag (None when the file is absent). Neither set: unconditional."""
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        key = self._storage_key(mount=mount, path=path)
        try:
            result = await self.mounts_store.put_object(
                bucket=self._bucket(),
                key=key,
                body=content,
                if_match=if_match,
                if_none_match_any=if_none_match_any,
            )
        except StorePreconditionFailed as e:
            raise MountPreconditionFailed(etag=e.current_etag) from e
        return MountFileWritten(path=path, size=result.size, etag=result.etag)

    async def create_folder(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
    ) -> MountFolderCreated:
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        # Object stores have no directories; a trailing-slash zero-byte marker
        # is the S3 console convention for an explicit empty folder.
        folder = path.strip("/")
        key = self._storage_key(mount=mount, path=folder) + "/"
        await self.mounts_store.put_object(
            bucket=self._bucket(),
            key=key,
            body=b"",
        )
        return MountFolderCreated(path=folder)

    async def delete_path(
        self,
        *,
        project_id: UUID,
        mount_id: UUID,
        path: str,
        if_match: Optional[str] = None,
    ) -> MountFileDeleted:
        """Delete the file at `path`, or a folder and everything under it. With `if_match` only
        the exact file object is deleted, and only while its etag still equals `if_match`;
        otherwise `MountPreconditionFailed` carries the current etag (None when absent — a
        missing file or a folder, which has no etag)."""
        validate_file_path(path)
        mount = await self._resolve_mount(project_id=project_id, mount_id=mount_id)

        # A file matches one exact key; a folder matches keys under "<path>/".
        # List the folder prefix to avoid `foo` falsely matching `foobar`.
        exact_key = self._storage_key(mount=mount, path=path.rstrip("/"))
        folder_prefix = exact_key + "/"
        bucket = self._bucket()

        if if_match is not None:
            try:
                count = await self.mounts_store.delete_object_if_match(
                    bucket=bucket, key=exact_key, if_match=if_match
                )
            except StorePreconditionFailed as e:
                raise MountPreconditionFailed(etag=e.current_etag) from e
            return MountFileDeleted(deleted=path, count=count)

        objects = await self.mounts_store.list_objects_v2(
            bucket=bucket,
            prefix=folder_prefix,
        )
        keys = [obj.key for obj in objects]

        # The exact file (or the folder marker) may also exist alongside contents.
        single = await self.mounts_store.list_objects_v2(
            bucket=bucket,
            prefix=exact_key,
        )
        if any(obj.key == exact_key for obj in single):
            keys.append(exact_key)

        unique_keys = list(dict.fromkeys(keys))
        if not unique_keys:
            raise MountFileNotFound()

        count = await self.mounts_store.delete_keys(
            bucket=bucket,
            keys=unique_keys,
        )
        return MountFileDeleted(deleted=path, count=count)
