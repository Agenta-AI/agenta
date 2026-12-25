import os
import re
import sys
import logging
from typing import Any, Optional
from urllib.parse import unquote, unquote_plus

import structlog
from structlog.typing import EventDict, WrappedLogger, Processor

from oss.src.utils.env import env, is_unconfigured_key


TRACE_LEVEL = 1
logging.TRACE = TRACE_LEVEL
logging.addLevelName(TRACE_LEVEL, "TRACE")


def trace(self, message, *args, **kwargs):
    if self.isEnabledFor(TRACE_LEVEL):
        self._log(TRACE_LEVEL, message, args, **kwargs)


logging.Logger.trace = trace


def bound_logger_trace(self, *args, **kwargs):
    return self._proxy_to_logger("trace", *args, **kwargs)


structlog.stdlib.BoundLogger.trace = bound_logger_trace

# ENV VARS
AGENTA_LOG_CONSOLE_ENABLED = env.agenta.logging.console_enabled
AGENTA_LOG_CONSOLE_LEVEL = env.agenta.logging.console_level
AGENTA_LOG_FORMAT = env.agenta.logging.format
GOOGLE_CLOUD_PROJECT = env.agenta.logging.google_cloud_project

# COLORS
LEVEL_COLORS = {
    "TRACE": "\033[97m",
    "DEBUG": "\033[38;5;39m",
    "INFO": "\033[38;5;70m",
    "INFO.": "\033[38;5;70m",
    "WARNING": "\033[38;5;214m",
    "WARN.": "\033[38;5;214m",
    "ERROR": "\033[38;5;203m",
    "CRITICAL": "\033[38;5;199m",
    "FATAL": "\033[1;37;41m",
}
RESET = "\033[0m"

SEVERITY_NUMBERS = {
    "TRACE": 1,
    "DEBUG": 5,
    "INFO": 9,
    "INFO.": 9,
    "WARNING": 13,
    "WARN.": 13,
    "ERROR": 17,
    "CRITICAL": 21,
    "FATAL": 21,
}

# PROCESSORS


def process_positional_args(_, __, event_dict: EventDict) -> EventDict:
    args = event_dict.pop("positional_args", ())
    if args and isinstance(event_dict.get("event"), str):
        try:
            event_dict["event"] = event_dict["event"] % args
        except Exception:
            event_dict["event"] = f"{event_dict['event']} {args}"
    return event_dict


def add_logger_info(
    logger: WrappedLogger, method_name: str, event_dict: EventDict
) -> EventDict:
    level = method_name.upper()
    if level == "CRITICAL":
        level = "FATAL"
    elif level == "WARNING":
        level = "WARN."
    elif level == "INFO":
        level = "INFO."

    event_dict["level"] = level
    event_dict["SeverityText"] = level
    event_dict["SeverityNumber"] = SEVERITY_NUMBERS.get(level, 9)
    event_dict["LoggerName"] = logger.name
    event_dict["MethodName"] = method_name
    event_dict["pid"] = os.getpid()
    return event_dict


def _safe_str(value) -> str:
    # a field whose __str__ raises must not break the log call
    try:
        return str(value)
    except Exception:
        return f"<unprintable {type(value).__name__}>"


# The same rule as `escape_controls` in `agenta.sdk.utils.logging`; the API keeps a copy
# because importing the SDK loads the whole agenta package.
def _escape_char(char: str) -> str:
    code = ord(char)
    if code <= 0xFF:
        return f"\\x{code:02x}"
    if code <= 0xFFFF:
        return f"\\u{code:04x}"
    return f"\\U{code:08x}"


def _escape_controls(text: str) -> str:
    """One line: every character that is not printable (controls, format characters,
    line and paragraph separators) is written as an escape. Spaces stay."""
    if text.isprintable():
        return text
    return "".join(char if char.isprintable() else _escape_char(char) for char in text)


def _escape_multiline(text: str) -> str:
    """Like `_escape_controls`, but keeps line breaks and indents every continuation
    line by four spaces."""
    return "\n    ".join(_escape_controls(part) for part in text.split("\n"))


class _EscapingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return _escape_multiline(super().format(record))


