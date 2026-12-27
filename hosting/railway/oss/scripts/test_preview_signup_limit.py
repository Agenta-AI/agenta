"""apply_preview_signup_limit of preview-clone-create.sh against a fake Railway."""

import json
import subprocess
import tempfile
import threading
import unittest
from http.server import HTTPServer

from test_preview_supertokens_key import CLONE, SCRIPT, SERVICES, FakeRailway

RUN = """
script="$1" services="$2"
set --
source "$script"
PROJECT_ID=project CLONE_ENV_ID=env-clone
CLONE_SERVICES_JSON="$services"
apply_preview_signup_limit
"""


class SignupLimitTests(unittest.TestCase):
    def setUp(self):
        FakeRailway.variables = {}
        self.server = HTTPServer(("127.0.0.1", 0), FakeRailway)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def apply(self, services):
        edges = [{"node": {"serviceId": s, "serviceName": s}} for s in services]
        document = {"data": {"environment": {"serviceInstances": {"edges": edges}}}}
        with tempfile.TemporaryDirectory() as tmp:
            return subprocess.run(
                ["bash", "-c", RUN, "bash", str(SCRIPT), json.dumps(document)],
                capture_output=True,
                text=True,
                env={
                    "PATH": "/usr/local/bin:/usr/bin:/bin",
                    "TMPDIR": tmp,
                    "HOME": tmp,
                    "PR_NUMBER": "1",
                    "IMAGE_TAG": "pr-1-abc",
                    "RAILWAY_API_TOKEN": "fake",
                    "RW_GRAPHQL_URL": f"http://127.0.0.1:{self.server.server_port}/",
                    "RW_RETRY_MAX": "1",
                },
                timeout=60,
                check=False,
            )

    def test_only_the_api_of_the_clone_gets_the_higher_limit(self):
        result = self.apply(SERVICES)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            FakeRailway.variables,
            {(CLONE, "api"): {"AGENTA_AUTH_TOTAL_SIGNUPS_ADMIN_PER_WINDOW": "10000"}},
        )

    def test_a_clone_without_the_api_fails(self):
        result = self.apply([s for s in SERVICES if s != "api"])
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(FakeRailway.variables, {})


if __name__ == "__main__":
    unittest.main()
