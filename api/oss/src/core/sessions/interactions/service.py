from typing import Any, Dict, List, Optional
from uuid import NAMESPACE_DNS, UUID, uuid5

from oss.src.core.access.dtos import RunEnvelope
from oss.src.core.sessions.interactions.dtos import (
    SessionInteraction,
    SessionInteractionCreate,
    SessionInteractionKind,
    SessionInteractionQuery,
    SessionInteractionTransition,
)
from oss.src.core.sessions.interactions.interfaces import (
    SessionInteractionsDAOInterface,
)
from oss.src.core.sessions.interactions.types import InteractionNotFound
from oss.src.core.sessions.records.dtos import SessionRecordEvent
from oss.src.core.sessions.records.service import RecordsService
from oss.src.core.shared.dtos import Windowing
from oss.src.dbs.redis.sessions.contract import (
    WATCH_INTERACTION_PENDING,
    WATCH_INTERACTION_RESOLVED,
)
from oss.src.core.sessions.watch.interfaces import SessionsWatchPublisherInterface
from oss.src.utils.logging import get_module_logger


_RECORD_NAMESPACE = uuid5(uuid5(NAMESPACE_DNS, "agenta"), "records")
log = get_module_logger(__name__)


def _watch_interaction_state(interaction: SessionInteraction) -> Dict[str, Any]:
    data: Dict[str, Any] = {}
    if interaction.data is not None:
        if (
            interaction.data.request is not None
            and interaction.data.request.tool_call_id is not None
        ):
            data["request"] = {"tool_call_id": interaction.data.request.tool_call_id}
        if interaction.data.resolution is not None:
            data["resolution"] = interaction.data.resolution
    return {
        "id": str(interaction.id) if interaction.id is not None else None,
        "session_id": interaction.session_id,
        "turn_id": interaction.turn_id,
        "token": interaction.token,
        "kind": interaction.kind.value,
        "status": interaction.status.value if interaction.status is not None else None,
        "data": data or None,
    }