def colored_console_renderer() -> Processor:
    hidden = {
        "SeverityText",
        "SeverityNumber",
        "MethodName",
        "logger_factory",
        "LoggerName",
        "level",
    }

    def render(_, __, event_dict: EventDict) -> str:
        event_dict.pop("pid", None)
        ts = event_dict.pop("Timestamp", "")[:23] + "Z"
        level = event_dict.pop("level", "INFO")
        msg = _escape_multiline(_safe_str(event_dict.pop("event", "")))
        exception = event_dict.pop("exception", None)
        color = LEVEL_COLORS.get(level, "")
        padded = f"[{level:<5}]"
        logger_name = _escape_controls(_safe_str(event_dict.pop("logger", "")))
        logger = f"\033[38;5;245m[{logger_name}]\033[0m"
        extras = " ".join(
            f"\033[38;5;245m{_escape_controls(_safe_str(k))}="
            f"{_escape_controls(_safe_str(v))}\033[0m"
            for k, v in event_dict.items()
            if k not in hidden
        )
        line = f"{ts} {color}{padded}{RESET} {msg} {logger} {extras}"
        if exception is not None:
            line += "\n    " + _escape_multiline(_safe_str(exception))
        return line

    return render


SHARED_PROCESSORS: list[Processor] = [
    structlog.processors.TimeStamper(fmt="iso", utc=True, key="Timestamp"),
    process_positional_args,
    add_logger_info,
    structlog.processors.format_exc_info,
    structlog.processors.dict_tracebacks,
]


# Guard against double initialization
_LOGGING_CONFIGURED = False

# ensure no duplicate sinks via root
_root = logging.getLogger()
_root.handlers.clear()
_root.propagate = False

# CONFIGURE HANDLERS AND STRUCTLOG LOGGERS
loggers = []


# The JSON helpers live in the SDK. Importing it loads the whole agenta package
# (litellm included), so only the json format pays for that import.
def _console_renderer() -> Processor:
    if AGENTA_LOG_FORMAT == "json":
        from agenta.sdk.utils.logging import json_renderer

        return json_renderer(GOOGLE_CLOUD_PROJECT)
    return colored_console_renderer()


def _plain_formatter() -> logging.Formatter:
    # records that bypass structlog (uvicorn, gunicorn, stdlib SDK loggers)
    if AGENTA_LOG_FORMAT == "json":
        from agenta.sdk.utils.logging import JsonFormatter

        return JsonFormatter(GOOGLE_CLOUD_PROJECT)
    return _EscapingFormatter("%(message)s")


_KEY_MARKER = "[key]"


def without_private_port_keys(value: str) -> str:
    """`value` with every copy of a key of the private port replaced by `[key]`, also
    in percent-encoded and form-encoded text."""

    keys = (env.agenta.admin_key, env.agenta.maintenance_key)
    configured = [key for key in keys if not is_unconfigured_key(key)]
    # A literal key can itself contain a percent escape. Remove it before decoding.
    for key in configured:
        value = value.replace(key, _KEY_MARKER)
    if "%" not in value and "+" not in value:
        return value

    decoded = unquote(value)
    redacted = decoded
    if "+" in value:
        # Both decoders preserve the same offsets. Keep literal plus signs elsewhere.
        form = unquote_plus(value)
        for key in configured:
            if " " in key:
                for match in re.finditer(re.escape(key), form):
                    redacted = redacted.replace(
                        decoded[match.start() : match.end()], _KEY_MARKER
                    )
    for key in configured:
        redacted = redacted.replace(key, _KEY_MARKER)
    if redacted == decoded:
        return value
    return redacted.replace("\r", "%0D").replace("\n", "%0A")


