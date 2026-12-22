"""One Composio project per Agenta organization, and the checks before every tenant call.

Composio keeps connected accounts, auth configs and webhooks per project, and a project key
reaches only its own project. Every call that names a Composio user, a connected account or
a trigger instance asks `ComposioProjects` for its key. The answer is the key of the project
the account lives in, and only after the call is shown to stay inside the calling
organization. A call that names another organization's user or project is refused before a
request leaves, and the refusal is logged with both organizations.

The Composio organization key reaches every project. Only `ComposioOrganizationClient`
holds it, and it makes exactly one call: create a project with its key.
"""

import asyncio
import time
from dataclasses import dataclass
from typing import (
    TYPE_CHECKING,
    Any,
    Awaitable,
    Callable,
    Dict,
    Optional,
    Sequence,
    Tuple,
)
from uuid import UUID

import httpx

from oss.src.core.gateway.providers.composio.client import composio_http_client
from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.scope import ProviderScope, ProviderScopeRefused
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.secrets.types import SecretStorageError
from oss.src.utils.logging import get_module_logger

if TYPE_CHECKING:
    from oss.src.core.secrets.services import VaultService


log = get_module_logger(__name__)

_ORGANIZATION_ENTITY_PREFIX = "org:"
_RECORD_TTL_SECONDS = 300.0
# Only stored projects are cached, so the cache holds at most one entry per organization
# that has a project. The bound is a guard, not an expected size.
_CACHE_MAX_ENTRIES = 10_000
# After a failed creation, calls of the organization are refused this long without a
# lock or a call to Composio.
_CREATE_RETRY_SECONDS = 30.0
# The whole creation call, connect retries included. Below the vault's lock wait.
_CREATE_DEADLINE_SECONDS = 45.0
# Each creation holds a database connection while Composio answers.
_MAX_PARALLEL_CREATIONS = 3
_CREATION_SLOT_WAIT_SECONDS = 10.0


class ComposioProjectSetupError(Exception):
    """The organization's Composio project could not be made."""


@dataclass(frozen=True)
class ComposioProject:
    organization_id: UUID
    provider_project_id: str
    api_key: str

    def __repr__(self) -> str:  # never put the key in a log line or a traceback
        return (
            f"ComposioProject(organization_id={self.organization_id}, "
            f"provider_project_id={self.provider_project_id!r})"
        )


@dataclass(frozen=True)
class ComposioCredentials:
    """The key a call goes out with, and the project it reaches (None: the shared one)."""

    api_key: str
    provider_project_id: Optional[str]

    def __repr__(self) -> str:
        return f"ComposioCredentials(provider_project_id={self.provider_project_id!r})"


def _project_from_secret(organization_id: UUID, data: Any) -> ComposioProject:
    provider_project_id = (
        data.get("provider_project_id") if isinstance(data, dict) else None
    )
    api_key = data.get("api_key") if isinstance(data, dict) else None
    if (
        not isinstance(provider_project_id, str)
        or not provider_project_id
        or not isinstance(api_key, str)
        or not api_key
    ):
        raise ComposioProjectSetupError("the stored Composio project is incomplete")
    return ComposioProject(
        organization_id=organization_id,
        provider_project_id=provider_project_id,
        api_key=api_key,
    )


def project_name(organization_id: UUID) -> str:
    """The Composio project name of an organization: unique, stable, no customer name."""
    return f"agenta-{organization_id}"


