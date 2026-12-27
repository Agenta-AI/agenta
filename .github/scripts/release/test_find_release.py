"""Tests for workflow 02 and find-release.sh, with a fake `gh` and fixtures.

Run: python3 -m unittest discover -s .github/scripts/release -p 'test_*.py' -v
(needs PyYAML for the workflow tests)
"""

import base64
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "find-release.sh"
WORKFLOW = HERE.parents[1] / "workflows" / "02-publish-release.yml"
PINNED_WORKFLOWS = [
    "03-check-release-key.yml",
    "12-check-unit-tests.yml",
    "17-check-mobile.yml",
    "23-check-release-scripts.yml",
    "32-generate-demo-traces.yml",
    "42-railway-build.yml",
    "48-railway-clone-preview-test.yml",
    "50-railway-lifecycle-checks.yml",
]
REPO = "Agenta-AI/agenta"
VERSION = "0.134.0"
SHA = "a" * 40
APPROVER_ID = 4510758

# The fake gh. It logs each call as JSON (method, endpoint, fields). A call
# with -f or -F and no -X is a POST, as with the real gh. GET answers come
# from FAKE_GH_FIXTURES by endpoint; a missing GET answers 404. Write answers
# come from the key "<METHOD> <endpoint>" and default to {}. An answer
# {"__http_error__": <code>} fails with that HTTP code. --jq runs jq -r.
# With --paginate --slurp, an answer {"__pages__": [...]} gives those pages,
# and any other answer is one page.
FAKE_GH = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
args = sys.argv[1:]
assert args[0] == "api", args
endpoint, method, fields, jq, paginate, slurp, include = None, None, {}, None, False, False, False
i = 1
while i < len(args):
    a = args[i]
    if a == "-X":
        method = args[i + 1]; i += 2
    elif a in ("-f", "-F"):
        key, _, value = args[i + 1].partition("="); fields[key] = value; i += 2
    elif a == "--jq":
        jq = args[i + 1]; i += 2
    elif a == "-H":
        i += 2
    elif a == "-i":
        include = True; i += 1
    elif a == "--paginate":
        paginate = True; i += 1
    elif a == "--slurp":
        slurp = True; i += 1
    else:
        assert endpoint is None, args
        endpoint = a; i += 1
if method is None:
    method = "POST" if fields else "GET"
with open(os.environ["FAKE_GH_LOG"], "a") as log:
    log.write(json.dumps({"method": method, "endpoint": endpoint, "fields": fields,
                          "paginate": paginate, "slurp": slurp,
                          "token": os.environ.get("GH_TOKEN")}) + "\n")
fixtures = json.load(open(os.environ["FAKE_GH_FIXTURES"]))
if method == "GET":
    if endpoint not in fixtures:
        sys.stderr.write("gh: Not Found (HTTP 404)\n"); sys.exit(1)
    body = fixtures[endpoint]
else:
    body = fixtures.get(f"{method} {endpoint}", {})
if isinstance(body, dict) and "__http_error__" in body:
    if include:
        print(f"HTTP/2.0 {body['__http_error__']} Error")
        print("X-Github-Request-Id: ABCD:1234")
        print("X-Accepted-Github-Permissions: contents=write; workflows=write")
        print("X-Other-Header: hidden")
        print()
        print('{"message": "Resource not accessible by integration"}')
    sys.stderr.write(f"gh: Server Error (HTTP {body['__http_error__']})\n"); sys.exit(1)
if slurp:
    assert paginate, args
    body = body["__pages__"] if isinstance(body, dict) and "__pages__" in body else [body]
text = json.dumps(body)
if jq:
    text = subprocess.run(["jq", "-r", jq], input=text, capture_output=True, text=True, check=True).stdout
print(text, end="" if jq else "\n")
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
                {
                    "type": "required_reviewers",
                    "prevent_self_review": False,
                    "reviewers": [
                        {"type": "User", "reviewer": {"id": APPROVER_ID}},
                    ],
                }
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
    }
    for path, text in files.items():
        fixtures[f"repos/{REPO}/contents/{path}?ref={sha}"] = content(text)
    return fixtures


class FakeGhCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        gh = self.tmp / "bin" / "gh"
        gh.parent.mkdir()
        gh.write_text(FAKE_GH)
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        self.env = {
            "PATH": f"{gh.parent}:{os.environ['PATH']}",
            "GITHUB_OUTPUT": str(self.tmp / "output"),
            "GITHUB_STEP_SUMMARY": str(self.tmp / "summary"),
            "GITHUB_RUN_ID": "123456",
            "FAKE_GH_LOG": str(self.tmp / "gh.log"),
            "FAKE_GH_FIXTURES": str(self.tmp / "fixtures.json"),
        }

    def write_fixtures(self):
        (self.tmp / "fixtures.json").write_text(json.dumps(self.fixtures))

    def calls(self):
        log = self.tmp / "gh.log"
        if not log.exists():
            return []
        return [json.loads(line) for line in log.read_text().splitlines()]

    def writes(self):
        return [c for c in self.calls() if c["method"] != "GET"]


class FindReleaseTest(FakeGhCase):
    def setUp(self):
        super().setUp()
        self.fixtures = good_fixtures()
        self.env.update(
            {
                "VERSION": VERSION,
                "REPOSITORY": REPO,
                "GITHUB_REF": "refs/heads/main",
                "GITHUB_EVENT_NAME": "repository_dispatch",
                "SENDER": "agenta-agents[bot]",
            }
        )

    def run_script(self):
        self.write_fixtures()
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
        text = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, text)
        self.assertIn(message, text)
        self.assertEqual(output, {})
        self.assertEqual(self.writes(), [])
        return text

    @property
    def environment(self):
        return self.fixtures[f"repos/{REPO}/environments/release-publish"]

    # The accepted case.

    def test_merged_release_is_found(self):
        result, output = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(output, {"version": VERSION, "sha": SHA})
        summary = (self.tmp / "summary").read_text()
        self.assertIn(SHA, summary)
        self.assertIn(f"https://github.com/{REPO}/pull/1", summary)
        self.assertIn(f"v{VERSION}", summary)
        self.assertIn("agenta-agents[bot]", summary)
        self.assertEqual(self.writes(), [])

    def test_pull_request_lookup_uses_the_filters(self):
        self.run_script()
        lookups = [c for c in self.calls() if c["endpoint"] == f"repos/{REPO}/pulls"]
        self.assertEqual(len(lookups), 1)
        self.assertEqual(lookups[0]["method"], "GET")
        self.assertTrue(lookups[0]["paginate"] and lookups[0]["slurp"])
        self.assertEqual(
            lookups[0]["fields"],
            {
                "state": "closed",
                "base": "main",
                "head": f"Agenta-AI:release/v{VERSION}",
                "per_page": "100",
            },
        )

    def other_closed_pull(self, n):
        return {
            "merged_at": None,
            "merge_commit_sha": None,
            "html_url": f"https://github.com/{REPO}/pull/{n}",
            "base": {"ref": "main"},
            "head": {"ref": f"release/v{VERSION}", "repo": {"full_name": REPO}},
        }

    def test_merged_pull_request_on_page_two_is_found(self):
        merged = self.fixtures[f"repos/{REPO}/pulls"][0]
        self.fixtures[f"repos/{REPO}/pulls"] = {
            "__pages__": [[self.other_closed_pull(n) for n in range(2, 102)], [merged]]
        }
        result, output = self.run_script()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(output["sha"], SHA)

    def test_refuses_second_merged_pull_request_on_page_two(self):
        merged = self.fixtures[f"repos/{REPO}/pulls"][0]
        second = dict(merged, merge_commit_sha="b" * 40)
        self.fixtures[f"repos/{REPO}/pulls"] = {
            "__pages__": [
                [merged] + [self.other_closed_pull(n) for n in range(2, 101)],
                [second],
            ]
        }
        self.assert_refused("found 2")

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

    # Refusals.

    def test_refusal_names_the_request(self):
        self.env["GITHUB_REF"] = "refs/heads/feature"
        text = self.assert_refused("refs/heads/main")
        self.assertIn(
            f"repository={REPO} sender=agenta-agents[bot] event=repository_dispatch run=123456",
            text,
        )

    def test_refusal_does_not_log_unchecked_sender(self):
        self.env["GITHUB_REF"] = "refs/heads/feature"
        self.env["SENDER"] = "x\n::error::other"
        text = self.assert_refused("sender=invalid")
        self.assertEqual(text.count("::error::"), 1)

    def test_refuses_bad_versions(self):
        for bad in [
            "",
            "v0.134.0",
            "0.134",
            "0.134.0-rc1",
            "0.134.0\nsha=other",
            "1.2.3 ",
        ]:
            with self.subTest(version=bad):
                self.env["VERSION"] = bad
                self.assert_refused("The version must look like")

    def test_refuses_missing_environment(self):
        del self.fixtures[f"repos/{REPO}/environments/release-publish"]
        self.assert_refused("Cannot read the environment")

    def test_refuses_environment_without_reviewer(self):
        self.environment["protection_rules"] = []
        self.assert_refused("only required reviewer")

    def test_refuses_other_reviewers(self):
        cases = {
            "other user": [{"type": "User", "reviewer": {"id": 1}}],
            "extra user": [
                {"type": "User", "reviewer": {"id": APPROVER_ID}},
                {"type": "User", "reviewer": {"id": 1}},
            ],
            "team": [{"type": "Team", "reviewer": {"id": APPROVER_ID}}],
            "team next to the approver": [
                {"type": "User", "reviewer": {"id": APPROVER_ID}},
                {"type": "Team", "reviewer": {"id": 14405461}},
            ],
        }
        for name, reviewers in cases.items():
            with self.subTest(case=name):
                self.fixtures = good_fixtures()
                self.environment["protection_rules"][0]["reviewers"] = reviewers
                self.assert_refused("only required reviewer")

    def test_refuses_environment_with_admin_bypass(self):
        self.environment["can_admins_bypass"] = True
        self.assert_refused("no administrator bypass")

    def test_refuses_environment_without_branch_policy(self):
        self.environment["deployment_branch_policy"] = None
        self.assert_refused("no administrator bypass")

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

    def test_refuses_failed_reads(self):
        for endpoint, message in [
            (
                f"repos/{REPO}/environments/release-publish",
                "Cannot read the environment",
            ),
            (f"repos/{REPO}/pulls", "Cannot read the pull requests"),
            (f"repos/{REPO}/compare/{SHA}...refs/heads/main", "Cannot compare"),
            (f"repos/{REPO}/git/ref/tags/v{VERSION}", "Cannot read the tag"),
        ]:
            with self.subTest(endpoint=endpoint):
                self.fixtures = good_fixtures()
                self.fixtures[endpoint] = {"__http_error__": 500}
                self.assert_refused(message)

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

    def test_refuses_version_mismatch_in_each_field(self):
        # One case per field that workflow 01 sets; each changes only that field.
        cases = [
            (
                "sdks/python/pyproject.toml",
                f'version = "{VERSION}"',
                'version = "0.133.9"',
            ),
            (
                "clients/python/pyproject.toml",
                f'version = "{VERSION}"',
                'version = "0.133.9"',
            ),
            ("api/pyproject.toml", f'version = "{VERSION}"', 'version = "0.133.9"'),
            (
                "services/pyproject.toml",
                f'version = "{VERSION}"',
                'version = "0.133.9"',
            ),
            ("web/package.json", f'"version": "{VERSION}"', '"version": "0.133.9"'),
            (
                "web/mobile/package.json",
                f'"version": "{VERSION}"',
                '"version": "0.133.9"',
            ),
            (
                "web/packages/agenta-api-client/package.json",
                f'"version": "{VERSION}"',
                '"version": "0.133.9"',
            ),
            (
                "hosting/kubernetes/helm/Chart.yaml",
                f"version: {VERSION}\n",
                "version: 0.133.9\n",
            ),
            (
                "hosting/kubernetes/helm/Chart.yaml",
                f'appVersion: "v{VERSION}"',
                'appVersion: "v0.133.9"',
            ),
        ]
        for path, old, new in cases:
            with self.subTest(path=path, field=old):
                self.fixtures = good_fixtures()
                key = f"repos/{REPO}/contents/{path}?ref={SHA}"
                text = base64.b64decode(self.fixtures[key]["content"]).decode()
                self.assertEqual(text.count(old), 1, text)
                self.fixtures[key] = content(text.replace(old, new))
                self.assert_refused("has version")

    def test_refuses_missing_version_file(self):
        del self.fixtures[f"repos/{REPO}/contents/web/package.json?ref={SHA}"]
        self.assert_refused("Cannot read web/package.json")


