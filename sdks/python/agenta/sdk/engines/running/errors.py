from typing import Optional, Any, List

ERRORS_BASE_URL = "https://agenta.ai/docs/misc/errors"


class ErrorStatus(Exception):
    code: int
    type: str
    message: str
    stacktrace: Optional[str] = None

    def __init__(
        self,
        code: int,
        type: str,
        message: str,
        stacktrace: Optional[str] = None,
    ):
        super().__init__()
        self.code = code
        self.type = type
        self.message = message
        self.stacktrace = stacktrace

    def __str__(self):
        return f"{self.message}\n\nError {self.code} | {self.type}"

    def __repr__(self):
        return f"ErrorStatus(code={self.code}, type='{self.type}', message='{self.message}')"


class InvalidInterfaceURIV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:interface:invalid-uri"

    def __init__(self, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid uri:\nExpected (see registry)\nGot '{got}'.",
        )


class InvalidConfigurationParametersV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-parameters"

    def __init__(self, expected: Any, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid parameters:\nExpected '{expected}'\nGot ('{type(got).__name__}') '{got}'.",
        )


class MissingConfigurationParameterV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:missing-parameter"

    def __init__(self, path: str):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Missing parameter:\nAt '{path}'",
        )


class InvalidConfigurationParameterV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-parameter"

    def __init__(self, path: str, expected: Any, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid parameter:\nAt '{path}'\nExpected '{expected}'\nGot ('{type(got).__name__}') '{got}'.",
        )


class InvalidInputsV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-inputs"

    def __init__(self, expected: Any, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid inputs:\nExpected '{expected}'\nGot ('{type(got).__name__}') '{got}'.",
        )


class MissingInputV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:missing-input"

    def __init__(self, path: str):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Missing input:\nAt '{path}'",
        )


class InvalidInputV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-input"

    def __init__(self, path: str, expected: Any, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid input:\nAt '{path}'\nExpected '{expected}'\nGot ('{type(got).__name__}') '{got}'.",
        )


class InvalidOutputsV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-outputs"

    def __init__(self, expected: Any, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid outputs:\nExpected '{expected}'\nGot ('{type(got).__name__}') '{got}'.",
        )


class MissingOutputV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:missing-output"

    def __init__(self, path: str):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Missing output:\nAt '{path}'",
        )


class InvalidSecretsV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:invalid-secrets"

    def __init__(self, expected: Any, got: Any, model: Optional[str] = None):
        if got is None and model:
            message = (
                f"No API key found for model '{model}'. "
                f"Please add your provider's API key in Settings > Providers & Models."
            )
        else:
            message = (
                f"Invalid secrets:\n"
                f"Expected '{expected}'\n"
                f"Got ('{type(got).__name__}') '{got}'."
            )
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
        )


# The connection the starter-credits bridge seeded. The same literal is
# `STARTER_CREDITS_SLUG` in `agenta.sdk.agents.platform.connections`.
RETIRED_STARTER_CREDITS_SLUG = "starter-credits"


class UnknownConnectionV0Error(ErrorStatus):
    """A configuration names a connection slug the vault has no record for.

    Failing loud beats falling back to the provider family: the user asked for one specific
    credential, and silently running on another connection's key is a billing surprise. It is a
    configuration mistake, not a server fault, so it carries a 4xx and no stacktrace.
    """

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:unknown-connection"

    def __init__(self, slug: str, known: Optional[List[str]] = None):
        self.slug = slug
        self.known = known or []
        # Slugs only — a connection's key never reaches the message.
        known_hint = (
            f" Known connections: {', '.join(self.known)}." if self.known else ""
        )
        message = f"No provider connection named '{slug}'.{known_hint}"
        if slug == RETIRED_STARTER_CREDITS_SLUG:
            # The transfer job deleted the seeded "Agenta" connection and moved its credits
            # into the wallet. Agents resolve to the built-in model through the gateway; this
            # path calls the provider directly, so it needs a connection of the user's own.
            message = (
                "The Agenta starter-credits connection was retired, and its credits moved "
                "to your wallet. Choose a model from one of your own provider "
                f"connections in this configuration.{known_hint}"
            )
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
        )


class ConnectionModelMismatchV0Error(ErrorStatus):
    """A connection slug selects a credential from one provider family for another's model.

    Running it would hand the provider someone else's key and come back as an opaque downstream
    401, so it fails here instead, naming both families.
    """

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:connection-model-mismatch"

    def __init__(
        self, slug: str, connection_family: str, model: str, model_family: str
    ):
        super().__init__(
            code=self.code,
            type=self.type,
            message=(
                f"Connection '{slug}' provides '{connection_family}' credentials, "
                f"which cannot run model '{model}' ('{model_family}')."
            ),
        )


class MissingSecretV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:schemas:missing-secret"

    def __init__(self, path: str):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Missing secrets:\nAt '{path}'",
        )


