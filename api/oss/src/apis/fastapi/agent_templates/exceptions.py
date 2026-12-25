from fastapi import status
from fastapi.responses import JSONResponse

from oss.src.core.agent_templates.exceptions import (
    AgentTemplateError,
    TemplateCreateConflict,
    TemplateExportChanged,
    TemplateExportDriveError,
    TemplateExportInvalid,
    TemplatePackageInvalid,
    TemplateProvenanceInvalid,
    TemplateSkillCreationFailed,
    TemplateSourceDigestMismatch,
    TemplateSourceInvalid,
    TemplateSourceNotFound,
    TemplateSourceUnavailable,
    TemplateWorkflowCreationFailed,
)
from oss.src.core.mounts.types import MountPathInvalid, MountStorageUnavailable
from oss.src.core.sessions.inputs.types import (
    SessionInputIdempotencyConflict,
    SessionInputKeyReserved,
)
from oss.src.core.sessions.starts.types import SessionStartNotDurable
from oss.src.core.workflows.types import (
    InvalidAgentConfigurationError,
    InvalidAgentConnectionError,
    InvalidAgentHarnessError,
    InvalidAgentInstructionsError,
    AgentaToolNotAllowedError,
    WorkflowSandboxRefused,
)


def _response(
    *,
    status_code: int,
    code: str,
    message: str,
    retryable: bool = False,
    details: dict | None = None,
    next_step: str | None = None,
) -> JSONResponse:
    content = {
        "code": code,
        "message": message,
        "retryable": retryable,
        "details": details or {},
    }
    if next_step:
        content["next_step"] = next_step
    elif retryable:
        content["next_step"] = (
            "Retry with the same Idempotency-Key; do not submit a new request."
        )
    return JSONResponse(
        status_code=status_code,
        content=content,
    )


_LOAD_UNAVAILABLE_NEXT_STEP = (
    "Check the public repository URL, the full commit SHA and the "
    "package directory, then send a corrected request."
)
SCAN_UNAVAILABLE_NEXT_STEP = (
    "Check that the URL names a public GitHub repository, then scan again."
)


def template_load_error_response(
    exc: Exception,
    *,
    unavailable_next_step: str = _LOAD_UNAVAILABLE_NEXT_STEP,
) -> JSONResponse | None:
    if isinstance(
        exc,
        (
            InvalidAgentConfigurationError,
            InvalidAgentConnectionError,
            InvalidAgentHarnessError,
            InvalidAgentInstructionsError,
            AgentaToolNotAllowedError,
        ),
    ):
        # The agent the template builds cannot run. Same envelope as the workflow routes.
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=exc.to_detail(),
        )
    if isinstance(exc, TemplateSourceNotFound):
        return _response(
            status_code=status.HTTP_404_NOT_FOUND,
            code="template_source_not_found",
            message=exc.message,
            details=exc.details,
        )
    if isinstance(exc, TemplateSourceUnavailable):
        if exc.retryable:
            return _response(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                code="template_source_fetch_failed",
                message=exc.message,
                retryable=True,
                details={"reason": exc.code, **exc.details},
                next_step="Wait a few minutes, then send the same request again.",
            )
        return _response(
            status_code=status.HTTP_404_NOT_FOUND,
            code="template_source_unavailable",
            message=exc.message,
            details={"reason": exc.code, **exc.details},
            next_step=unavailable_next_step,
        )
    if isinstance(exc, TemplateCreateConflict):
        return _response(
            status_code=status.HTTP_409_CONFLICT,
            code="template_load_conflict",
            message=exc.message,
        )
    # The same exception the sessions router already maps, so it answers with the same code
    # rather than a second name for one condition.
    if isinstance(exc, SessionInputIdempotencyConflict):
        return _response(
            status_code=status.HTTP_409_CONFLICT,
            code="idempotency_key_reused",
            message=(
                "This Idempotency-Key was already used for a different first message. "
                "Resend the original request body, or start over with a new key."
            ),
        )
    if isinstance(exc, SessionInputKeyReserved):
        return _response(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="idempotency_key_reserved",
            message=str(exc),
            details={"field": "Idempotency-Key"},
            next_step="Send a key that does not start with 'ag:'.",
        )
    if isinstance(exc, WorkflowSandboxRefused):
        return _response(
            status_code=status.HTTP_403_FORBIDDEN,
            code="workflow_sandbox_refused",
            message=exc.message,
        )
    if isinstance(exc, SessionStartNotDurable):
        return _response(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="template_handoff_not_durable",
            message="The initial session start was not durably recorded.",
            retryable=True,
        )
    if isinstance(
        exc,
        (TemplateSkillCreationFailed, TemplateWorkflowCreationFailed),
    ):
        return _response(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="template_load_incomplete",
            message=exc.message,
            retryable=True,
            details=exc.details,
        )
    if isinstance(exc, MountStorageUnavailable):
        return _response(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="template_load_incomplete",
            message="The template workspace could not be stored.",
            retryable=True,
        )
    if isinstance(exc, MountPathInvalid):
        return _response(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="template_package_invalid",
            message="The template contains an invalid workspace path.",
        )
    if isinstance(
        exc,
        (
            TemplatePackageInvalid,
            TemplateSourceInvalid,
            TemplateSourceDigestMismatch,
            TemplateProvenanceInvalid,
        ),
    ):
        return _response(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="template_package_invalid",
            message=exc.message,
            details={"reason": exc.code, **exc.details},
        )
    if isinstance(exc, AgentTemplateError):
        return _response(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            code=exc.code,
            message=exc.message,
            retryable=exc.retryable,
            details=exc.details,
        )
    return None


def template_export_error_response(exc: Exception) -> JSONResponse | None:
    """The answer of the export routes for a refused export. A missing agent is answered
    by the route as a plain 404, so it never says whether the agent exists."""
    if isinstance(exc, TemplateExportInvalid):
        return _response(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code=TemplateExportInvalid.code,
            message=exc.message,
            details=exc.details,
            next_step="Change the selection or metadata as the message says, then export again.",
        )
    if isinstance(exc, TemplateExportChanged):
        return _response(
            status_code=status.HTTP_409_CONFLICT,
            code=TemplateExportChanged.code,
            message=exc.message,
            next_step="Read the preview again, check it, then export with its digests.",
        )
    if isinstance(exc, TemplateExportDriveError):
        return _response(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            code="template_export_storage_unavailable",
            message=exc.message,
            retryable=True,
            next_step="Wait a moment, then export again.",
        )
    return None