def load_workflow():
    data = yaml.safe_load(WORKFLOW.read_text())
    # PyYAML reads the key `on` as True.
    data["on"] = data.pop(True, data.get("on"))
    return data


class WorkflowContractTest(unittest.TestCase):
    def setUp(self):
        self.workflow = load_workflow()
        self.jobs = self.workflow["jobs"]

    def test_triggers(self):
        self.assertEqual(
            set(self.workflow["on"]), {"workflow_dispatch", "repository_dispatch"}
        )
        self.assertEqual(
            self.workflow["on"]["repository_dispatch"], {"types": ["publish-release"]}
        )
        self.assertEqual(self.workflow["permissions"], {})
        self.assertEqual(self.workflow["cache-mode"], "none")

    def test_run_name_uses_the_tagged_value(self):
        # The receiving workflow in agenta_cloud reads the run name.
        expression = "${{ inputs.version || github.event.client_payload.version }}"
        self.assertEqual(self.workflow["run-name"], f"Publish v{expression}")
        find = next(
            s for s in self.jobs["find-release"]["steps"] if s.get("id") == "find"
        )
        self.assertEqual(find["env"]["VERSION"], expression)

    def test_both_jobs_run_only_on_main(self):
        self.assertEqual(set(self.jobs), {"find-release", "publish"})
        for name, job in self.jobs.items():
            with self.subTest(job=name):
                self.assertEqual(job["if"], "github.ref == 'refs/heads/main'")

    def test_find_release_has_read_only_token_and_no_secret(self):
        job = self.jobs["find-release"]
        self.assertEqual(
            job["permissions"],
            {"actions": "read", "contents": "read", "pull-requests": "read"},
        )
        self.assertNotIn("environment", job)
        self.assertNotIn("secrets.", json.dumps(job))

    def test_publish_job_shape(self):
        job = self.jobs["publish"]
        self.assertEqual(job["environment"], "release-publish")
        self.assertEqual(job["permissions"], {})
        self.assertEqual(job["needs"], "find-release")
        for step in job["steps"]:
            uses = step.get("uses", "")
            self.assertNotIn("actions/checkout", uses)
            self.assertNotIn("actions/cache", uses)
            self.assertNotIn("download-artifact", uses)
            self.assertNotIn("cache", step.get("with", {}))
            self.assertNotIn("${{", step.get("run", ""))
            if "run" in step:
                self.assertNotIn(".github/", step["run"])

    def test_publish_tokens_are_narrow(self):
        steps = [
            s
            for s in self.jobs["publish"]["steps"]
            if "create-github-app-token" in s.get("uses", "")
        ]
        self.assertEqual(
            [s["with"]["repositories"] for s in steps], ["agenta", "agenta_cloud"]
        )
        base = {
            "client-id": "${{ vars.RELEASE_APP_CLIENT_ID }}",
            "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
            "permission-contents": "write",
        }
        for step in steps:
            self.assertRegex(step["uses"], r"@[0-9a-f]{40}$")
        # Only the agenta token can write workflows, to create the tag.
        agenta, cloud = steps
        self.assertEqual(
            agenta["with"],
            {**base, "repositories": "agenta", "permission-workflows": "write"},
        )
        self.assertEqual(cloud["with"], {**base, "repositories": "agenta_cloud"})
        self.assertNotIn("permission-workflows", cloud["with"])

    def test_every_action_is_pinned(self):
        # Workflow 02 and the other workflows this change pins.
        for workflow in [WORKFLOW.name, *PINNED_WORKFLOWS]:
            data = yaml.safe_load((WORKFLOW.parent / workflow).read_text())
            for name, job in data["jobs"].items():
                # A job that calls a reusable workflow has its own uses:.
                for item in [job, *job.get("steps", [])]:
                    uses = item.get("uses", "")
                    if uses and not uses.startswith("./"):
                        with self.subTest(workflow=workflow, job=name, uses=uses):
                            self.assertRegex(uses, r"^[^@]+@[0-9a-f]{40}$")

    def test_find_release_checkout_keeps_no_credentials(self):
        checkouts = [
            s
            for s in self.jobs["find-release"]["steps"]
            if "actions/checkout" in s.get("uses", "")
        ]
        self.assertEqual(len(checkouts), 1)
        self.assertIs(checkouts[0]["with"]["persist-credentials"], False)