class JSONDiffV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:json-diff-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class LevenshteinDistanceV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:levenshtein-distance-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class SyntacticSimilarityV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:syntactic-similarity-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class SemanticSimilarityV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:semantic-similarity-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class WebhookServerV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:custom-hook-server-error"

    def __init__(self, code: int, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=code or self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class WebhookClientV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:custom-hook-client-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class CustomHookHandlerNotDefinedV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:custom-hook-handler-not-defined"

    def __init__(self) -> None:
        super().__init__(
            code=self.code,
            type=self.type,
            message=(
                "Custom hook has no handler. Define a local handler on the workflow, "
                "or set remote=True to forward to its configured url."
            ),
        )


class CustomCodeServerV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:custom-code-server-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class RegexPatternV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:regex-pattern-error"

    def __init__(self, pattern: str):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Invalid regex pattern: '{pattern}'.",
        )


class PromptFormattingV0Error(ErrorStatus):
    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:prompt-formatting-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class PromptCompletionV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:prompt-completion-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class HookV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:hook-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class MatchV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:match-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class CodeV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:code-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class MockV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:mock-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class SnippetV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:snippet-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class FeedbackV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:feedback-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class PromptV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:prompt-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class AgentV0Error(ErrorStatus):
    code: int = 501
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:agent-not-implemented"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class LLMUnavailableV0Error(ErrorStatus):
    code: int = 503
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:llm-unavailable"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class LLMV0Error(ErrorStatus):
    code: int = 500
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:llm-error"

    def __init__(self, message: str, stacktrace: Optional[str] = None):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
            stacktrace=stacktrace,
        )


class ArchivedReferenceV0Error(ErrorStatus):
    code: int = 410
    type: str = f"{ERRORS_BASE_URL}#v0:references:archived"

    def __init__(self, refs: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=f"Archived reference:\nWorkflow, application, or evaluator is archived.\nRefs '{refs}'.",
        )


class UnresolvedReferenceV0Error(ErrorStatus):
    """A run names a saved workflow that the caller cannot load; maps to HTTP 404."""

    code: int = 404
    type: str = f"{ERRORS_BASE_URL}#v0:references:unresolved"

    def __init__(
        self,
        message: str = (
            "The saved workflow of this run was not found, or you do not have access "
            "to it. Nothing was run."
        ),
    ):
        super().__init__(code=self.code, type=self.type, message=message)


class NotAnAgentV0Error(ErrorStatus):
    """The agent service got a saved revision of another kind; maps to HTTP 400."""

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:references:not-an-agent"

    def __init__(
        self,
        message: str = (
            "This saved workflow is not an agent, so it cannot run as one. Nothing was "
            "run."
        ),
    ):
        super().__init__(code=self.code, type=self.type, message=message)


class ForceNotSupportedV0Error(ErrorStatus):
    """`flags.force=true` before take-over semantics exist (specs.md); maps to HTTP 406."""

    code: int = 406
    type: str = f"{ERRORS_BASE_URL}#v0:workflows:force-not-supported"

    def __init__(self, message: str = "flags.force is not supported yet"):
        super().__init__(code=self.code, type=self.type, message=message)


class InvalidSessionIdV0Error(ErrorStatus):
    """An agent `session_id` the platform's session store refuses; maps to HTTP 400."""

    code: int = 400
    type: str = f"{ERRORS_BASE_URL}#v0:sessions:invalid-session-id"

    def __init__(self, got: Any):
        super().__init__(
            code=self.code,
            type=self.type,
            message=(
                "Invalid session_id:\nExpected 1 to 128 characters from "
                f"A-Z, a-z, 0-9, '_' and '-'.\nGot '{got}'."
            ),
        )


class AgentConfigurationPermissionV0Error(ErrorStatus):
    """Caller lacks permission to run an agent with its own configuration; maps to HTTP 403."""

    code: int = 403
    type: str = f"{ERRORS_BASE_URL}#v0:permissions:agent-configuration-forbidden"

    def __init__(
        self,
        message: str = (
            "You need permission to edit workflows to run an agent with a changed "
            "configuration. Run a saved revision instead."
        ),
    ):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
        )


class PermissionCheckUnavailableV0Error(ErrorStatus):
    """The permission check got no answer from the API; maps to HTTP 503."""

    code: int = 503
    type: str = f"{ERRORS_BASE_URL}#v0:permissions:check-unavailable"

    def __init__(
        self,
        message: str = (
            "Agenta could not check your permission to run this agent. Nothing was run. "
            "Try again."
        ),
    ):
        super().__init__(code=self.code, type=self.type, message=message)


class CodeExecutionPermissionV0Error(ErrorStatus):
    """Caller lacks permission to execute inline or unpinned evaluator code; maps to HTTP 403."""

    code: int = 403
    type: str = f"{ERRORS_BASE_URL}#v0:permissions:code-execution-forbidden"

    def __init__(
        self,
        message: str = (
            "You need permission to edit evaluators to run custom evaluator code."
        ),
    ):
        super().__init__(
            code=self.code,
            type=self.type,
            message=message,
        )
