"""AGENTA_LOGGING_ACCESS_ENABLED turns the access line off only for a false word."""

import pytest

from oss.src.utils import env as env_module


@pytest.mark.parametrize(
    "value", [None, "", "true", "TRUE", " true ", "1", "yes", "ture", "on "]
)
def test_the_access_line_stays_on_unless_the_value_is_a_false_word(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("AGENTA_LOGGING_ACCESS_ENABLED", raising=False)
    else:
        monkeypatch.setenv("AGENTA_LOGGING_ACCESS_ENABLED", value)

    assert env_module._parse_on_unless_false_env("AGENTA_LOGGING_ACCESS_ENABLED")


@pytest.mark.parametrize("value", ["false", "FALSE", " false ", "0", "no", "off"])
def test_a_false_word_turns_the_access_line_off(monkeypatch, value):
    monkeypatch.setenv("AGENTA_LOGGING_ACCESS_ENABLED", value)

    assert not env_module._parse_on_unless_false_env("AGENTA_LOGGING_ACCESS_ENABLED")


def test_the_logging_setting_reads_the_access_switch_with_this_rule():
    source = env_module.__file__
    with open(source, encoding="utf-8") as handle:
        text = handle.read()

    assert '_parse_on_unless_false_env("AGENTA_LOGGING_ACCESS_ENABLED")' in text
