from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field

from oss.src.core.shared.dtos import (
    Header,
    Identifier,
    Lifecycle,
    Reference,
    Slug,
)
from oss.src.core.sharing.dtos import AccessPolicy


class MountData(BaseModel):
    # The storage location is the row's `storage_prefix`, written by the server, never
    # caller-supplied. Kept as an (empty) model for forward-compatible mount metadata.
    pass


class MountFlags(BaseModel):
    pass


class Mount(Identifier, Slug, Header, Lifecycle):
    project_id: UUID
    # Namespace-relative object-key prefix, written once at insert. Internal: not serialized.
    storage_prefix: str = Field(exclude=True)
    session_id: Optional[str] = None
    agent_id: Optional[str] = None
    purpose: Optional[str] = None
    #
    data: MountData = Field(default_factory=MountData)
    #
    flags: MountFlags = Field(default_factory=MountFlags)
    tags: Optional[Dict[str, Any]] = None
    meta: Optional[Dict[str, Any]] = None
    #
    # The drive's sharing policy. Only `POST /mounts/query` sets it.
    access: Optional[AccessPolicy] = None
    # The agents the caller can see that use the drive. Only `POST /mounts/query` sets it.
    used_by: Optional[List[Reference]] = None


class MountCreate(Slug, Header):
    session_id: Optional[str] = None
    agent_id: Optional[str] = None
    purpose: Optional[str] = None
    #
    flags: MountFlags = Field(default_factory=MountFlags)
    tags: Optional[Dict[str, Any]] = None
    meta: Optional[Dict[str, Any]] = None


class MountEdit(Identifier, Header):
    flags: MountFlags = Field(default_factory=MountFlags)
    tags: Optional[Dict[str, Any]] = None
    meta: Optional[Dict[str, Any]] = None


class MountScope(BaseModel):
    """Which mount a check names: by `id`, or (for a mount not created yet) by the
    session it will belong to."""

    id: Optional[UUID] = None
    session_id: Optional[str] = None


class MountQuery(BaseModel):
    # Absent means only drives that belong to no session.
    session_id: Optional[str] = None
    agent_id: Optional[str] = None
    slugs: Optional[List[str]] = None
    include_archived: bool = False


# --- File ops (durable store contents, sandbox-independent) ----------------- #


class MountFile(BaseModel):
    # path is relative to the mount prefix; is_folder marks prefix entries.
    path: str
    size: int = 0
    is_folder: bool = False
    # Object-store LastModified as epoch milliseconds; None when the store omits it. Lets the UI
    # order files by recency regardless of how they were created (bash, Write tool, upload).
    mtime: Optional[int] = None
    # Direct-child count for a folder entry — only set when the recency view rolls a whole
    # freshly-written directory (e.g. a `git clone`) up into ONE folder row instead of flooding the
    # "recent files" list with its leaves. None for real files.
    item_count: Optional[int] = None
    # The object's unquoted store ETag — the `If-Match` token for a conditional write/delete.
    # None for folder entries.
    etag: Optional[str] = None


class MountFileList(BaseModel):
    files: List[MountFile] = Field(default_factory=list)
    # Entries this view would return BEFORE any limit — so a limited "latest N" listing still reports
    # the true total (the UI badge) without shipping the whole tree. Its unit follows the view: leaf
    # files only in the recency listing (order/limit set), files-plus-folders in the shallow (depth=1)
    # and browse modes.
    total: int = 0
    # `total` is a FLOOR, not exact — the count-only scan hit its cap on a very large tree, so the UI
    # shows "N+". False for an exhaustive count.
    total_capped: bool = False


class MountShallowEntries(BaseModel):
    """One directory level of a mount, paths relative to the mount root."""

    files: List[MountFile] = Field(default_factory=list)
    folders: List[str] = Field(default_factory=list)


class MountBoundedTree(BaseModel):
    """A breadth-first listing of a mount that stopped at a fixed entry budget.

    `entries` holds files and folders in visit order. Folders the caller marked as skipped
    are listed but never descended. `is_truncated` is true when the budget stopped the walk;
    the number of entries it did not visit is unknown."""

    entries: List[MountFile] = Field(default_factory=list)
    is_truncated: bool = False


class MountArchiveSource(BaseModel):
    """One mount to include in a download-all archive: which mount, which folder within it
    (`source_path`; "" = the whole mount), and the prefix its files sit under in the zip (the folded
    drive layout)."""

    mount_id: UUID
    source_path: str = ""
    archive_prefix: str = ""


class MountFileContent(BaseModel):
    path: str
    content: str
    etag: Optional[str] = None
    # False when the bytes are not valid UTF-8; `content` then holds U+FFFD for each bad byte.
    is_utf8: bool = True


class MountFileSeed(BaseModel):
    path: str
    content: bytes


class MaterializeEntriesResult(BaseModel):
    mount_id: UUID
    created: List[str] = Field(default_factory=list)
    preserved: List[str] = Field(default_factory=list)


class MountFileWritten(BaseModel):
    path: str
    size: int = 0
    etag: Optional[str] = None


class MountFolderCreated(BaseModel):
    path: str


class MountFileDeleted(BaseModel):
    deleted: str
    count: int = 0


# --- Signed credentials (sandbox injection) --------------------------------- #


class MountCredentials(BaseModel):
    """Short-lived, prefix-scoped credentials for a single mount.

    Signed API-side from the store's STS endpoint; the master key never leaves the
    API. Scoped to `[<namespace>/]<storage_prefix>/*` and expires within minutes,
    so a leak grants only this mount's prefix for a short window.
    """

    endpoint: Optional[str] = None
    region: str = "us-east-1"
    bucket: str
    # geesefs key suffix: `[<namespace>/]<storage_prefix>` (slug-independent).
    prefix: str
    access_key: str
    secret_key: str
    session_token: Optional[str] = None
    expires_at: Optional[datetime] = None
