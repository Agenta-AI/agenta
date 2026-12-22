"""A region from a connection becomes part of the host of the model endpoint."""

import pytest

from agenta.sdk.agents.connections.endpoints import effective_endpoint
from agenta.sdk.agents.connections.models import Endpoint


@pytest.mark.parametrize(
    ("deployment", "region", "host"),
    [
        ("bedrock", "eu-central-1", "bedrock-runtime.eu-central-1.amazonaws.com"),
        ("vertex_ai", "europe-west4", "europe-west4-aiplatform.googleapis.com"),
    ],
)
def test_a_region_names_the_provider_host(deployment, region, host):
    resolved = effective_endpoint(
        provider="anthropic",
        deployment=deployment,
        endpoint=Endpoint(region=region),
        environment={},
    )
    assert resolved.base_url == f"https://{host}"


@pytest.mark.parametrize("deployment", ["bedrock", "vertex_ai"])
@pytest.mark.parametrize(
    "region", ["other.example.net/x", "other.example.net#", "us@other.example.net"]
)
def test_a_region_that_is_not_a_region_is_refused(deployment, region):
    with pytest.raises(ValueError):
        effective_endpoint(
            provider="anthropic",
            deployment=deployment,
            endpoint=Endpoint(region=region),
            environment={},
        )


@pytest.mark.parametrize(
    ("deployment", "variable"),
    [("bedrock", "AWS_REGION"), ("vertex_ai", "GOOGLE_CLOUD_LOCATION")],
)
def test_a_region_from_the_environment_is_checked_too(deployment, variable):
    with pytest.raises(ValueError):
        effective_endpoint(
            provider="anthropic",
            deployment=deployment,
            endpoint=None,
            environment={variable: "other.example.net/x"},
        )
