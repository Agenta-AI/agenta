from sqlalchemy import (
    Column,
    ForeignKeyConstraint,
    PrimaryKeyConstraint,
    String,
    UniqueConstraint,
)

from oss.src.dbs.postgres.shared.base import Base
from oss.src.dbs.postgres.shared.dbas import (
    IdentifierDBA,
    LifecycleDBA,
    ProjectScopeDBA,
)


class ServiceAccountDBE(Base, ProjectScopeDBA, IdentifierDBA, LifecycleDBA):
    """A service account. `api_keys.service_account_id` points here with the composite
    key `(project_id, service_account_id)`; a NULL there is a personal key."""

    __tablename__ = "service_accounts"

    __table_args__ = (
        PrimaryKeyConstraint("project_id", "id"),
        UniqueConstraint("id", name="uq_service_accounts_id"),
        ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="CASCADE"),
    )

    name = Column(String, nullable=False)
    description = Column(String, nullable=True)
    role = Column(String, nullable=False)
