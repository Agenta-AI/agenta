"""AGENTA_LOG_FORMAT=text: one console line per event, with non-printable characters
written as escapes."""

import io
import logging

from agenta.sdk.utils import logging as sdk_logging

# Written with chr() so that the source shows no invisible characters.
LS = chr(0x2028)  # line separator
RLO = chr(0x202E)  # right-to-left override
PRINTABLE = "caf" + chr(0xE9) + " " + chr(0x2713) + " " + chr(0x65E5) + chr(0x672C)


def _render(**event):
    event = {
        "event": "hello",
        "level": "INFO.",
        "Timestamp": "2026-01-02T03:04:05.678901Z",
        "logger": "agenta.sdk.things",
        **event,
    }
    return sdk_logging.colored_console_renderer()(None, "info", event)


def test_fields_names_and_logger_name_are_written_on_one_line():
    line = _render(
        step="a\nb\r\x1b[2J" + LS + RLO,
        logger="agenta\n\x1bname",
        **{"k\ney": "v"},
    )

    assert "\n" not in line
    for raw in ("\r", "\x1b[2J", LS, RLO, "\x1bname"):
        assert raw not in line
    assert "step=a\\x0ab\\x0d\\x1b[2J\\u2028\\u202e" in line
    assert "k\\x0aey=v" in line
    assert "[agenta\\x0a\\x1bname]" in line


def test_messages_and_tracebacks_keep_lines_but_indent_and_escape_them():
    line = _render(
        event="first\nsecond\x1b",
        exception='Traceback (most recent call last):\n  File "x.py"\nError: \x1b[2J'
        + RLO
        + "bad",
    )

    assert line.split("\n")[1:] == [
        "    second\\x1b \x1b[38;5;245m[agenta.sdk.things]\x1b[0m ",
        "    Traceback (most recent call last):",
        '      File "x.py"',
        "    Error: \\x1b[2J\\u202ebad",
    ]


def test_printable_unicode_is_unchanged():
    assert "name=" + PRINTABLE in _render(name=PRINTABLE)


def test_escaping_formatter_wraps_a_stdlib_formatter():
    formatter = sdk_logging.EscapingFormatter(
        logging.Formatter("[%(name)s] %(message)s")
    )
    record = logging.LogRecord(
        "uvicorn.error", logging.ERROR, __file__, 1, "a\nb\x1b" + LS, (), None
    )

    assert formatter.format(record) == "[uvicorn.error] a\n    b\\x1b\\u2028"


def _server_handler(name: str) -> io.StringIO:
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger = logging.getLogger(name)
    logger.handlers = [handler]
    return stream


def _emit(name: str) -> None:
    logger = logging.getLogger(name)
    logger.setLevel(logging.INFO)
    logger.error("a\nb\x1b" + RLO)


def _reset(*names: str) -> None:
    for name in names:
        logging.getLogger(name).handlers = []
        logging.getLogger(name).propagate = True


def test_server_logs_are_escaped_under_gunicorn(monkeypatch):
    monkeypatch.setattr(sdk_logging, "AGENTA_LOG_FORMAT", "text")
    # Under gunicorn, the uvicorn worker gives `uvicorn.error` the gunicorn handlers.
    error = _server_handler("gunicorn.error")
    logging.getLogger("uvicorn.error").handlers = logging.getLogger(
        "gunicorn.error"
    ).handlers
    try:
        sdk_logging.format_server_logs()
        sdk_logging.format_server_logs()  # a second call must not wrap twice
        _emit("uvicorn.error")
        _emit("gunicorn.error")
    finally:
        _reset("gunicorn.error", "uvicorn.error")

    assert error.getvalue() == ("a\n    b\\x1b\\u202e\n" * 2)


def test_server_logs_are_escaped_under_plain_uvicorn(monkeypatch):
    monkeypatch.setattr(sdk_logging, "AGENTA_LOG_FORMAT", "text")
    # Plain uvicorn puts its error handler on `uvicorn`; `uvicorn.error` propagates.
    stream = _server_handler("uvicorn")
    logging.getLogger("uvicorn").propagate = False
    try:
        sdk_logging.format_server_logs()
        _emit("uvicorn.error")
    finally:
        _reset("uvicorn", "uvicorn.error")

    assert stream.getvalue() == "a\n    b\\x1b\\u202e\n"
