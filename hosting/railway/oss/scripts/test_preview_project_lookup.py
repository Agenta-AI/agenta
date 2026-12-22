"""rw_find_project_id against a fake Railway GraphQL endpoint, per token type."""

import json
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "template/lib-graphql.sh"

PROJECTS = {
    "ws-personal": [{"id": "p-other", "name": "other"}],
    "ws-team": [{"id": "p-preview", "name": "agenta-oss-clone-spike"}],
}
NOT_AUTHORIZED = {"data": None, "errors": [{"message": "Not Authorized"}]}


class FakeRailway(BaseHTTPRequestHandler):
    # Set per test: the workspaces `apiToken` lists, and whether `me` works.
    token_workspaces = []
    me_allowed = True
    queries = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        query, variables = body["query"], body.get("variables") or {}
        FakeRailway.queries.append(query)
        if "apiToken" in query:
            workspaces = [{"id": w} for w in FakeRailway.token_workspaces]
            reply = {"data": {"apiToken": {"workspaces": workspaces}}}
        elif "me" in query.split():
            reply = (
                {"data": {"me": {"workspaces": [{"id": w} for w in PROJECTS]}}}
                if FakeRailway.me_allowed
                else NOT_AUTHORIZED
            )
        elif "projects" in query:
            nodes = PROJECTS.get(variables.get("w"), [])
            edges = [{"node": node} for node in nodes]
            reply = {"data": {"projects": {"edges": edges}}}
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


class FindProjectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), FakeRailway)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeRailway.queries = []

    def find(self, name):
        with tempfile.TemporaryDirectory() as tmp:
            env = {
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "TMPDIR": tmp,
                "HOME": tmp,
                "RAILWAY_API_TOKEN": "fake",
                "RW_GRAPHQL_URL": f"http://127.0.0.1:{self.server.server_port}/",
                "RW_RETRY_MAX": "1",
            }
            return subprocess.run(
                ["bash", "-c", 'source "$1"; rw_find_project_id "$2"', "bash"]
                + [str(LIB), name],
                capture_output=True,
                text=True,
                env=env,
                timeout=60,
                check=False,
            )

    def test_workspace_token_finds_project_without_me(self):
        FakeRailway.token_workspaces, FakeRailway.me_allowed = ["ws-team"], False
        result = self.find("agenta-oss-clone-spike")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "p-preview")
        self.assertFalse(any("me" in q.split() for q in FakeRailway.queries))

    def test_account_token_searches_every_workspace(self):
        FakeRailway.token_workspaces = ["ws-personal", "ws-team"]
        FakeRailway.me_allowed = True
        result = self.find("agenta-oss-clone-spike")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "p-preview")

    def test_account_token_falls_back_to_me_when_token_lists_none(self):
        FakeRailway.token_workspaces, FakeRailway.me_allowed = [], True
        result = self.find("agenta-oss-clone-spike")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "p-preview")

    def test_missing_project_fails(self):
        FakeRailway.token_workspaces, FakeRailway.me_allowed = ["ws-team"], False
        result = self.find("no-such-project")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
