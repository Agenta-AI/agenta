import warnings
from typing import Optional, Any, Dict, Callable
from enum import Enum

from pydantic import BaseModel


from opentelemetry.trace import (
    set_tracer_provider,
    get_tracer_provider,
    Status,
    StatusCode,
)
from opentelemetry.sdk import trace
from opentelemetry.sdk.trace import Span, SpanLimits, Tracer, TracerProvider
from opentelemetry.sdk.resources import Resource


from agenta.sdk.utils.singleton import Singleton
from agenta.sdk.utils.exceptions import suppress
from agenta.sdk.utils.helpers import strip_trailing_api_segment
from agenta.sdk.utils.logging import get_module_logger
from agenta.sdk.engines.tracing.processors import (
    TraceProcessor,
    EndedSpanRecorder,
    _get_last_ended,
)
from agenta.sdk.engines.tracing.exporters import OTLPExporter
from agenta.sdk.engines.tracing.spans import CustomSpan
from agenta.sdk.engines.tracing.conventions import Reference, is_valid_attribute_key
from agenta.sdk.engines.tracing.propagation import extract, inject
from agenta.sdk.engines.tracing.server import current_product_span
from agenta.sdk.utils.cache import TTLLRUCache

import agenta as ag

log = get_module_logger(__name__)


_original_init = trace.TracerProvider.__init__


def patched_init(self, *args, **kwargs):
    _original_init(self, *args, **kwargs)
    self.add_span_processor(EndedSpanRecorder())


trace.TracerProvider.__init__ = patched_init


class Link(BaseModel):
    trace_id: str
    span_id: str


