"""AGENTA_LOG_FORMAT picks the API's console output: colored text or one JSON object per line."""

import json
from urllib.parse import quote, urlencode

import pytest
import logging

import oss.src.utils.logging as api_logging
from agenta.sdk.utils.logging import JsonFormatter


# Written with chr() so that the source shows no invisible or non-ASCII characters.
PRINTABLE = "caf" + chr(0xE9) + " " + chr(0x2713) + " " + chr(0x65E5) + chr(0x672C)

EVENT = {
    "event": "hello",
    "level": "INFO.",
    "Timestamp": "2026-01-02T03:04:05.678Z",
    "logger": "oss.src.core.things",
    "pid": 7,
}


def test_text_format_keeps_the_colored_console(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")

    line = api_logging._console_renderer()(None, "info", dict(EVENT))

    assert "\033[" in line
    assert "hello" in line
    assert isinstance(api_logging._plain_formatter(), logging.Formatter)
    assert not isinstance(api_logging._plain_formatter(), JsonFormatter)


def test_json_format_renders_one_object(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "json")
    monkeypatch.setattr(api_logging, "GOOGLE_CLOUD_PROJECT", "my-project")

    line = json.loads(api_logging._console_renderer()(None, "info", dict(EVENT)))

    assert line["severity"] == "INFO"
    assert line["message"] == "hello"
    assert line["time"] == "2026-01-02T03:04:05.678Z"
    assert line["logger"] == "oss.src.core.things"
    assert line["pid"] == 7


def test_json_format_also_covers_stdlib_records(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "json")
    monkeypatch.setattr(api_logging, "GOOGLE_CLOUD_PROJECT", "my-project")

    formatter = api_logging._plain_formatter()

    assert isinstance(formatter, JsonFormatter)
    assert formatter.project == "my-project"


def test_text_format_escapes_control_characters_in_fields(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")
    value = "/projects\nnext\rx\x1b[2J\x00\x7f\x9b\u2028\u202e\u2066"

    line = api_logging._console_renderer()(
        None,
        "debug",
        {**EVENT, "path": value, "k\ney": "v", "logger": "oss\n\x1bname"},
    )

    assert "\n" not in line
    for raw in ("\r", "\x1b[2J", "\x00", "\x7f", "\x9b", "\u2028", "\u202e", "\u2066"):
        assert raw not in line
    assert (
        "path=/projects\\x0anext\\x0dx\\x1b[2J\\x00\\x7f\\x9b\\u2028\\u202e\\u2066"
        in line
    )
    assert "k\\x0aey=v" in line
    assert "[oss\\x0a\\x1bname]" in line


def test_text_format_keeps_printable_unicode_in_fields(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")

    line = api_logging._console_renderer()(
        None, "info", {**EVENT, "name": PRINTABLE + " a b"}
    )

    assert "name=" + PRINTABLE + " a b" in line


def test_text_format_keeps_tracebacks_readable_and_indented(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")
    traceback_text = (
        'Traceback (most recent call last):\n  File "x.py"\nValueError: \x1bbad'
    )

    line = api_logging._console_renderer()(
        None, "error", {**EVENT, "exception": traceback_text}
    )

    first, *rest = line.split("\n")
    assert "hello" in first
    assert rest == [
        "    Traceback (most recent call last):",
        '      File "x.py"',
        "    ValueError: \\x1bbad",
    ]


def test_text_format_indents_message_lines(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")

    line = api_logging._console_renderer()(
        None, "info", {**EVENT, "event": "first\nsecond\u2028third"}
    )

    first, second = line.split("\n")
    assert first.endswith("first")
    assert second.startswith("    second\\u2028third")


def test_text_format_escapes_stdlib_records(monkeypatch):
    monkeypatch.setattr(api_logging, "AGENTA_LOG_FORMAT", "text")
    record = logging.LogRecord(
        "uvicorn.error", logging.INFO, __file__, 1, "value %s", ("a\nb\x1b",), None
    )

    text = api_logging._plain_formatter().format(record)

    assert text == "value a\n    b\\x1b"


_STDLIB_LOGGER_NAMES = [
    "agenta",
    "agenta.sdk",
    "uvicorn.access",
    "uvicorn.error",
    "gunicorn.error",
]

# Read when this module loads, right after the import of the logging module installed
# them. A later test that starts a server can replace the handlers of these loggers.
# pytest adds its own handlers next to the installed stream handler.
_INSTALLED_STREAM_HANDLERS = {
    name: [
        h for h in logging.getLogger(name).handlers if type(h) is logging.StreamHandler
    ]
    for name in _STDLIB_LOGGER_NAMES
}


@pytest.mark.skipif(
    not api_logging.AGENTA_LOG_CONSOLE_ENABLED
    or api_logging.AGENTA_LOG_FORMAT != "text",
    reason="the handlers are installed at import time for the text console only",
)
@pytest.mark.parametrize("name", _STDLIB_LOGGER_NAMES)
def test_installed_stdlib_handlers_escape_records(name):
    record = logging.LogRecord(name, logging.INFO, __file__, 1, "a\nb\x1b", (), None)

    streams = _INSTALLED_STREAM_HANDLERS[name]

    assert streams
    for handler in streams:
        assert handler.format(record) == "a\n    b\\x1b"


def test_server_access_record_does_not_hold_a_key_of_the_private_port(monkeypatch):
    admin_key = "unit-test-admin-key-0123456789abcdef"  # gitleaks:allow
    maintenance_key = "unit test/maintenance key 0123456789"  # gitleaks:allow
    monkeypatch.setattr(api_logging.env.agenta, "admin_key", admin_key)
    monkeypatch.setattr(api_logging.env.agenta, "maintenance_key", maintenance_key)
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        (
            "192.0.2.1:1234",
            "GET",
            f"/admin/{admin_key}?key=unit%20test/maintenance%20key%200123456789",
            "1.1",
            404,
        ),
        None,
    )

    assert api_logging._PrivatePortKeyFilter().filter(record) is True

    assert record.getMessage() == (
        '192.0.2.1:1234 - "GET /admin/[key]?key=[key] HTTP/1.1" 404'
    )


@pytest.mark.parametrize(
    "key", ["unit test/maintenance key 0123456789", "unit test key 0123456789"]
)
def test_form_encoded_private_port_key_is_redacted(monkeypatch, key):
    monkeypatch.setattr(api_logging.env.agenta, "maintenance_key", key)
    query = urlencode({"key": key})
    assert api_logging.without_private_port_keys(query) == "key=[key]"

    value = f"/a+b/{quote(key)}?{query}"
    assert api_logging.without_private_port_keys(value) == "/a+b/[key]?key=[key]"


def test_an_unset_key_of_the_private_port_changes_no_text(monkeypatch):
    monkeypatch.setattr(api_logging.env.agenta, "admin_key", "")
    monkeypatch.setattr(api_logging.env.agenta, "maintenance_key", "replace-me")

    assert api_logging.without_private_port_keys("/a/replace-me") == "/a/replace-me"


@pytest.mark.parametrize("name", ["uvicorn.access", "uvicorn.error", "gunicorn.error"])
def test_server_loggers_carry_the_key_filter(name):
    filters = logging.getLogger(name).filters

    assert any(isinstance(f, api_logging._PrivatePortKeyFilter) for f in filters)


@pytest.mark.parametrize("copy", ["a" * 32, "%61" * 32, "%61" + "a" * 31])
def test_private_key_redaction_in_access_lines_and_server_records(monkeypatch, copy):
    from oss.src.middlewares.access_log import client_text

    monkeypatch.setattr(api_logging.env.agenta, "admin_key", "a" * 32)
    monkeypatch.setattr(api_logging.env.agenta, "maintenance_key", "")

    assert client_text("x" + copy, 100) == "x[key]"
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, __file__, 1, "x%s", (copy,), None
    )
    api_logging._PrivatePortKeyFilter().filter(record)
    assert record.getMessage() == "x[key]"
