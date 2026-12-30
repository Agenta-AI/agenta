"""The shared keys that preview-clone-create.sh and configure.sh make, against a fake Railway."""

import json
import re
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "preview-clone-create.sh"

SERVICES = [
    "api",
    "worker-streams",
    "worker-queues",
    "cron",
    "alembic",
    "services",
    "supertokens",
]
KEY_SERVICES = ["api", "worker-streams", "worker-queues"]
CLONE, TEMPLATE = "env-clone", "env-template"

RUN = """
script="$1" services="$2" apply="$3"
set --
source "$script"
PROJECT_ID=project TEMPLATE_ENV_ID=env-template CLONE_ENV_ID=env-clone
CLONE_SERVICES_JSON="$services"
"$apply"
printf 'FORCED=%s\\n' "$FORCE_DEPLOY_SERVICES"
"""

# The key goes to a file, so that the output of the script can be searched for it.
CONFIGURE = """
source "$1"
railway_call() { printf '%s' "$API_VARIABLES"; }
read_api_variables
resolve_secret_token_key
printf '%s' "$AGENTA_SECRET_TOKEN_KEY" >"$HOME/key"
"""


class FakeRailway(BaseHTTPRequestHandler):
    # (environment id, service id) -> variables
    variables = {}
    start_commands = {}
    # (service id, name) of every variableDelete
    deleted = []
    # names whose stored value a write does not change
    keeps = set()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        query, variables = body["query"], body.get("variables") or {}
        if "variableCollectionUpsert" in query:
            sent = variables.get("in") or variables["input"]
            assert sent["skipDeploys"] is True and sent["replace"] is False
            target = (sent["environmentId"], sent["serviceId"])
            new = {k: v for k, v in sent["variables"].items() if k not in self.keeps}
            FakeRailway.variables.setdefault(target, {}).update(new)
            reply = {"data": {"variableCollectionUpsert": True}}
        elif "variableDelete" in query:
            sent = variables["in"]
            target = (sent["environmentId"], sent["serviceId"])
            del FakeRailway.variables[target][sent["name"]]
            FakeRailway.deleted.append((sent["serviceId"], sent["name"]))
            reply = {"data": {"variableDelete": True}}
        elif "serviceInstanceUpdate" in query:
            target = (variables["e"], variables["s"])
            FakeRailway.start_commands[target] = variables["in"]["startCommand"]
            reply = {"data": {"serviceInstanceUpdate": True}}
        elif "variables(" in query:
            target = (variables["e"], variables["s"])
            reply = {"data": {"variables": FakeRailway.variables.get(target, {})}}
        else:
            reply = {"data": None, "errors": [{"message": "unexpected query"}]}
        data = json.dumps(reply).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class SharedKeyTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), FakeRailway)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeRailway.variables = {}

    def apply(self, function="apply_supertokens_core_key", **extra_env):
        edges = [{"node": {"serviceId": s, "serviceName": s}} for s in SERVICES]
        services = {"data": {"environment": {"serviceInstances": {"edges": edges}}}}
        with tempfile.TemporaryDirectory() as tmp:
            env = {
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "TMPDIR": tmp,
                "HOME": tmp,
                "PR_NUMBER": "1",
                "IMAGE_TAG": "pr-1-abc",
                "RAILWAY_API_TOKEN": "fake",
                "RW_GRAPHQL_URL": f"http://127.0.0.1:{self.server.server_port}/",
                "RW_RETRY_MAX": "1",
                **extra_env,
            }
            result = subprocess.run(
                [
                    "bash",
                    "-c",
                    RUN,
                    "bash",
                    str(SCRIPT),
                    json.dumps(services),
                    function,
                ],
                capture_output=True,
                text=True,
                env=env,
                timeout=60,
                check=False,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def clone_var(self, service, name):
        return FakeRailway.variables.get((CLONE, service), {}).get(name)

    def forced(self, result):
        return re.search(r"^FORCED=(.*)$", result.stdout, re.M).group(1).split()


class SupertokensKeyTests(SharedKeyTestCase):
    def assert_one_key_everywhere(self, result):
        key = self.clone_var("supertokens", "API_KEYS")
        self.assertRegex(key or "", r"^[0-9a-f]{64}$")
        for service in KEY_SERVICES:
            self.assertEqual(self.clone_var(service, "SUPERTOKENS_API_KEY"), key)
        for service in ("services", "alembic", "cron"):
            self.assertIsNone(self.clone_var(service, "SUPERTOKENS_API_KEY"))
        self.assertNotIn(key, result.stdout + result.stderr)
        return key

    def test_new_clone_gets_one_key_on_core_and_services(self):
        result = self.apply()
        self.assert_one_key_everywhere(result)
        self.assertEqual(
            self.forced(result), ["supertokens", *KEY_SERVICES, "services"]
        )

    def test_key_copied_from_template_is_replaced(self):
        template_key = "a" * 64
        FakeRailway.variables = {
            (TEMPLATE, "api"): {"SUPERTOKENS_API_KEY": template_key},
            (CLONE, "api"): {"SUPERTOKENS_API_KEY": template_key},
            (CLONE, "supertokens"): {"API_KEYS": template_key},
        }
        result = self.apply()
        self.assertNotEqual(self.assert_one_key_everywhere(result), template_key)
        self.assertEqual(
            self.forced(result), ["supertokens", *KEY_SERVICES, "services"]
        )

    def test_second_run_keeps_the_key_of_the_clone(self):
        first = self.assert_one_key_everywhere(self.apply())
        result = self.apply()
        self.assertEqual(self.assert_one_key_everywhere(result), first)
        self.assertEqual(self.forced(result), [])

    def test_core_and_api_that_disagree_get_a_new_key(self):
        FakeRailway.variables = {
            (CLONE, "api"): {"SUPERTOKENS_API_KEY": "b" * 64},
            (CLONE, "supertokens"): {"API_KEYS": "c" * 64},
        }
        result = self.apply()
        key = self.assert_one_key_everywhere(result)
        self.assertNotIn(key, ("b" * 64, "c" * 64))
        self.assertEqual(
            self.forced(result), ["supertokens", *KEY_SERVICES, "services"]
        )


class SecretTokenKeyTests(SharedKeyTestCase):
    def test_secret_token_key_is_shared_by_the_api_and_the_workers_only(self):
        name, holders = "AGENTA_SECRET_TOKEN_KEY", KEY_SERVICES
        FakeRailway.variables = {
            (env, service): {name: "a" * 64}
            for env in (TEMPLATE, CLONE)
            for service in holders
        }
        result = self.apply("apply_ci_secret_token_key")
        key = self.clone_var("api", name)
        self.assertRegex(key, r"^(?!a{64})[0-9a-f]{64}$")
        self.assertEqual(
            [s for s in SERVICES if self.clone_var(s, name) == key], holders
        )
        self.assertEqual(self.forced(result), [*holders, "services"])
        self.assertNotIn(key, result.stdout + result.stderr)

        result = self.apply("apply_ci_secret_token_key")
        self.assertEqual(self.clone_var("api", name), key)
        self.assertEqual(self.forced(result), [])

        FakeRailway.variables[(CLONE, "worker-queues")][name] = "b" * 64
        result = self.apply("apply_ci_secret_token_key")
        self.assertEqual(
            [s for s in SERVICES if self.clone_var(s, name) == key], holders
        )
        self.assertEqual(self.forced(result), [*holders, "services"])

    def test_a_key_in_the_shell_never_reaches_the_clone(self):
        name, given = "AGENTA_SECRET_TOKEN_KEY", "d" * 64
        result = self.apply("apply_ci_secret_token_key", **{name: given})
        self.assertRegex(self.clone_var("api", name), r"^(?!d{64})[0-9a-f]{64}$")
        self.assertNotIn(given, json.dumps(list(FakeRailway.variables.values())))
        self.assertNotIn(given, result.stdout + result.stderr)


class ConfigureSecretTokenKeyTests(unittest.TestCase):
    NAME = "AGENTA_SECRET_TOKEN_KEY"

    def resolve(self, live=None, openssl=None, **env):
        """Run resolve_secret_token_key. Returns the result and the key, or None."""
        with tempfile.TemporaryDirectory() as tmp:
            if openssl:
                command = Path(tmp) / "openssl"
                command.write_text(openssl)
                command.chmod(0o755)
            result = subprocess.run(
                ["bash", "-c", CONFIGURE, "bash", str(SCRIPT.parent / "configure.sh")],
                capture_output=True,
                text=True,
                env={
                    "PATH": f"{tmp}:/usr/local/bin:/usr/bin:/bin",
                    "HOME": tmp,
                    "API_VARIABLES": json.dumps(live or {}),
                    **env,
                },
                timeout=60,
                check=False,
            )
            file = Path(tmp) / "key"
            key = file.read_text() if file.exists() else None
        for secret in (key, *(live or {}).values(), *env.values()):
            if secret:
                self.assertNotIn(secret, result.stdout + result.stderr)
        return result, key

    def test_each_new_install_gets_its_own_key(self):
        keys = [self.resolve()[1] for _ in range(2)]
        for key in keys:
            self.assertRegex(key or "", r"^[0-9a-f]{64}$")
        self.assertNotEqual(*keys)

    def test_the_key_of_the_api_service_stays(self):
        self.assertEqual(self.resolve({self.NAME: "a" * 64})[1], "a" * 64)

    def test_a_given_key_replaces_the_key_of_the_api_service(self):
        given = {self.NAME: "b" * 64}
        for live in ({}, {self.NAME: "a" * 64}):
            self.assertEqual(self.resolve(live, **given)[1], "b" * 64)

    def test_a_failed_generation_stops_the_script(self):
        result, key = self.resolve(openssl="#!/bin/sh\nexit 1\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(key)


if __name__ == "__main__":
    unittest.main()