class Tracing(metaclass=Singleton):
    Status = Status
    StatusCode = StatusCode

    def __init__(
        self,
        url: str,
        redact: Optional[Callable[..., Any]] = None,
        redact_on_error: Optional[bool] = True,
    ) -> None:
        # ENDPOINT (OTLP)
        self.otlp_url = url
        # HEADERS (OTLP)
        self.headers: Dict[str, str] = dict()
        # REFERENCES
        self.references: Dict[str, str] = dict()
        # CREDENTIALS
        self.credentials: TTLLRUCache = TTLLRUCache(ttl=(60 * 60))  # 1 hour x 512 keys

        # TRACER PROVIDER
        self.tracer_provider: Optional[TracerProvider] = None
        # TRACER
        self.tracer: Optional[Tracer] = None

        # REDACT
        self.redact = redact
        self.redact_on_error = redact_on_error

    # PUBLIC

    def configure(
        self,
        api_key: Optional[str] = None,
    ):
        # HEADERS (OTLP)
        if api_key:
            self.headers["Authorization"] = f"ApiKey {api_key}"

        # TRACER PROVIDER
        # 256 doubles the OTel default (128). Attributes are set oldest-first and
        # BoundedAttributes silently evicts the OLDEST on overflow, so a root span
        # flooded by a large flattened config evicts its ag.refs.* references.
        self.tracer_provider = TracerProvider(
            resource=Resource(attributes={"service.name": "agenta-sdk"}),
            span_limits=SpanLimits(max_attributes=256),
        )

        # TRACE PROCESSORS -- OTLP
        try:
            log.info("Agenta -    OTLP URL: %s", self.otlp_url)

            _otlp = TraceProcessor(
                OTLPExporter(
                    endpoint=self.otlp_url,
                    headers=self.headers,
                    credentials=self.credentials,
                ),
                references=self.references,
            )

            self.tracer_provider.add_span_processor(_otlp)
        except Exception:  # pylint: disable=bare-except
            log.warning("Agenta - OTLP unreachable, skipping exports.")

        # GLOBAL TRACER PROVIDER -- INSTRUMENTATION LIBRARIES
        set_tracer_provider(self.tracer_provider)
        # TRACER
        self.tracer: Tracer = self.tracer_provider.get_tracer("agenta.tracer")

    def get_current_span(self):
        _span = None

        with suppress():
            _span = current_product_span()

            if _span.is_recording():
                return CustomSpan(_span)

        return _span

    def _warn_if_not_initialized(self, method_name: str) -> None:
        if self.tracer is None:
            warnings.warn(
                f"ag.tracing.{method_name}() called before ag.init(). "
                "No span is active; data will not be recorded. Call ag.init() first.",
                RuntimeWarning,
                stacklevel=3,
            )

    def store_internals(
        self,
        attributes: Dict[str, Any],
        span: Optional[Span] = None,
    ):
        self._warn_if_not_initialized("store_internals")
        with suppress():
            if span is None:
                span = self.get_current_span()

            span.set_attributes(
                attributes={"internals": attributes},
                namespace="data",
            )

    def store_refs(
        self,
        refs: Dict[str, str],
        span: Optional[Span] = None,
    ):
        self._warn_if_not_initialized("store_refs")
        with suppress():
            if span is None:
                span = self.get_current_span()

            for key in refs.keys():
                if key in [_.value for _ in Reference.__members__.values()]:
                    # ADD REFERENCE TO THIS SPAN
                    span.set_attribute(
                        key.value if isinstance(key, Enum) else key,
                        refs[key],
                        namespace="refs",
                    )

                    # AND TO ALL SPANS CREATED AFTER THIS ONE
                    self.references[key] = refs[key]
                    # TODO: THIS SHOULD BE REPLACED BY A TRACE CONTEXT !!!

    def store_meta(
        self,
        meta: Dict[str, Any],
        span: Optional[Span] = None,
    ):
        self._warn_if_not_initialized("store_meta")
        with suppress():
            if span is None:
                span = self.get_current_span()

            for key in meta.keys():
                if is_valid_attribute_key(key):
                    span.set_attribute(
                        key,
                        meta[key],
                        namespace="meta",
                    )

    def store_metrics(
        self,
        metrics: Dict[str, Any],
        span: Optional[Span] = None,
    ):
        self._warn_if_not_initialized("store_metrics")
        with suppress():
            if span is None:
                span = self.get_current_span()

            for key in metrics.keys():
                if is_valid_attribute_key(key):
                    span.set_attribute(
                        key,
                        metrics[key],
                        namespace="metrics",
                    )

    def store_session(
        self,
        session_id: Optional[str] = None,
        span: Optional[Span] = None,
    ):
        """Set session attributes on the current span.

        Args:
            session_id: Unique identifier for the session
            span: Optional span to set attributes on (defaults to current span)
        """
        self._warn_if_not_initialized("store_session")
        with suppress():
            if span is None:
                span = self.get_current_span()

            if session_id:
                # CustomSpan takes a namespace; a raw OTel span (e.g. a
                # NonRecordingSpan in the agent flow) does not — flatten for it.
                try:
                    span.set_attribute("id", session_id, namespace="session")
                except TypeError:
                    span.set_attribute("session.id", session_id)

    def store_user(
        self,
        user_id: Optional[str] = None,
        span: Optional[Span] = None,
    ):
        """Set user attributes on the current span.

        Args:
            user_id: Unique identifier for the user
            span: Optional span to set attributes on (defaults to current span)
        """
        self._warn_if_not_initialized("store_user")
        with suppress():
            if span is None:
                span = self.get_current_span()

            if user_id:
                span.set_attribute("id", user_id, namespace="user")

    def store_agent(
        self,
        agent_id: Optional[str] = None,
        span: Optional[Span] = None,
    ):
        """Set agent attributes on the current span.

        Args:
            agent_id: Unique identifier for the running artifact (workflow /
                application / evaluator id)
            span: Optional span to set attributes on (defaults to current span)
        """
        self._warn_if_not_initialized("store_agent")
        with suppress():
            if span is None:
                span = self.get_current_span()

            if agent_id:
                span.set_attribute("id", agent_id, namespace="agent")

    def extract(
        self,
        *args,
        **kwargs,
    ):
        return extract(*args, **kwargs)

    def inject(
        self,
        *args,
        **kwargs,
    ):
        return inject(*args, **kwargs)

    def get_current_span_context(self):
        """Get the current active span context if available.

        Returns:
            SpanContext or None if no active span
        """
        span = current_product_span()
        ctx = span.get_span_context()
        return ctx if ctx and ctx.is_valid else None

    def get_last_span_context(self):
        """Get the last closed span context if available.

        This is useful for accessing span information after a span has closed,
        particularly with auto-instrumentation libraries.

        Returns:
            SpanContext or None if no spans have been closed
        """
        return _get_last_ended()

    def get_span_context(self):
        """Get the most relevant span context.

        First tries to get the current active span context.
        If no active span exists, falls back to the last closed span.

        Returns:
            SpanContext or None if no relevant span context is available
        """
        return self.get_current_span_context() or self.get_last_span_context()

    def build_invocation_link(self, span_ctx=None) -> Optional[Link]:
        """
        Builds a Link object containing the hex-formatted trace_id and span_id
        from the current (or fallback last ended) span context.
        Useful to link annotations to spans.

        Args:
            span_ctx: Optional SpanContext to convert to a Link

        Returns:
            Link object with trace_id and span_id or None if no valid context
        """
        if span_ctx is None:
            span_ctx = self.get_span_context()

        if span_ctx and span_ctx.is_valid:
            return Link(
                trace_id=f"{span_ctx.trace_id:032x}",
                span_id=f"{span_ctx.span_id:016x}",
            )

        return None

    def get_trace_url(
        self,
        trace_id: Optional[str] = None,
    ) -> str:
        """
        Build a URL to view a trace in the Agenta UI.

        Automatically extracts the trace ID from the current tracing context
        if not explicitly provided.

        Args:
            trace_id: Optional trace ID (hex string format). If not provided,
                      it will be automatically extracted from the current trace context.

        Returns:
            The full URL to view the trace in the observability dashboard

        Raises:
            RuntimeError: If the SDK is not initialized, no active trace context exists,
                          or scope info cannot be fetched
        """
        if trace_id is None:
            span_ctx = self.get_span_context()
            if span_ctx is None or not span_ctx.is_valid:
                raise RuntimeError(
                    "No active trace context found. "
                    "Make sure you call this within an instrumented function or span."
                )

            trace_id = f"{span_ctx.trace_id:032x}"

        if not ag or not ag.DEFAULT_AGENTA_SINGLETON_INSTANCE:
            raise RuntimeError(
                "Agenta SDK is not initialized. Please call ag.init() first."
            )

        api_url = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_url
        web_url = strip_trailing_api_segment(api_url) if api_url else None

        (organization_id, workspace_id, project_id) = (
            ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.resolve_scopes()
        )

        if not web_url or not workspace_id or not project_id:
            raise RuntimeError(
                "Could not determine workspace/project context. Please call ag.init() first."
            )

        return (
            f"{web_url}/m/w/{workspace_id}/p/{project_id}/observability?trace={trace_id}"
        )


def get_tracer(
    tracing: Tracing,
) -> Tracer:
    if tracing is None or tracing.tracer is None or tracing.tracer_provider is None:
        return get_tracer_provider().get_tracer("default.tracer")

    return tracing.tracer
