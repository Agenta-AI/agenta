"""Which failed starts may be sent again."""

import httpx
import pytest
from sqlalchemy.exc import IntegrityError, OperationalError

from agenta.sdk.utils.net import EgressRefused
from oss.src.core.gateways.egress import EgressRefusedError
from oss.src.core.workflows.types import (
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
    WorkflowDetachedStartRejected,
    WorkflowDetachedStartUnavailable,
    WorkflowSandboxRefused,
    before_start_is_sent,
    start_can_be_retried,
    start_may_have_run,
)


def _never_sent(cause=None):
    error = WorkflowDetachedStartNeverSent("not sent")
    error.__cause__ = cause
    return error


@pytest.mark.parametrize(
    "error, can_be_retried, may_have_run",
    [
        (_never_sent(httpx.ConnectError("refused")), True, False),
        (
            _never_sent(EgressRefusedError(url="u", detail="dns", unresolvable=True)),
            True,
            False,
        ),
        (_never_sent(EgressRefusedError(url="u", detail="blocked")), False, False),
        (_never_sent(EgressRefused("private_address")), False, False),
        (_never_sent(EgressRefused("lookup_timeout")), True, False),
        (WorkflowSandboxRefused(), False, False),
        (WorkflowDetachedStartUnavailable("HTTP 503"), False, False),
        (WorkflowDetachedStartRejected("HTTP 422"), False, False),
        (WorkflowDetachedStartFailed("answer lost"), False, True),
        (httpx.ReadTimeout("timed out"), False, True),
        (ValueError("no service"), False, False),
    ],
)
def test_only_a_start_that_never_left_can_be_retried(
    error, can_be_retried, may_have_run
):
    assert start_can_be_retried(error) is can_be_retried
    assert start_may_have_run(error) is may_have_run


def test_a_lost_database_before_the_start_proves_that_nothing_left():
    with pytest.raises(WorkflowDetachedStartNeverSent) as raised:
        with before_start_is_sent():
            raise OperationalError("SELECT 1", {}, OSError("refused"))

    assert start_can_be_retried(raised.value)


def test_another_database_error_before_the_start_stays_as_it_is():
    with pytest.raises(IntegrityError):
        with before_start_is_sent():
            raise IntegrityError("INSERT", {}, Exception("duplicate"))