class ComposioOrganizationClient:
    """The only holder of the Composio organization key."""

    def __init__(
        self,
        *,
        org_api_key: str,
        api_url: str,
        project_key_allowed_ips: Optional[Sequence[str]] = None,
        client: Optional[httpx.AsyncClient] = None,
    ):
        self._org_api_key = org_api_key
        self._api_url = api_url.rstrip("/")
        self._project_key_allowed_ips = [
            ip.strip() for ip in (project_key_allowed_ips or ()) if ip and ip.strip()
        ]
        self._client = client or composio_http_client()

    async def close(self) -> None:
        await self._client.aclose()

    def _headers(self) -> Dict[str, str]:
        return {"x-org-api-key": self._org_api_key, "Content-Type": "application/json"}

    async def create_project(self, *, name: str) -> Tuple[str, str]:
        """Make the project with a key; return its id and key.

        A 409 means a project with this name exists already. It is never taken over: it
        may belong to another deployment that shares the Composio organization, or to an
        earlier attempt here whose key was lost. An operator decides which."""
        if not self._api_url.startswith("https://"):
            # The organization key reaches every project; it never travels unencrypted.
            log.error(
                "[composio.projects] the Composio address is not HTTPS; no project made"
            )
            raise ComposioProjectSetupError("the Composio address is not HTTPS")
        payload: Dict[str, Any] = {"name": name, "should_create_api_key": True}
        if self._project_key_allowed_ips:
            payload["api_key_allowed_ips"] = list(self._project_key_allowed_ips)
        try:
            resp = await self._client.post(
                f"{self._api_url}/org/owner/project/new",
                headers=self._headers(),
                json=payload,
                # The organization key goes to this address only, never to a redirect.
                follow_redirects=False,
            )
            if resp.status_code == 409:
                log.error(
                    "[composio.projects] a Composio project with this name exists "
                    "already; it is not taken over. Check which deployment owns it.",
                    project_name=name,
                )
                raise ComposioProjectSetupError("the project name is taken")
            if resp.is_redirect:
                raise ComposioProjectSetupError("project creation answered a redirect")
            resp.raise_for_status()
            body = resp.json()
        except httpx.HTTPError as e:
            raise ComposioProjectSetupError(composio_log_reason(e)) from e
        except ValueError:
            raise ComposioProjectSetupError(
                "project creation returned no JSON"
            ) from None
        project_id = body.get("id") if isinstance(body, dict) else None
        api_key = body.get("api_key") if isinstance(body, dict) else None
        if not project_id or not api_key:
            raise ComposioProjectSetupError("project creation returned no id or key")
        return str(project_id), str(api_key)


