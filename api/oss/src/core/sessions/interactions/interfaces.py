from abc import ABC, abstractmethod
from typing import Any, List, Optional
from uuid import UUID

from oss.src.core.sessions.interactions.dtos import (
    SessionInteraction,
    SessionInteractionCreate,
    SessionInteractionKind,
    SessionInteractionQuery,
    SessionInteractionTransition,
)
from oss.src.core.shared.dtos import Windowing


class SessionInteractionsDAOInterface(ABC):
    @abstractmethod
    async def create_interaction(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        interaction: SessionInteractionCreate,
    ) -> SessionInteraction: ...

    @abstractmethod
    async def fetch_interaction(
        self,
        *,
        project_id: UUID,
        #
        interaction_id: UUID,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> Optional[SessionInteraction]: ...

    @abstractmethod
    async def fetch_turn_interactions(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: str,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> List[SessionInteraction]: ...

    @abstractmethod
    async def transition_interaction(
        self,
        *,
        transition: SessionInteractionTransition,
        transaction: Optional[Any] = None,
    ) -> Optional[SessionInteraction]: ...

    @abstractmethod
    async def cancel_session_pending(
        self,
        *,
        project_id: UUID,
        session_id: str,
        except_turn_id: Optional[str] = None,
        except_tokens: Optional[List[str]] = None,
        only_turn_id: Optional[str] = None,
        kinds: Optional[List[SessionInteractionKind]] = None,
        except_carried_into_turn_id: Optional[str] = None,
        transaction: Optional[Any] = None,
    ) -> List[SessionInteraction]: ...

    @abstractmethod
    async def query_interactions(
        self,
        *,
        project_id: UUID,
        #
        query: Optional[SessionInteractionQuery] = None,
        windowing: Optional[Windowing] = None,
    ) -> List[SessionInteraction]: ...

    @abstractmethod
    async def delete_by_session_id(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> int: ...
