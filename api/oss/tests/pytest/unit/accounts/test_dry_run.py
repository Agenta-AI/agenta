import pytest
from pydantic import ValidationError

from oss.src.core.accounts.dtos import (
    AdminAccountCreateOptions,
    AdminAccountsDelete,
    AdminSimpleAccountsDelete,
)


@pytest.mark.parametrize(
    "model, payload, default",
    [
        (AdminAccountCreateOptions, {}, False),
        (AdminAccountsDelete, {"target": {}}, True),
        (AdminSimpleAccountsDelete, {"accounts": {}}, False),
    ],
)
def test_dry_run_defaults_only_when_omitted(model, payload, default):
    assert model.model_validate(payload).dry_run is default

    with pytest.raises(ValidationError, match="dry_run"):
        model.model_validate({**payload, "dry_run": None})
