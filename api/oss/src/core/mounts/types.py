from typing import Optional
from uuid import UUID

# Mount naming vocabulary. It lives here, below the service, because the protected-mount
# policy is enforced twice against the same rows — as a SQL predicate in the Postgres DAO
# and in Python in `MountsService` — and the two must not be able to drift apart.
RESERVED_SLUG_PREFIX = "__ag__"
# The reserved slug of an agent's own drive: `__ag__agent__<artifact id>__default`.
RESERVED_AGENT_SLUG_PREFIX = f"{RESERVED_SLUG_PREFIX}agent__"
SESSION_SLUG_PREFIX = f"{RESERVED_SLUG_PREFIX}session__"
ATTACHMENTS_MOUNT_NAME = "attachments"
ATTACHMENTS_MOUNT_PURPOSE = "session_attachment_originals"

# Object-key root of every mount. A stored prefix is `mounts/<scope_id>/<mount_id>`, relative to
# the store namespace. Mounts created by 0.125.0 or later store the organization layout (the
# Postgres DAO builds it in the insert statement); older mounts keep the project layout.
MOUNTS_KEY_ROOT = "mounts"


def is_static_agent_drive_slug(slug: str, *, agent_slug: str) -> bool:
    """The slug of a static catalog agent's own drive: the agent's reserved slug, `__`,
    and a label (`__ag__builder__learning`). A user never creates an `__ag__` slug, so
    nobody can take it first. Never one of the minted forms above (an agent's drive by
    its id, a session drive), whatever the agent's slug."""
    return (
        agent_slug.startswith(RESERVED_SLUG_PREFIX)
        and slug.startswith(f"{agent_slug}__")
        and not slug.startswith((RESERVED_AGENT_SLUG_PREFIX, SESSION_SLUG_PREFIX))
    )


def project_storage_prefix(
    *,
    project_id: UUID,
    mount_id: UUID,
) -> str:
    """`mounts/<project_id>/<mount_id>`: namespace-relative, no trailing slash.

    The layout of every mount created by earlier versions.
    """
    return f"{MOUNTS_KEY_ROOT}/{project_id}/{mount_id}"


def organization_storage_prefix(
    *,
    organization_id: UUID,
    mount_id: UUID,
) -> str:
    """`mounts/<organization_id>/<mount_id>`: namespace-relative, no trailing slash.

    The layout of every mount created by 0.125.0 or later.
    """
    return f"{MOUNTS_KEY_ROOT}/{organization_id}/{mount_id}"


# Backslash, so the escaped pattern below survives a `LIKE ... ESCAPE` round trip.
PROTECTED_MOUNT_SLUG_LIKE_ESCAPE = "\\"


def _escape_like(value: str) -> str:
    escaped = value.replace(
        PROTECTED_MOUNT_SLUG_LIKE_ESCAPE,
        PROTECTED_MOUNT_SLUG_LIKE_ESCAPE * 2,
    )
    for wildcard in ("%", "_"):
        escaped = escaped.replace(
            wildcard,
            f"{PROTECTED_MOUNT_SLUG_LIKE_ESCAPE}{wildcard}",
        )
    return escaped


def protected_mount_slug_like_pattern() -> str:
    """The `LIKE` pattern matching every attachments slug `mint_session_slug` can mint.

    The session uuid5 segment is the only wildcard; the literal underscores are escaped
    so they cannot match an arbitrary character.
    """
    return (
        f"{_escape_like(SESSION_SLUG_PREFIX)}%"
        f"{_escape_like(f'__{ATTACHMENTS_MOUNT_NAME}')}"
    )


class MountError(Exception):
    def __init__(self, message: str = "Mount error."):
        self.message = message
        super().__init__(message)


class MountNotFound(MountError):
    def __init__(self, message: str = "Mount not found."):
        super().__init__(message)


class MountSlugConflict(MountError):
    def __init__(
        self, message: str = "A mount with this slug already exists in the project."
    ):
        super().__init__(message)


class MountSlugReserved(MountError):
    def __init__(self, slug: str = "slug"):
        super().__init__(
            f"The slug prefix '__ag__' is reserved; choose a different slug than '{slug}'."
        )
        self.slug = slug


class MountNameInvalid(MountError):
    def __init__(self, name: str = "name"):
        super().__init__(
            f"Mount name '{name}' is not a canonical slug: use lowercase letters, digits, "
            "and single dashes (e.g. 'cwd', 'claude-projects')."
        )
        self.name = name


class MountArtifactIdInvalid(MountError):
    def __init__(self, artifact_id: str = "artifact_id"):
        super().__init__(f"Artifact id '{artifact_id}' must be a valid UUID.")
        self.artifact_id = artifact_id


class MountArtifactNotFound(MountError):
    def __init__(self, artifact_id: str = "artifact_id"):
        super().__init__(f"Artifact '{artifact_id}' was not found in this project.")
        self.artifact_id = artifact_id


class MountImmutableField(MountError):
    def __init__(self, field: str = "field"):
        super().__init__(f"Mount field '{field}' is immutable after creation.")
        self.field = field


class MountDataInvalid(MountError):
    def __init__(
        self, message: str = "Mount bucket or prefix contains invalid characters."
    ):
        super().__init__(message)


class MountPathInvalid(MountError):
    def __init__(
        self,
        message: str = "File path contains invalid characters or escapes the mount.",
    ):
        super().__init__(message)


class MountFileNotFound(MountError):
    def __init__(self, message: str = "No such file or folder."):
        super().__init__(message)


class MountPreconditionFailed(MountError):
    """An `If-Match` / `If-None-Match: *` condition on a file write or delete did not hold.
    `etag` is the object's current etag, or None when it does not exist."""

    def __init__(self, etag: Optional[str] = None):
        super().__init__("File precondition failed.")
        self.etag = etag


class MountFileTooLarge(MountError):
    """A text read refused a file larger than `max_bytes`; the download endpoint serves it."""

    def __init__(self, max_bytes: int):
        super().__init__(
            f"File is larger than {max_bytes} bytes and cannot be read as text. "
            "Use the download endpoint (/mounts/{mount_id}/files/download) instead."
        )
        self.max_bytes = max_bytes


class MountStorageError(MountError):
    def __init__(self, message: str = "Mount storage request failed."):
        super().__init__(message)


class MountStorageUnavailable(MountStorageError):
    def __init__(self, message: str = "Mount storage backend is not configured."):
        super().__init__(message)


class MountProtected(MountError):
    def __init__(self, message: str = "Mount is protected."):
        super().__init__(message)
