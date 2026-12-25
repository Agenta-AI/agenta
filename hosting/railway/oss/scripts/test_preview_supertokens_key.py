"""apply_supertokens_core_key of preview-clone-create.sh against a fake Railway."""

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
script="$1" services="$2"
set --
source "$script"
PROJECT_ID=project TEMPLATE_ENV_ID=env-template CLONE_ENV_ID=env-clone
CLONE_SERVICES_JSON="$services"
apply_supertokens_core_key
printf 'FORCED=%s\\n' "$FORCE_DEPLOY_SERVICES"
"""


class FakeRailway(BaseHTTPRequestHandler):
    # (environment id, service id) -> variables
    variables = {}
    start_commands = {}

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        query, variables = body["query"], body.get("variables") or {}
        if "variableCollectionUpsert" in query:
            sent = variables.get("in") or variables["input"]
            assert sent["skipDeploys"] is True and sent["replace"] is False
            target = (sent["environmentId"], sent["serviceId"])
            FakeRailway.variables.setdefault(target, {}).update(sent["variables"])
            reply = {"data": {"variableCollectionUpsert": True}}
        elif "variableDelete" in query:
            sent = variables["in"]
            target = (sent["environmentId"], sent["serviceId"])
            del FakeRailway.variables[target][sent["name"]]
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


class SupertokensKeyTests(unittest.TestCase):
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

    def apply(self):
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
            }
            result = subprocess.run(
                ["bash", "-c", RUN, "bash", str(SCRIPT), json.dumps(services)],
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

    def assert_one_key_everywhere(self, result):
        key = self.clone_var("supertokens", "API_KEYS")
        self.assertRegex(key or "", r"^[0-9a-f]{64}$")
        for service in KEY_SERVICES:
            self.assertEqual(self.clone_var(service, "SUPERTOKENS_API_KEY"), key)
        for service in ("services", "alembic", "cron"):
            self.assertIsNone(self.clone_var(service, "SUPERTOKENS_API_KEY"))
        self.assertNotIn(key, result.stdout + result.stderr)
        return key

    def forced(self, result):
        return re.search(r"^FORCED=(.*)$", result.stdout, re.M).group(1).split()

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


if __name__ == "__main__":
    unittest.main()
