"""With AGENTA_INSECURE_EGRESS_ALLOWED unset, the API's outbound guard is on.

Each case checks startup and runtime settings in a fresh
interpreter with the flag and its deprecated aliases removed from the environment.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from oss.tests.pytest.unit.gateways.conftest import PUBLIC_ADDRESS

_API_ROOT = Path(__file__).resolve().parents[5]

_FLAGS = (
    "AGENTA_INSECURE_EGRESS_ALLOWED",
    "AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE",
    "AGENTA_WEBHOOKS_ALLOW_INSECURE",
    "AGENTA_WEBHOOK_ALLOW_INSECURE",
)

_SCRIPT = """
import sys
from oss.src.utils.env import env
from oss.src.core.webhooks.utils import resolve_validated_ip

print("allow_insecure=" + str(env.agenta.webhooks.allow_insecure))
for url in sys.argv[1:]:
    try:
        resolve_validated_ip(url)
    except ValueError:
        print("refused " + url)
    else:
        print("allowed " + url)
"""

_INTERNAL_URLS = [
    "https://127.0.0.1/hook",
    "https://localhost/hook",
    "https://10.0.0.1/hook",
    "https://172.16.0.1/hook",
    "https://192.168.1.1/hook",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/hook",
    "https://[::1]/hook",
    "https://[fe80::1]/hook",
    "https://[fd00::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:169.254.169.254]/hook",
    "https://[::ffff:10.0.0.1]/hook",
    "https://[::ffff:100.64.0.1]/hook",
    f"http://{PUBLIC_ADDRESS}/hook",
]


def _run_script(urls, **extra_env):
    child_env = {k: v for k, v in os.environ.items() if k not in _FLAGS}
    child_env.update(extra_env)
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT, *urls],
        cwd=_API_ROOT,
        env=child_env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    return result.stdout.splitlines()


@pytest.fixture(scope="module")
def unset_flag_output():
    return _run_script(_INTERNAL_URLS)


def test_the_flag_is_off_when_unset(unset_flag_output):
    assert "allow_insecure=False" in unset_flag_output


@pytest.mark.parametrize("url", _INTERNAL_URLS)
def test_an_unset_flag_refuses_internal_addresses(unset_flag_output, url):
    assert f"refused {url}" in unset_flag_output


def test_a_public_https_literal_still_passes():
    url = f"https://{PUBLIC_ADDRESS}/hook"

    assert f"allowed {url}" in _run_script([url])


def test_an_explicit_opt_out_still_admits_private_addresses():
    """The documented opt-out for a self-hosted deployment that calls private servers."""
    output = _run_script(
        ["http://10.0.0.1/hook", "https://127.0.0.1/hook"],
        AGENTA_INSECURE_EGRESS_ALLOWED="true",
    )

    assert "allow_insecure=True" in output
    assert "allowed http://10.0.0.1/hook" in output
    assert "allowed https://127.0.0.1/hook" in output


_COMPOSE_DIR = _API_ROOT.parent / "hosting" / "docker-compose"
_COMPOSE_FILES = sorted(_COMPOSE_DIR.glob("*/docker-compose*.yml"))


def _runner_environment(path: Path):
    import yaml

    services = (yaml.safe_load(path.read_text()) or {}).get("services") or {}
    runner = services.get("runner")
    return None if runner is None else runner.get("environment") or {}


@pytest.mark.parametrize(
    "path", _COMPOSE_FILES, ids=lambda p: str(p.relative_to(_COMPOSE_DIR))
)
def test_every_compose_runner_gets_the_flag_with_a_restricted_default(path):
    """The runner has no env file, so each compose file must pass the flag itself, and an
    unset flag must reach the runner as false."""
    environment = _runner_environment(path)
    if environment is None:
        pytest.skip("no runner service in this file")

    assert isinstance(environment, dict)
    assert (
        environment.get("AGENTA_INSECURE_EGRESS_ALLOWED")
        == "${AGENTA_INSECURE_EGRESS_ALLOWED:-false}"
    )


def test_the_compose_files_with_a_runner_are_found():
    with_runner = [p for p in _COMPOSE_FILES if _runner_environment(p) is not None]

    assert len(with_runner) >= 7
