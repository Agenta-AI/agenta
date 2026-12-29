from datetime import datetime, timedelta, timezone
from typing import Any, List, Optional
from uuid import UUID

from sqlalchemy import cast, delete as sa_delete, func, select, update as sa_update
from sqlalchemy.dialects.postgresql import JSON, JSONB, array
from sqlalchemy.exc import IntegrityError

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
from oss.src.core.shared.dtos import Windowing
from oss.src.dbs.postgres.sessions.interactions.dbes import SessionInteractionDBE
from oss.src.dbs.postgres.sessions.interactions.mappings import (
    map_interaction_dbe_to_dto,
    map_interaction_dto_to_dbe_create,
)
from oss.src.dbs.postgres.shared.engine import (
    TransactionsEngine,
    get_transactions_engine,
)
from oss.src.dbs.postgres.shared.utils import apply_windowing


PENDING_INTERACTION_TTL = timedelta(days=7)
# Marks a prior turn's pending gate that a live resume carried into this turn id.
CARRIED_INTO_TURN_ID = "carried_into_turn_id"


class SessionInteractionsDAO(SessionInteractionsDAOInterface):
    def __init__(self, engine: TransactionsEngine = None):
        if engine is None:
            engine = get_transactions_engine()
        self.engine = engine

    async def create_interaction(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        interaction: SessionInteractionCreate,
    ) -> SessionInteraction:
        dbe = map_interaction_dto_to_dbe_create(
            project_id=project_id,
            user_id=user_id,
            interaction=interaction,
        )

        try:
            async with self.engine.session() as session:
                session.add(dbe)
                await session.commit()
                await session.refresh(dbe)
            return map_interaction_dbe_to_dto(dbe)
        except IntegrityError:
            # uq_session_interactions_project_session_token — idempotent create
            async with self.engine.session() as session:
                stmt = select(SessionInteractionDBE).where(
                    SessionInteractionDBE.project_id == project_id,
                    SessionInteractionDBE.session_id == interaction.session_id,
                    SessionInteractionDBE.token == interaction.token,
                )
                result = await session.execute(stmt)
                existing = result.scalar_one_or_none()
            if existing is None:
                raise
            return map_interaction_dbe_to_dto(existing)

    async def fetch_interaction(
        self,
        *,
        project_id: UUID,
        #
        interaction_id: UUID,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> Optional[SessionInteraction]:
        async def execute(session: Any) -> Optional[SessionInteraction]:
            stmt = select(SessionInteractionDBE).where(
                SessionInteractionDBE.project_id == project_id,
                SessionInteractionDBE.id == interaction_id,
            )
            if for_update:
                stmt = stmt.with_for_update()
            result = await session.execute(stmt)
            dbe = result.scalar_one_or_none()
            return map_interaction_dbe_to_dto(dbe) if dbe is not None else None

        if transaction is not None:
            return await execute(transaction)
        async with self.engine.session() as session:
            return await execute(session)

    async def fetch_turn_interactions(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: str,
        transaction: Optional[Any] = None,
        for_update: bool = False,
    ) -> List[SessionInteraction]:
        async def execute(session: Any) -> List[SessionInteraction]:
            stmt = (
                select(SessionInteractionDBE)
                .where(
                    SessionInteractionDBE.project_id == project_id,
                    SessionInteractionDBE.session_id == session_id,
                    SessionInteractionDBE.turn_id == turn_id,
                )
                .order_by(SessionInteractionDBE.id)
            )
            if for_update:
                stmt = stmt.with_for_update()
            rows = (await session.execute(stmt)).scalars().all()
            return [map_interaction_dbe_to_dto(row) for row in rows]

        if transaction is not None:
            return await execute(transaction)
        async with self.engine.session() as session:
            return await execute(session)

    async def transition_interaction(
        self,
        *,
        transition: SessionInteractionTransition,
        transaction: Optional[Any] = None,
    ) -> Optional[SessionInteraction]:
        async def execute(session: Any) -> Optional[SessionInteraction]:
            # Only non-terminal interactions transition: pending (responded|resolved|
            # cancelled) and responded (resolved, when the runner consumes an API-plane
            # answer). resolved/cancelled are terminal.
            transition_values = {
                "status": transition.status.value,
                "updated_at": datetime.now(timezone.utc),
            }
            if transition.resolution is not None:
                # Preserve request/references while atomically adding the answer under the guard.
                transition_values["data"] = cast(
                    func.jsonb_set(
                        func.coalesce(
                            cast(SessionInteractionDBE.data, JSONB),
                            cast({}, JSONB),
                        ),
                        array(["resolution"]),
                        cast(transition.resolution, JSONB),
                        True,
                    ),
                    JSON,
                )
            stmt = (
                sa_update(SessionInteractionDBE)
                .where(
                    SessionInteractionDBE.project_id == transition.project_id,
                    SessionInteractionDBE.session_id == transition.session_id,
                    SessionInteractionDBE.token == transition.token,
                    SessionInteractionDBE.status.in_(("pending", "responded")),
                )
                .values(**transition_values)
                .returning(SessionInteractionDBE)
            )
            result = await session.execute(stmt)
            dbe = result.scalar_one_or_none()
            if dbe is None:
                return None
            return map_interaction_dbe_to_dto(dbe)

        if transaction is not None:
            return await execute(transaction)
        async with self.engine.session() as session:
            return await execute(session)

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
    ) -> List[SessionInteraction]:
        """Cancel still-pending interactions for a session. With `except_turn_id`, spare the
        current turn's own gates (used at turn start to cancel prior turns' unanswered gates;
        without it, cancel all of them, e.g. on kill). `except_tokens` spares prior-turn gates
        the current turn's live resume carries; with `except_turn_id` they are also stamped
        `meta.carried_into_turn_id`, so a later sweep for that turn
        (`except_carried_into_turn_id`) spares them too. With `only_turn_id`, touch nothing but
        that one turn's gates; `kinds` limits the sweep to those kinds. Returns the rows
        cancelled."""

        async def execute(session: Any) -> List[SessionInteraction]:
            if except_turn_id is not None and except_tokens:
                await session.execute(
                    sa_update(SessionInteractionDBE)
                    .where(
                        SessionInteractionDBE.project_id == project_id,
                        SessionInteractionDBE.session_id == session_id,
                        SessionInteractionDBE.status == "pending",
                        SessionInteractionDBE.turn_id != except_turn_id,
                        SessionInteractionDBE.token.in_(except_tokens),
                    )
                    .values(
                        meta=cast(
                            func.coalesce(
                                cast(SessionInteractionDBE.meta, JSONB),
                                cast({}, JSONB),
                            ).op("||")(
                                cast({CARRIED_INTO_TURN_ID: except_turn_id}, JSONB)
                            ),
                            JSON,
                        ),
                        updated_at=datetime.now(timezone.utc),
                    )
                )
            stmt = (
                sa_update(SessionInteractionDBE)
                .where(
                    SessionInteractionDBE.project_id == project_id,
                    SessionInteractionDBE.session_id == session_id,
                    SessionInteractionDBE.status == "pending",
                )
                .values(
                    status="cancelled",
                    updated_at=datetime.now(timezone.utc),
                )
                .returning(SessionInteractionDBE)
            )
            if only_turn_id is not None:
                stmt = stmt.where(SessionInteractionDBE.turn_id == only_turn_id)
            if except_turn_id is not None:
                stmt = stmt.where(SessionInteractionDBE.turn_id != except_turn_id)
            if except_tokens:
                stmt = stmt.where(SessionInteractionDBE.token.notin_(except_tokens))
            if kinds:
                stmt = stmt.where(
                    SessionInteractionDBE.kind.in_([kind.value for kind in kinds])
                )
            if except_carried_into_turn_id is not None:
                stmt = stmt.where(
                    func.coalesce(
                        cast(SessionInteractionDBE.meta, JSONB).op("->>")(
                            CARRIED_INTO_TURN_ID
                        ),
                        "",
                    )
                    != except_carried_into_turn_id
                )
            result = await session.execute(stmt)
            return [map_interaction_dbe_to_dto(dbe) for dbe in result.scalars().all()]

        if transaction is not None:
            return await execute(transaction)
        async with self.engine.session() as session:
            cancelled = await execute(session)
            await session.commit()
            return cancelled

    async def query_interactions(
        self,
        *,
        project_id: UUID,
        #
        query: Optional[SessionInteractionQuery] = None,
        windowing: Optional[Windowing] = None,
    ) -> List[SessionInteraction]:
        async with self.engine.session() as session:
            stmt = select(SessionInteractionDBE).where(
                SessionInteractionDBE.project_id == project_id,
            )

            if query:
                if query.session_id is not None:
                    stmt = stmt.where(
                        SessionInteractionDBE.session_id == query.session_id,
                    )
                if query.turn_id is not None:
                    stmt = stmt.where(
                        SessionInteractionDBE.turn_id == query.turn_id,
                    )
                if query.kind is not None:
                    stmt = stmt.where(
                        SessionInteractionDBE.kind == query.kind.value,
                    )
                if query.status is not None:
                    stmt = stmt.where(
                        SessionInteractionDBE.status == query.status.value,
                    )
                if query.flags is not None:
                    flags_filter = query.flags.model_dump(
                        exclude_none=True, exclude_unset=True
                    )
                    if flags_filter:
                        stmt = stmt.where(
                            SessionInteractionDBE.flags.contains(flags_filter),
                        )
                if query.actionable_only:
                    stmt = stmt.where(
                        SessionInteractionDBE.status == "pending",
                        SessionInteractionDBE.created_at
                        > func.now() - PENDING_INTERACTION_TTL,
                    )

            if windowing:
                stmt = apply_windowing(
                    stmt=stmt,
                    DBE=SessionInteractionDBE,
                    attribute="id",
                    order="descending",
                    windowing=windowing,
                )

            result = await session.execute(stmt)
            return [map_interaction_dbe_to_dto(dbe) for dbe in result.scalars().all()]

    async def delete_by_session_id(
        self,
        *,
        project_id: UUID,
        session_id: str,
    ) -> int:
        """Hard delete — no soft-delete for interactions today (session-scoped
        fan-out, WP5)."""
        async with self.engine.session() as session:
            stmt = sa_delete(SessionInteractionDBE).where(
                SessionInteractionDBE.project_id == project_id,
                SessionInteractionDBE.session_id == session_id,
            )
            result = await session.execute(stmt)
            await session.commit()
            return result.rowcount or 0
