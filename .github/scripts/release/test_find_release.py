"""Tests for find-release.sh with a fake `gh` and fixture responses.

Run: python3 -m unittest discover -s .github/scripts/release -p 'test_*.py' -v
"""

import base64
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("find-release.sh")
REPO = "Agenta-AI/agenta"
VERSION = "0.134.0"
SHA = "a" * 40

# The fake reads FAKE_GH_FIXTURES (endpoint -> JSON body). An endpoint that is
# missing answers like a 404. Query fields (-f) are ignored.
FAKE_GH = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
assert args[0] == "api", args
endpoint, i = None, 1
while i < len(args):
    if args[i] in ("-X", "-f", "-F", "-H", "--jq"):
        i += 2
        continue
    endpoint = endpoint or args[i]
    i += 1
with open(os.environ["FAKE_GH_LOG"], "a") as log:
    log.write(" ".join(args) + "\\n")
fixtures = json.load(open(os.environ["FAKE_GH_FIXTURES"]))
if endpoint not in fixtures:
    sys.stderr.write("gh: Not Found (HTTP 404)\\n")
    sys.exit(1)
print(json.dumps(fixtures[endpoint]))
"""


def content(text):
    return {"content": base64.b64encode(text.encode()).decode()}


def good_fixtures(version=VERSION, sha=SHA):
    files = {
        "sdks/python/pyproject.toml": f'[project]\nname = "agenta"\nversion = "{version}"\n',
        "clients/python/pyproject.toml": f'[project]\nversion = "{version}"\n',
        "api/pyproject.toml": f'[project]\nversion = "{version}"\n',
        "services/pyproject.toml": f'[project]\nversion = "{version}"\n',
        "web/package.json": json.dumps({"version": version}),
        "web/mobile/package.json": json.dumps({"version": version}),
        "web/packages/agenta-api-client/package.json": json.dumps({"version": version}),
        "hosting/kubernetes/helm/Chart.yaml": f'name: agenta\nversion: {version}\nappVersion: "v{version}"\n',
    }
    fixtures = {
        f"repos/{REPO}/environments/release-publish": {
            "can_admins_bypass": False,
            "deployment_branch_policy": {
                "protected_branches": False,
                "custom_branch_policies": True,
            },
            "protection_rules": [
                {"type": "required_reviewers", "reviewers": [{"type": "User"}]}
            ],
        },
        f"repos/{REPO}/environments/release-publish/deployment-branch-policies": {
            "total_count": 1,
            "branch_policies": [{"name": "main", "type": "branch"}],
        },
        f"repos/{REPO}/pulls": [
            {
                "merged_at": "2026-12-15T10:00:00Z",
                "merge_commit_sha": sha,
                "html_url": f"https://github.com/{REPO}/pull/1",
                "base": {"ref": "main"},
                "head": {"ref": f"release/v{version}", "repo": {"full_name": REPO}},
            }
        ],
        f"repos/{REPO}/compare/{sha}...refs/heads/main": {"status": "ahead"},
        f"repos/{REPO}/releases/latest": {"tag_name": "v0.133.3"},
    }
    for path, text in files.items():
        fixtures[f"repos/{REPO}/contents/{path}?ref={sha}"] = content(text)
    return fixtures


class FindReleaseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        gh = self.tmp / "bin" / "gh"
        gh.parent.mkdir()
        gh.write_text(FAKE_GH)
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        self.fixtures = good_fixtures()
        self.env = {
            "PATH": f"{gh.parent}:{os.environ['PATH']}",
            "VERSION": VERSION,
            "REPOSITORY": REPO,
            "OWNER": "Agenta-AI",
            "GITHUB_REF": "refs/heads/main",
            "SENDER": "someone",
            "GITHUB_OUTPUT": str(self.tmp / "output"),
            "GITHUB_STEP_SUMMARY": str(self.tmp / "summary"),
            "FAKE_GH_LOG": str(self.tmp / "gh.log"),
            "FAKE_GH_FIXTURES": str(self.tmp / "fixtures.json"),
        }

    def run_script(self):
        (self.tmp / "fixtures.json").write_text(json.dumps(self.fixtures))
        result = subprocess.run(
            ["bash", str(SCRIPT)], env=self.env, capture_output=True, text=True
        )
        output = {}
        out_file = self.tmp / "output"
        if out_file.exists():
            for line in out_file.read_text().splitlines():
                key, _, value = line.partition("=")
                output[key] = value
        return result, output

    def assert_refused(self, message):
        result, output = self.run_script()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(message, result.stdout + result.stderr)
        self.assertEqual(output, {})

    # The accepted case.

    def test_merged_release_is_found(self):
        result, output = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            output, {"version": VERSION, "sha": SHA, "make_latest": "true"}
        )
        summary = (self.tmp / "summary").read_text()
        self.assertIn(SHA, summary)
        self.assertIn(f"https://github.com/{REPO}/pull/1", summary)
        self.assertIn(f"v{VERSION}", summary)

    def test_identical_compare_is_accepted(self):
        self.fixtures[f"repos/{REPO}/compare/{SHA}...refs/heads/main"] = {
            "status": "identical"
        }
        result, _ = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_existing_tag_on_same_commit_is_accepted(self):
        self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
            "object": {"type": "commit", "sha": SHA}
        }
        result, output = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(output["sha"], SHA)

    def test_older_minor_is_not_marked_latest(self):
        self.fixtures[f"repos/{REPO}/releases/latest"] = {"tag_name": "v0.135.0"}
        result, output = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(output["make_latest"], "false")

    # Refusals.

    def test_refuses_other_ref(self):
        self.env["GITHUB_REF"] = "refs/heads/feature"
        self.assert_refused("refs/heads/main")

    def test_refuses_bad_versions(self):
        for bad in [
            "",
            "v0.134.0",
            "0.134",
            "0.134.0-rc1",
            "0.134.0\nsha=evil",
            "1.2.3 ",
        ]:
            with self.subTest(version=bad):
                self.env["VERSION"] = bad
                self.assert_refused("The version must look like")

    def test_refuses_missing_environment(self):
        del self.fixtures[f"repos/{REPO}/environments/release-publish"]
        self.assert_refused("does not exist")

    def test_refuses_environment_without_reviewer(self):
        env = self.fixtures[f"repos/{REPO}/environments/release-publish"]
        env["protection_rules"] = []
        self.assert_refused("required reviewer")

    def test_refuses_environment_with_admin_bypass(self):
        env = self.fixtures[f"repos/{REPO}/environments/release-publish"]
        env["can_admins_bypass"] = True
        self.assert_refused("required reviewer")

    def test_refuses_environment_without_branch_policy(self):
        env = self.fixtures[f"repos/{REPO}/environments/release-publish"]
        env["deployment_branch_policy"] = None
        self.assert_refused("required reviewer")

    def test_refuses_branch_policy_other_than_main(self):
        for policies in [
            [
                {"name": "main", "type": "branch"},
                {"name": "release/*", "type": "branch"},
            ],
            [{"name": "*", "type": "branch"}],
            [{"name": "main", "type": "tag"}],
            [],
        ]:
            with self.subTest(policies=policies):
                self.fixtures[
                    f"repos/{REPO}/environments/release-publish/deployment-branch-policies"
                ] = {"branch_policies": policies}
                self.assert_refused("only the branch main")

    def test_refuses_no_merged_pull_request(self):
        self.fixtures[f"repos/{REPO}/pulls"][0]["merged_at"] = None
        self.assert_refused("found 0")

    def test_refuses_two_merged_pull_requests(self):
        pulls = self.fixtures[f"repos/{REPO}/pulls"]
        pulls.append(dict(pulls[0]))
        self.assert_refused("found 2")

    def test_refuses_pull_request_from_fork(self):
        pull = self.fixtures[f"repos/{REPO}/pulls"][0]
        pull["head"] = {
            "ref": f"release/v{VERSION}",
            "repo": {"full_name": "someone/agenta"},
        }
        self.assert_refused("found 0")

    def test_refuses_pull_request_into_other_base(self):
        self.fixtures[f"repos/{REPO}/pulls"][0]["base"] = {"ref": "develop"}
        self.assert_refused("found 0")

    def test_refuses_bad_merge_commit_hash(self):
        self.fixtures[f"repos/{REPO}/pulls"][0]["merge_commit_sha"] = None
        self.assert_refused("hash is not valid")

    def test_refuses_commit_not_on_main(self):
        for status in ["behind", "diverged"]:
            with self.subTest(status=status):
                self.fixtures[f"repos/{REPO}/compare/{SHA}...refs/heads/main"] = {
                    "status": status
                }
                self.assert_refused("is not on main")

    def test_refuses_existing_tag_on_other_commit(self):
        self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
            "object": {"type": "commit", "sha": "b" * 40}
        }
        self.assert_refused("does not point at")

    def test_refuses_existing_annotated_tag(self):
        self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
            "object": {"type": "tag", "sha": SHA}
        }
        self.assert_refused("does not point at")

    def test_refuses_version_mismatch_in_any_file(self):
        paths = [
            "sdks/python/pyproject.toml",
            "api/pyproject.toml",
            "web/mobile/package.json",
            "hosting/kubernetes/helm/Chart.yaml",
        ]
        for path in paths:
            with self.subTest(path=path):
                self.fixtures = good_fixtures()
                key = f"repos/{REPO}/contents/{path}?ref={SHA}"
                text = base64.b64decode(self.fixtures[key]["content"]).decode()
                self.fixtures[key] = content(text.replace(VERSION, "0.133.9"))
                self.assert_refused("has version")

    def test_refuses_missing_version_file(self):
        del self.fixtures[f"repos/{REPO}/contents/web/package.json?ref={SHA}"]
        self.assert_refused("has version")

    def test_makes_no_write_call(self):
        self.run_script()
        for line in (self.tmp / "gh.log").read_text().splitlines():
            if "-X" in line.split():
                self.assertIn("-X GET", line)
            self.assertNotIn("dispatches", line)
            self.assertNotIn("git/refs", line)


if __name__ == "__main__":
    unittest.main()
