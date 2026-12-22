"""An LLM endpoint edit writes the key and the provider it was checked with."""

from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from oss.src.core.gateways.llms.dtos import LLMDeploymentKind, LLMEndpointEdit
from oss.src.dbs.postgres.gateways.llms import dao as dao_module
from oss.src.dbs.postgres.gateways.llms.dao import LLMEndpointsDAO
from oss.src.dbs.postgres.gateways.llms.dbes import LLMEndpointDBE
from oss.src.dbs.postgres.shared.engine import TransactionsEngine

pytestmark = pytest.mark.asyncio


def _row(project_id):
    return LLMEndpointDBE(
        id=uuid4(),
        project_id=project_id,
        slug="acme",
        name="acme",
        provider_key="openai",
        deployment_kind=LLMDeploymentKind.DIRECT.value,
        secret_id=uuid4(),
        data={"route": {}},
        flags={"is_active": True},
    )


@pytest.mark.parametrize(
    ("provider_key", "written"),
    [("openai", {"secret_id", "provider_key"}), (None, {"secret_id"})],
)
async def test_an_edit_writes_the_key_and_provider_even_when_unchanged(
    monkeypatch, provider_key, written
):
    project_id = uuid4()
    row = _row(project_id)
    result = MagicMock()
    result.scalars.return_value.first.return_value = row
    session = AsyncMock()
    session.execute.return_value = result
    session.add = MagicMock()
    engine = MagicMock(spec=TransactionsEngine)
    engine.session.return_value.__aenter__.return_value = session

    flagged = []
    monkeypatch.setattr(
        dao_module, "flag_modified", lambda _dbe, name: flagged.append(name)
    )
    monkeypatch.setattr(dao_module, "check_secret_is_owned_by_project", AsyncMock())

    await LLMEndpointsDAO(engine=engine).edit_endpoint(
        project_id=project_id,
        user_id=uuid4(),
        endpoint=LLMEndpointEdit(
            id=row.id, provider_key=provider_key, secret_id=row.secret_id
        ),
    )

    assert written <= set(flagged)
    assert ("provider_key" in flagged) == (provider_key is not None)