class _PrivatePortKeyFilter(logging.Filter):
    """The server's own records hold the raw path and query string of a request. A caller that puts a key of the private port there by mistake does not
    put it into the log."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                without_private_port_keys(arg) if isinstance(arg, str) else arg
                for arg in record.args
            )
        return True


# On the loggers, not on a handler: the filter then holds whatever handler writes the
# record, also with console logging off.
_SERVER_LOGGERS = ("uvicorn.access", "uvicorn.error", "gunicorn.error")
for _name in _SERVER_LOGGERS:
    _server_logger = logging.getLogger(_name)
    if not any(isinstance(f, _PrivatePortKeyFilter) for f in _server_logger.filters):
        _server_logger.addFilter(_PrivatePortKeyFilter())


if AGENTA_LOG_CONSOLE_ENABLED and not _LOGGING_CONFIGURED:
    _LOGGING_CONFIGURED = True

    # Create a single handler for console output
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(getattr(logging, AGENTA_LOG_CONSOLE_LEVEL, TRACE_LEVEL))
    console_handler.setFormatter(logging.Formatter("%(message)s"))

    # Configure the structlog console logger
    console_logger = logging.getLogger("agenta_console")
    console_logger.handlers.clear()
    console_logger.addHandler(console_handler)
    console_logger.setLevel(TRACE_LEVEL)
    console_logger.propagate = False

    loggers.append(
        structlog.wrap_logger(
            console_logger,
            processors=SHARED_PROCESSORS + [_console_renderer()],
            wrapper_class=structlog.stdlib.BoundLogger,
            logger_factory=structlog.stdlib.LoggerFactory(),
            cache_logger_on_first_use=False,  # Don't cache to avoid stale state
        )
    )

    # Configure uvicorn/gunicorn loggers with separate handlers
    for name in _SERVER_LOGGERS:
        uh = logging.StreamHandler(sys.stdout)
        uh.setLevel(getattr(logging, AGENTA_LOG_CONSOLE_LEVEL, TRACE_LEVEL))
        uh.setFormatter(_plain_formatter())
        server_logger = logging.getLogger(name)
        server_logger.handlers.clear()
        server_logger.setLevel(logging.INFO)
        server_logger.addHandler(uh)
        server_logger.propagate = False

    if AGENTA_LOG_FORMAT == "json":
        from agenta.sdk.utils.logging import capture_warnings_as_json

        capture_warnings_as_json(GOOGLE_CLOUD_PROJECT)

    # structlog lines are already rendered; plain stdlib SDK records still need a format
    sdk_handler = logging.StreamHandler(sys.stdout)
    sdk_handler.setLevel(console_handler.level)
    sdk_handler.setFormatter(_plain_formatter())

    # Intercept agenta SDK loggers to prevent duplicate output
    for sdk_name in ("agenta", "agenta.sdk"):
        sdk_logger = logging.getLogger(sdk_name)
        sdk_logger.handlers.clear()
        sdk_logger.addHandler(sdk_handler)  # Use our handler
        sdk_logger.setLevel(logging.INFO)
        sdk_logger.propagate = False


class MultiLogger:
    def __init__(self, *loggers: structlog.stdlib.BoundLogger):
        self._loggers = loggers

    def _log(self, level: str, *args: Any, **kwargs: Any):
        for lgr in self._loggers:
            getattr(lgr, level)(*args, **kwargs)

    def debug(self, *a, **k):
        self._log("debug", *a, **k)

    def info(self, *a, **k):
        self._log("info", *a, **k)

    def warning(self, *a, **k):
        self._log("warning", *a, **k)

    def warn(self, *a, **k):
        self._log("warn", *a, **k)

    def error(self, *a, **k):
        self._log("error", *a, **k)

    def exception(self, *a, **k):
        # Mirror stdlib `Logger.exception`: log at error level with the active
        # traceback. Without this method a caller reaching for `log.exception(...)`
        # -- the natural thing to write inside an `except` block -- would raise
        # AttributeError from inside the handler and take the caller down with it.
        k.setdefault("exc_info", True)
        self._log("error", *a, **k)

    def critical(self, *a, **k):
        self._log("critical", *a, **k)

    def fatal(self, *a, **k):
        self._log("fatal", *a, **k)

    def trace(self, *a, **k):
        self._log("trace", *a, **k)

    def bind(self, **kwargs):
        return MultiLogger(*(lgr.bind(**kwargs) for lgr in self._loggers))


def get_logger(name: Optional[str] = None) -> MultiLogger:
    return MultiLogger(*loggers).bind(logger=name)


def get_module_logger(path: str) -> MultiLogger:
    match = re.search(r"(?:/sdk|/api)(/.*)", path)
    if match:
        trimmed = match.group(0).lstrip("/")
        dotted = trimmed.removesuffix(".py").replace("/", ".")
        return get_logger(dotted)
    return get_logger(os.path.basename(path).removesuffix(".py"))
