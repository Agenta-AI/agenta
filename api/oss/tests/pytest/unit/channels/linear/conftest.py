import pytest

from .fake_linear import FakeLinear, adapter_for


@pytest.fixture
def linear():
    return FakeLinear()


@pytest.fixture
def adapter(linear):
    return adapter_for(linear)
