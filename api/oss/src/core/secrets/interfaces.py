from abc import ABC, abstractmethod
from uuid import UUID
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence

from oss.src.core.secrets.dtos import (
    CachedEffectiveSecrets,
    CreateSecretDTO,
    EffectiveSecrets,
    SecretOwner,
    UpdateSecretDTO,
    SecretResponseDTO,
)
from oss.src.core.secrets.enums import SecretAvailability, SecretKind
from oss.src.core.secrets.managed import SecretManagementDTO


class LLMEndpointRegistrarInterface(ABC):
    """Keeps the LLM gateway's view of a connection in step with the stored secret.

    Declared on the secrets side and implemented on the gateways side: the vault owns the
    intent ("this connection exists, at this address, speaking this protocol"), the gateway
    owns the row. A direct `LLMGatewayService` injection would be a construction cycle,
    since that service already takes a resolver built over `VaultService`.

    Implementations never raise: a gateway failure must not make the vault unusable.
    """

    @abstractmethod
    async def register(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID] = None,
        #
        secret: SecretResponseDTO,
    ) -> None:
        """Upsert the endpoint this secret stands for, addressed by the secret's slug.

        Upsert rather than insert so a secret written before the gateway knew about it
        heals on its first edit.
        """
        raise NotImplementedError

    @abstractmethod
    async def deregister(
        self,
        *,
        project_id: UUID,
        #
        secret: SecretResponseDTO,
    ) -> None:
        """Drop the endpoint this secret stands for."""
        raise NotImplementedError


# A second write in the transaction of a secret write, called with the open session and the
# secret id right before the commit. When it raises, neither write is stored.
AlsoWrite = Callable[[Any, UUID], Awaitable[None]]


class SecretsDAOInterface:
    """Storage of the vault, addressed by owner.

    The methods take `owner: SecretOwner` instead of the column pair; the DAO maps the
    kind to the columns. A USER owner is a person inside one organization and reaches only
    that person's rows. With an ORGANIZATION owner the
    methods serve EE SSO (any kind) and, with `shareable=True`, organization connections:
    shareable kinds only, read with their selected projects.
    """

    def __init__(self):
        raise NotImplementedError

    async def create(
        self,
        *,
        owner: SecretOwner,
        create_secret_dto: CreateSecretDTO,
        management: Optional[SecretManagementDTO] = None,
        availability: Optional[SecretAvailability] = None,
        project_ids: Sequence[UUID] = (),
        user_id: Optional[UUID] = None,
        also_write: Optional[AlsoWrite] = None,
    ) -> SecretResponseDTO:
        """One transaction. With `availability` (an organization connection), the row
        and its selected projects of the same organization; any refusal leaves no row."""
        raise NotImplementedError

    async def get_by_id(
        self, *, owner: SecretOwner, secret_id: UUID, shareable: bool = False
    ) -> Optional[SecretResponseDTO]:
        raise NotImplementedError

    async def get_by_slug(
        self, *, owner: SecretOwner, secret_slug: str
    ) -> Optional[SecretResponseDTO]:
        raise NotImplementedError

    async def list(
        self, *, owner: SecretOwner, shareable: bool = False
    ) -> List[SecretResponseDTO]:
        raise NotImplementedError

    async def update(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        update_secret_dto: UpdateSecretDTO,
        user_id: Optional[UUID] = None,
        # Called with the row as it stands under the write lock, before the update is
        # applied. Every decision that reads stored state belongs here: a check made
        # against a snapshot read earlier is a check against a row another writer can
        # still have replaced. It may raise to refuse the update, and it may return None
        # to leave the row untouched: no write, no commit.
        resolve_update: Optional[
            Callable[[SecretResponseDTO, UpdateSecretDTO], Optional[UpdateSecretDTO]]
        ] = None,
        shareable: bool = False,
        also_write: Optional[AlsoWrite] = None,
    ) -> Optional[SecretResponseDTO]:
        raise NotImplementedError

    async def delete(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        authorize_delete: Optional[Callable[[SecretResponseDTO], None]] = None,
        shareable: bool = False,
    ) -> Optional[SecretResponseDTO]:
        """The deleted row, or None when the owner holds no such row. A row whose value
        does not open is deleted too, without `authorize_delete`, and comes back with
        empty `data`."""
        raise NotImplementedError

    async def delete_by_owner(self, *, owner: SecretOwner) -> int:
        """Delete every row of a person owner. Returns the count."""
        raise NotImplementedError

    async def list_by_ids(
        self, *, owner: SecretOwner, secret_ids: Sequence[UUID]
    ) -> List[SecretResponseDTO]:
        """The owner's rows among these ids, in one statement."""
        raise NotImplementedError

    async def list_sign_ins(
        self, *, owner: SecretOwner, slugs: Sequence[str]
    ) -> List[SecretResponseDTO]:
        """The owner's MCP sign-ins (OAuth grants and MCP tokens) at these slugs."""
        raise NotImplementedError

    async def delete_sign_ins(
        self, *, organization_id: UUID, project_id: UUID, slugs: Sequence[str]
    ) -> int:
        """Delete the MCP sign-ins at these slugs of the project and of every person in
        the organization, in one statement. Returns the count."""
        raise NotImplementedError

    async def has_personal_sign_ins(
        self, *, organization_id: UUID, slugs: Sequence[str]
    ) -> bool:
        """Whether any person in the organization holds an MCP sign-in at these slugs."""
        raise NotImplementedError

    async def load_effective(self, *, project_id: UUID) -> CachedEffectiveSecrets:
        """ONE statement: the project row's organization, the project's rows, and the
        shareable organization rows available to the project. An unknown project
        answers `organization_id=None` and no rows. Rows in the old format need a second
        statement, which decrypts them."""
        raise NotImplementedError

    async def open_effective(
        self, *, project_id: UUID, entry: CachedEffectiveSecrets
    ) -> EffectiveSecrets:
        """Decrypt an entry for the project of the request, without a statement. Raises
        `SecretDoesNotOpen` for an entry that belongs elsewhere or that the settings
        refuse."""
        raise NotImplementedError

    async def set_availability(
        self,
        *,
        owner: SecretOwner,
        secret_id: UUID,
        availability: SecretAvailability,
        project_ids: Sequence[UUID],
        user_id: Optional[UUID],
    ) -> Optional[SecretResponseDTO]:
        """Under the row lock: the availability and the selected projects of an
        organization connection, replaced in one transaction."""
        raise NotImplementedError

    async def list_organization_project_ids(
        self, *, organization_id: UUID
    ) -> List[UUID]:
        raise NotImplementedError

    async def get_platform_secret(
        self, *, organization_id: UUID, kind: SecretKind
    ) -> Optional[Dict[str, str]]:
        """Read the organization's platform secret of `kind`, or None when absent."""
        raise NotImplementedError

    async def create_platform_secret_once(
        self,
        *,
        organization_id: UUID,
        kind: SecretKind,
        create: Callable[[], Awaitable[Dict[str, str]]],
    ) -> Dict[str, str]:
        """Return the organization's platform secret of `kind`, creating it once under a
        per-organization transaction-level advisory lock."""
        raise NotImplementedError


class ProjectLimitsInterface(ABC):
    """Whether an organization may limit a credential to selected projects."""

    @abstractmethod
    async def allows_selected_projects(self, *, organization_id: UUID) -> bool:
        raise NotImplementedError
