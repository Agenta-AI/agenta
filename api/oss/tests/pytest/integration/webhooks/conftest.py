"""The webhook cases read and write the core database, and use the durable Redis."""

import pytest

from oss.tests.pytest.integration.secrets.conftest import (  # noqa: F401
    _fresh_engine_per_test,
    secrets_scope,
)
from oss.tests.pytest.utils.deployment import (  # noqa: F401
    the_deployment_under_test,
)


@pytest.fixture
def deployment_databases():
    return ("core",)


@pytest.fixture
def deployment_applies(request):
    return request.node.get_closest_marker("integration") is not None