class SessionInteractionsService:
    def __init__(
        self,
        *,
        interactions_dao: SessionInteractionsDAOInterface,
        watch_publisher: Optional[SessionsWatchPublisherInterface] = None,
        records_service: Optional[RecordsService] = None,
    ) -> None:
        self.interactions_dao = interactions_dao
        self._watch = watch_publisher
        self._records = records_service

    async def _publish_interaction(
        self,
        *,
        project_id: UUID,
        session_id: str,
        status: str,
        interactions: Optional[List[SessionInteraction]] = None,
    ) -> None:
        # Fire-and-forget relay notification; the publisher never raises.
        if self._watch is not None:
            await self._watch.interaction(
                project_id=str(project_id),
                session_id=session_id,
                status=status,
                interactions=(
                    [
                        _watch_interaction_state(interaction)
                        for interaction in interactions
                    ]
                    if interactions is not None
                    else None
                ),
            )

    async def create_interaction(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID] = None,
        #
        interaction: SessionInteractionCreate,
        envelope: RunEnvelope,
        supersede_older_turns: bool = False,
    ) -> SessionInteraction:
        """`envelope` is the asking run's envelope; the resume continues under it.

        With `supersede_older_turns`, an approval gate cancels the approvals still open from
        the session's older turns, so the approval inbox only ever holds one turn. The caller
        sets it only when the asking turn is the session's current one."""
        created = await self.interactions_dao.create_interaction(
            project_id=project_id,
            user_id=user_id,
            interaction=interaction.model_copy(update={"run_envelope": envelope}),
        )
        if (
            supersede_older_turns
            and created.kind == SessionInteractionKind.user_approval
            and created.turn_id
        ):
            try:
                await self.cancel_older_turn_approvals(
                    project_id=project_id,
                    session_id=created.session_id,
                    turn_id=created.turn_id,
                )
            except Exception:
                # The gate is created; a failed sweep leaves older approvals for the next one.
                log.warning(
                    "Failed to cancel older-turn approvals for session=%s turn=%s",
                    created.session_id,
                    created.turn_id,
                    exc_info=True,
                )
        await self._publish_interaction(
            project_id=project_id,
            session_id=interaction.session_id,
            status=WATCH_INTERACTION_PENDING,
            interactions=[created],
        )
        return created

    async def fetch_interaction(
        self,
        *,
        project_id: UUID,
        #
        interaction_id: UUID,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> SessionInteraction:
        result = await self.interactions_dao.fetch_interaction(
            project_id=project_id,
            interaction_id=interaction_id,
            transaction=transaction,
            for_update=for_update,
        )
        if result is None:
            raise InteractionNotFound(f"Interaction {interaction_id} not found")
        return result

    async def fetch_turn_interactions(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: str,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> List[SessionInteraction]:
        return await self.interactions_dao.fetch_turn_interactions(
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
            transaction=transaction,
            for_update=for_update,
        )

    async def transition_interaction(
        self,
        *,
        transition: SessionInteractionTransition,
        transaction: Optional[Any] = None,
        publish: bool = True,
    ) -> Optional[SessionInteraction]:
        result = await self.interactions_dao.transition_interaction(
            transition=transition,
            transaction=transaction,
        )
        if result is None:
            raise InteractionNotFound(
                f"Interaction with token {transition.token!r} not found or already terminal"
            )
        if publish:
            await self._publish_interaction(
                project_id=transition.project_id,
                session_id=transition.session_id,
                status=WATCH_INTERACTION_RESOLVED,
                interactions=[result],
            )
        return result

    async def cancel_session_pending(
        self,
        *,
        project_id: UUID,
        session_id: str,
        except_turn_id: Optional[str] = None,
        except_tokens: Optional[List[str]] = None,
        only_turn_id: Optional[str] = None,
        command_id: Optional[UUID] = None,
        transaction: Optional[Any] = None,
        publish: bool = True,
    ) -> int:
        cancelled = await self.interactions_dao.cancel_session_pending(
            project_id=project_id,
            session_id=session_id,
            except_turn_id=except_turn_id,
            except_tokens=except_tokens,
            only_turn_id=only_turn_id,
            transaction=transaction,
        )
        if cancelled and command_id is not None:
            await self._record_cancellations(
                project_id=project_id,
                session_id=session_id,
                cancelled=cancelled,
                command_id=command_id,
            )
        if cancelled and publish:
            await self.publish_session_pending_cancelled(
                project_id=project_id, session_id=session_id
            )
        return len(cancelled)

    async def cancel_older_turn_approvals(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: str,
    ) -> int:
        """Cancel the session's pending approvals from turns other than `turn_id`, sparing
        those a live resume carried into it. Child sessions have their own session id, so
        their approvals are never in range."""
        cancelled = await self.interactions_dao.cancel_session_pending(
            project_id=project_id,
            session_id=session_id,
            except_turn_id=turn_id,
            kinds=[SessionInteractionKind.user_approval],
            except_carried_into_turn_id=turn_id,
        )
        if cancelled:
            await self._record_cancellations(
                project_id=project_id,
                session_id=session_id,
                cancelled=cancelled,
            )
            await self.publish_session_pending_cancelled(
                project_id=project_id, session_id=session_id
            )
        return len(cancelled)

    async def _record_cancellations(
        self,
        *,
        project_id: UUID,
        session_id: str,
        cancelled: List[SessionInteraction],
        command_id: Optional[UUID] = None,
    ) -> None:
        if self._records is None:
            return
        try:
            await self._records.append_many(
                events=[
                    SessionRecordEvent(
                        project_id=project_id,
                        session_id=interaction.session_id,
                        record_id=uuid5(
                            _RECORD_NAMESPACE,
                            f"{interaction.session_id}:{interaction.token}:"
                            f"interaction_response:{interaction.turn_id or ''}",
                        ),
                        record_type="interaction_response",
                        record_source="agent",
                        attributes={
                            "type": "interaction_response",
                            "id": interaction.token,
                            "kind": interaction.kind.value,
                            "payload": {
                                "outcome": "cancelled",
                                "turnId": interaction.turn_id,
                                **(
                                    {"commandId": str(command_id)}
                                    if command_id is not None
                                    else {}
                                ),
                            },
                        },
                        turn_id=interaction.turn_id,
                    )
                    for interaction in cancelled
                ]
            )
        except Exception:
            log.warning(
                "Failed to append cancellation records for session=%s command=%s",
                session_id,
                command_id,
                exc_info=True,
            )

    async def publish_session_pending_cancelled(
        self, *, project_id: UUID, session_id: str
    ) -> None:
        await self._publish_interaction(
            project_id=project_id,
            session_id=session_id,
            status=WATCH_INTERACTION_RESOLVED,
        )

    async def publish_interaction_responded(
        self,
        *,
        project_id: UUID,
        session_id: str,
        interactions: List[SessionInteraction],
    ) -> None:
        await self._publish_interaction(
            project_id=project_id,
            session_id=session_id,
            status=WATCH_INTERACTION_RESOLVED,
            interactions=interactions,
        )

    async def query_interactions(
        self,
        *,
        project_id: UUID,
        #
        query: Optional[SessionInteractionQuery] = None,
        windowing: Optional[Windowing] = None,
    ) -> List[SessionInteraction]:
        return await self.interactions_dao.query_interactions(
            project_id=project_id,
            query=query,
            windowing=windowing,
        )

    async def delete_by_session_id(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> int:
        """Hard delete every interaction for a session (S7 delete fan-out, WP5)."""
        return await self.interactions_dao.delete_by_session_id(
            project_id=project_id,
            session_id=session_id,
        )