STEP = "Check the inputs, create the tag and the release, send publish-release"
CONTEXT = (
    f"Refused (repository={REPO} sender=agenta-agents[bot] "
    "event=repository_dispatch run=123456)"
)


class PublishStepsTest(FakeGhCase):
    """Runs the shell steps of the publish job with the fake gh."""

    def setUp(self):
        super().setUp()
        self.steps = [
            s for s in load_workflow()["jobs"]["publish"]["steps"] if "run" in s
        ]
        self.fixtures = {
            f"POST repos/{REPO}/releases": {
                "html_url": f"https://github.com/{REPO}/releases/1"
            },
            f"repos/{REPO}/releases/latest": {"tag_name": "v0.133.3"},
        }
        self.inputs = {"VERSION": VERSION, "SHA": SHA}
        self.env.update(
            {"GITHUB_EVENT_NAME": "repository_dispatch", "SENDER": "agenta-agents[bot]"}
        )

    def run_steps(self):
        self.write_fixtures()
        for step in self.steps:
            env = dict(self.env)
            for key in step.get("env", {}):
                if key in self.inputs:
                    env[key] = self.inputs[key]
            env["REPOSITORY"] = REPO
            env["AGENTA_TOKEN"] = "agenta-token"
            env["CLOUD_TOKEN"] = "cloud-token"
            result = subprocess.run(
                ["bash", "-e", "-c", step["run"]],
                env=env,
                capture_output=True,
                text=True,
            )
            if result.returncode != 0:
                return step["name"], result.stdout + result.stderr
        return None, ""

    def assert_refused(self, message, writes_before=()):
        (self.tmp / "gh.log").unlink(missing_ok=True)
        failed, text = self.run_steps()
        self.assertEqual(failed, STEP, text)
        self.assertIn(f"::error::{CONTEXT}: {message}", text)
        self.assertEqual(text.count("::error::"), 1)
        self.assertEqual([w["endpoint"] for w in self.writes()], list(writes_before))

    def release_write(self):
        return [w for w in self.writes() if w["endpoint"] == f"repos/{REPO}/releases"]

    def test_publishes_and_dispatches(self):
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        writes = self.writes()
        self.assertEqual(
            [(w["method"], w["endpoint"]) for w in writes],
            [
                ("POST", f"repos/{REPO}/git/refs"),
                ("POST", f"repos/{REPO}/releases"),
                ("POST", "repos/Agenta-AI/agenta_cloud/dispatches"),
            ],
        )
        self.assertEqual(
            writes[0]["fields"], {"ref": f"refs/tags/v{VERSION}", "sha": SHA}
        )
        self.assertEqual(writes[1]["fields"]["tag_name"], f"v{VERSION}")
        self.assertEqual(writes[1]["fields"]["make_latest"], "true")
        self.assertEqual(
            writes[2]["fields"],
            {
                "event_type": "publish-release",
                "client_payload[version-tag]": f"v{VERSION}",
                "client_payload[commit-sha]": SHA,
                "client_payload[run-id]": "123456",
            },
        )

    def test_each_call_uses_the_token_of_its_repository(self):
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        for call in self.calls():
            with self.subTest(call=call["endpoint"]):
                expected = (
                    "cloud-token"
                    if call["endpoint"].startswith("repos/Agenta-AI/agenta_cloud/")
                    else "agenta-token"
                )
                self.assertEqual(call["token"], expected)

    def test_refuses_failed_writes(self):
        tag_ref = f"repos/{REPO}/git/refs"
        release = f"repos/{REPO}/releases"
        dispatch = "repos/Agenta-AI/agenta_cloud/dispatches"
        for endpoint, message, writes in [
            (tag_ref, f"Cannot create the tag v{VERSION}.", [tag_ref]),
            (release, f"Cannot create the release v{VERSION}.", [tag_ref, release]),
            (
                dispatch,
                "Cannot send publish-release to Agenta-AI/agenta_cloud.",
                [tag_ref, release, dispatch],
            ),
        ]:
            with self.subTest(endpoint=endpoint):
                saved = dict(self.fixtures)
                self.fixtures[f"POST {endpoint}"] = {"__http_error__": 422}
                self.assert_refused(message, writes)
                self.fixtures = saved

    def test_failed_tag_prints_status_and_trace_headers_only(self):
        self.fixtures[f"POST repos/{REPO}/git/refs"] = {"__http_error__": 403}
        self.assert_refused(
            f"Cannot create the tag v{VERSION}. Create it by hand on {SHA}",
            [f"repos/{REPO}/git/refs"],
        )
        _, text = self.run_steps()
        self.assertIn("HTTP/2.0 403 Error", text)
        self.assertIn("X-Github-Request-Id: ABCD:1234", text)
        self.assertIn(
            "X-Accepted-Github-Permissions: contents=write; workflows=write", text
        )
        self.assertNotIn("X-Other-Header", text)
        self.assertNotIn("Resource not accessible", text)

    def test_latest_tag_without_v_is_not_compared(self):
        self.fixtures[f"repos/{REPO}/releases/latest"] = {"tag_name": "0.135.0"}
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        self.assertEqual(self.release_write()[0]["fields"]["make_latest"], "true")

    def test_first_release_is_marked_latest(self):
        del self.fixtures[f"repos/{REPO}/releases/latest"]
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        self.assertEqual(self.release_write()[0]["fields"]["make_latest"], "true")

    def test_retry_after_a_newer_release_is_not_marked_latest(self):
        # The first attempt created the tag and failed before the release.
        # Meanwhile a higher version was published. The retry must see it.
        self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
            "object": {"type": "commit", "sha": SHA}
        }
        self.fixtures[f"repos/{REPO}/releases/latest"] = {"tag_name": "v0.135.0"}
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        self.assertEqual(self.release_write()[0]["fields"]["make_latest"], "false")

    def test_existing_tag_and_release_are_reused(self):
        self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
            "object": {"type": "commit", "sha": SHA}
        }
        self.fixtures[f"repos/{REPO}/releases/tags/v{VERSION}"] = {"html_url": "x"}
        failed, text = self.run_steps()
        self.assertIsNone(failed, text)
        self.assertEqual(
            [w["endpoint"] for w in self.writes()],
            ["repos/Agenta-AI/agenta_cloud/dispatches"],
        )

    def test_refuses_tag_on_other_commit_and_writes_nothing(self):
        for obj in [
            {"type": "commit", "sha": "b" * 40},
            {"type": "tag", "sha": SHA},
        ]:
            with self.subTest(tag=obj):
                self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {"object": obj}
                self.assert_refused(f"The tag v{VERSION} exists and does not point at")

    def test_refuses_failed_reads(self):
        for endpoint, message in [
            (f"repos/{REPO}/git/ref/tags/v{VERSION}", "Cannot read the tag"),
            (f"repos/{REPO}/releases/tags/v{VERSION}", "Cannot read the release"),
            (f"repos/{REPO}/releases/latest", "Cannot read the latest release"),
        ]:
            with self.subTest(endpoint=endpoint):
                saved = dict(self.fixtures)
                if "releases/" in endpoint:
                    # Reach the release reads: the tag exists on the commit.
                    self.fixtures[f"repos/{REPO}/git/ref/tags/v{VERSION}"] = {
                        "object": {"type": "commit", "sha": SHA}
                    }
                self.fixtures[endpoint] = {"__http_error__": 500}
                self.assert_refused(message)
                self.fixtures = saved

    def test_refuses_bad_inputs_before_any_call(self):
        for key, bad, message in [
            ("VERSION", "0.134.0\nx", "The version is not valid."),
            ("SHA", "a" * 39, "The commit hash is not valid."),
            ("SHA", "A" * 40, "The commit hash is not valid."),
        ]:
            with self.subTest(key=key, value=bad):
                self.inputs = {"VERSION": VERSION, "SHA": SHA}
                self.inputs[key] = bad
                self.assert_refused(message)
                self.assertEqual(self.calls(), [])

    def test_refusal_does_not_log_unchecked_sender(self):
        self.env["SENDER"] = "x\n::error::other"
        self.inputs["SHA"] = "bad"
        (self.tmp / "gh.log").unlink(missing_ok=True)
        failed, text = self.run_steps()
        self.assertEqual(failed, STEP)
        self.assertIn("sender=invalid", text)
        self.assertEqual(text.count("::error::"), 1)


if __name__ == "__main__":
    unittest.main()