class ComposioProjects:
    """Which Composio key a tenant call goes out with, after the organization checks."""

    def __init__(
        self,
        *,
        shared_api_key: str,
        api_url: str,
        vault: Optional["VaultService"],
        project_organization: Callable[[UUID], Awaitable[Optional[UUID]]],
        organization_client: Optional[ComposioOrganizationClient] = None,
    ):
        self._shared_api_key = shared_api_key
        # An organization's project key goes out over HTTPS only.
        self._https = api_url.startswith("https://")
        self._vault = vault
        self._project_organization = project_organization
        self._organization_client = organization_client
        self._cache: Dict[UUID, Tuple[ComposioProject, float]] = {}
        self._creations: Dict[UUID, "asyncio.Task[ComposioProject]"] = {}
        self._create_retry_at: Dict[UUID, float] = {}
        self._creation_slots = asyncio.Semaphore(_MAX_PARALLEL_CREATIONS)

    @property
    def project_per_organization(self) -> bool:
        return self._organization_client is not None and self._vault is not None

    async def close(self) -> None:
        # A creation in progress ends first, so its key is stored.
        await asyncio.gather(*self._creations.values(), return_exceptions=True)
        self._cache.clear()
        if self._organization_client is not None:
            await self._organization_client.close()

    # ------------------------------------------------------------------
    # The one entry point of the adapters
    # ------------------------------------------------------------------

    async def credentials(
        self,
        *,
        scope: ProviderScope,
        provider_user_id: Optional[str] = None,
    ) -> ComposioCredentials:
        """The key for one call, or `ProviderScopeRefused` when the call leaves its
        organization.

        - On a stored connection that names a project: that project (it must be this
          organization's).
        - On a stored connection that names no project: with project-per-organization on,
          a connection with an account is refused (it must be reconnected) and a no-auth
          connection uses the organization's project (made on first use); with it off, the
          shared project.
        - Any other tenant call: the organization's project (made on first use when
          project-per-organization is on), else the shared project.
        """
        organization_id = scope.organization_id
        if provider_user_id is not None:
            await self._check_user(
                organization_id=organization_id, provider_user_id=provider_user_id
            )

        if scope.on_connection:
            if scope.provider_project_id is not None:
                project = await self.project(organization_id=organization_id)
                if (
                    project is None
                    or project.provider_project_id != scope.provider_project_id
                ):
                    project = await self.project(
                        organization_id=organization_id, fresh=True
                    )
                if (
                    project is None
                    or project.provider_project_id != scope.provider_project_id
                ):
                    self._refuse(
                        organization_id=organization_id,
                        reason="the connection's Composio project is not this organization's",
                        provider_project_id=scope.provider_project_id,
                    )
                return self._project_credentials(project)
            if not self.project_per_organization:
                return self._shared()
            if scope.has_account:
                self._refuse(
                    organization_id=organization_id,
                    reason="the connection was made in the shared project; it must be connected again",
                )

        project = await self.project(organization_id=organization_id)
        if project is None and self.project_per_organization:
            project = await self._create_shared(organization_id=organization_id)
        if project is None:
            return self._shared()
        return self._project_credentials(project)

    async def project(
        self, *, organization_id: UUID, fresh: bool = False
    ) -> Optional[ComposioProject]:
        """The organization's own project, or None when it has none."""
        if self._vault is None:
            return None
        now = time.monotonic()
        if not fresh:
            cached = self._cache.get(organization_id)
            if cached is not None and cached[1] > now:
                return cached[0]
        try:
            data = await self._vault.get_platform_secret(
                organization_id=organization_id,
                kind=SecretKind.COMPOSIO_PROJECT,
            )
        except SecretStorageError:
            raise ComposioProjectSetupError(
                "the Composio project store failed"
            ) from None
        # A missing project is not cached: another pod may make it at any moment.
        if data is None:
            return None
        project = _project_from_secret(organization_id, data)
        if len(self._cache) >= _CACHE_MAX_ENTRIES:
            self._cache.clear()
        self._cache[organization_id] = (project, now + _RECORD_TTL_SECONDS)
        return project

    # ------------------------------------------------------------------
    # Checks
    # ------------------------------------------------------------------

    async def _check_user(
        self, *, organization_id: UUID, provider_user_id: str
    ) -> None:
        """A Composio user id is a project id, or `org:<organization>:user:<user>` for a
        person's own connection. Either way it must belong to the calling organization."""
        if provider_user_id.startswith(_ORGANIZATION_ENTITY_PREFIX):
            parts = provider_user_id.split(":")
            well_formed = (
                len(parts) == 4
                and parts[2] == "user"
                and _as_uuid(parts[3]) is not None
            )
            owner_organization = _as_uuid(parts[1]) if well_formed else None
        else:
            project_id = _as_uuid(provider_user_id)
            owner_organization = (
                await self._project_organization(project_id) if project_id else None
            )

        if owner_organization is None:
            self._refuse(
                organization_id=organization_id,
                reason="the Composio user id names no known project or person",
            )
        if owner_organization != organization_id:
            self._refuse(
                organization_id=organization_id,
                reason="the Composio user id belongs to another organization",
                other_organization_id=owner_organization,
            )

    def _refuse(
        self,
        *,
        organization_id: UUID,
        reason: str,
        other_organization_id: Optional[UUID] = None,
        provider_project_id: Optional[str] = None,
    ) -> None:
        log.warning(
            "[composio.scope] call refused",
            organization_id=str(organization_id),
            other_organization_id=(
                str(other_organization_id) if other_organization_id else None
            ),
            provider_project_id=provider_project_id,
            reason=reason,
        )
        raise ProviderScopeRefused(reason)

    # ------------------------------------------------------------------
    # Keys
    # ------------------------------------------------------------------

    def _project_credentials(self, project: ComposioProject) -> ComposioCredentials:
        if not self._https:
            log.error(
                "[composio.projects] the Composio address is not HTTPS; "
                "an organization project key is not sent"
            )
            raise ComposioProjectSetupError("the Composio address is not HTTPS")
        return ComposioCredentials(
            api_key=project.api_key, provider_project_id=project.provider_project_id
        )

    def _shared(self) -> ComposioCredentials:
        return ComposioCredentials(
            api_key=self._shared_api_key, provider_project_id=None
        )

    async def _create_shared(self, *, organization_id: UUID) -> ComposioProject:
        """One creation for each organization in this process. The other callers wait for
        it without a database connection, and a caller that goes away does not stop it."""
        creation = self._creations.get(organization_id)
        if creation is None:
            if self._create_retry_at.get(organization_id, 0.0) > time.monotonic():
                raise ComposioProjectSetupError("project creation failed a moment ago")
            creation = asyncio.create_task(
                self._create(organization_id=organization_id)
            )
            self._creations[organization_id] = creation

            def _done(task: "asyncio.Task[ComposioProject]") -> None:
                self._creations.pop(organization_id, None)
                if task.cancelled() or task.exception() is not None:
                    if len(self._create_retry_at) >= _CACHE_MAX_ENTRIES:
                        self._create_retry_at.clear()
                    self._create_retry_at[organization_id] = (
                        time.monotonic() + _CREATE_RETRY_SECONDS
                    )
                else:
                    self._create_retry_at.pop(organization_id, None)

            creation.add_done_callback(_done)
        return await asyncio.shield(creation)

    async def _create(self, *, organization_id: UUID) -> ComposioProject:
        assert self._vault is not None and self._organization_client is not None
        client = self._organization_client
        created_project_id: Optional[str] = None

        async def create() -> Dict[str, str]:
            nonlocal created_project_id
            try:
                async with asyncio.timeout(_CREATE_DEADLINE_SECONDS):
                    provider_project_id, api_key = await client.create_project(
                        name=project_name(organization_id)
                    )
            except TimeoutError:
                raise ComposioProjectSetupError(
                    "project creation took too long"
                ) from None
            created_project_id = provider_project_id
            return {
                "provider_project_id": provider_project_id,
                "api_key": api_key,
            }

        try:
            try:
                await asyncio.wait_for(
                    self._creation_slots.acquire(), _CREATION_SLOT_WAIT_SECONDS
                )
            except TimeoutError:
                raise ComposioProjectSetupError(
                    "too many projects are being made"
                ) from None
            try:
                data = await self._vault.create_platform_secret_once(
                    organization_id=organization_id,
                    kind=SecretKind.COMPOSIO_PROJECT,
                    create=create,
                )
            finally:
                self._creation_slots.release()
        except BaseException as e:
            if created_project_id is not None:
                log.error(
                    "[composio.projects] project created at Composio but not stored",
                    organization_id=str(organization_id),
                    provider_project_id=created_project_id,
                )
            if isinstance(e, SecretStorageError):
                raise ComposioProjectSetupError(
                    "the Composio project store failed"
                ) from None
            raise
        project = _project_from_secret(organization_id, data)
        if len(self._cache) >= _CACHE_MAX_ENTRIES:
            self._cache.clear()
        self._cache[organization_id] = (project, time.monotonic() + _RECORD_TTL_SECONDS)
        log.info(
            "[composio.projects] organization project ready",
            organization_id=str(organization_id),
            provider_project_id=project.provider_project_id,
        )
        return project


def _as_uuid(value: str) -> Optional[UUID]:
    try:
        return UUID(value)
    except (TypeError, ValueError):
        return None
