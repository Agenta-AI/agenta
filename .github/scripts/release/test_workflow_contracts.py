"""Contract tests for token rights, download checks and the release key check.

Run: python3 -m unittest discover -s .github/scripts/release -p 'test_*.py' -v
(needs PyYAML)
"""

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / "workflows"


def load(name):
    data = yaml.safe_load((WORKFLOWS / name).read_text())
    # PyYAML reads the key `on` as True.
    data["on"] = data.pop(True, data.get("on"))
    return data


def step(job, name):
    return next(s for s in job["steps"] if s.get("name") == name)


class ReleaseKeyCheckTest(unittest.TestCase):
    def setUp(self):
        self.workflow = load("03-check-release-key.yml")
        self.job = self.workflow["jobs"]["send"]

    def test_starts_only_by_hand_on_main_after_approval(self):
        self.assertEqual(self.workflow["on"], {"workflow_dispatch": None})
        self.assertEqual(self.workflow["permissions"], {})
        self.assertEqual(self.workflow["cache-mode"], "none")
        self.assertEqual(list(self.workflow["jobs"]), ["send"])
        self.assertEqual(self.job["if"], "github.ref == 'refs/heads/main'")
        self.assertEqual(self.job["environment"], "release-publish")
        self.assertEqual(self.job["permissions"], {})

    def test_token_is_for_agenta_cloud_contents_only(self):
        token = step(self.job, "Token of the release App for agenta_cloud")
        self.assertRegex(
            token["uses"], r"^actions/create-github-app-token@[0-9a-f]{40}$"
        )
        self.assertEqual(
            token["with"],
            {
                "client-id": "${{ vars.RELEASE_APP_CLIENT_ID }}",
                "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
                "repositories": "agenta_cloud",
                "permission-contents": "write",
            },
        )

    def test_token_cannot_write_workflows(self):
        # Workflow 02 gives this right only to its agenta token.
        token = step(self.job, "Token of the release App for agenta_cloud")
        self.assertNotIn("permission-workflows", token["with"])

    def test_runs_no_repository_code(self):
        for s in self.job["steps"]:
            self.assertNotIn("actions/checkout", s.get("uses", ""))
            self.assertNotIn("${{", s.get("run", ""))
        send = step(self.job, "Send the two events")
        self.assertIn("client_payload[packages]=none", send["run"])
        for image in ["api", "web", "services", "runner", "web-mobile"]:
            with self.subTest(image=image):
                self.assertIn(f"client_payload[{image}]=skip", send["run"])


class TokenRightsTest(unittest.TestCase):
    def test_only_the_enterprise_report_publisher_can_write_checks(self):
        jobs = load("12-check-unit-tests.yml")["jobs"]
        tests = jobs["run-api-ee-integration-tests"]
        self.assertEqual(tests["permissions"], {"contents": "read"})
        checkouts = [
            s
            for s in tests["steps"]
            if s.get("uses", "").startswith("actions/checkout@")
        ]
        self.assertTrue(checkouts)
        for checkout in checkouts:
            self.assertIs(checkout["with"]["persist-credentials"], False)

        publisher = jobs["publish-api-ee-integration-results"]
        self.assertEqual(publisher["needs"], "run-api-ee-integration-tests")
        self.assertEqual(
            publisher["permissions"], {"contents": "read", "checks": "write"}
        )
        self.assertEqual(
            [s["uses"].split("@")[0] for s in publisher["steps"]],
            ["actions/download-artifact", "EnricoMi/publish-unit-test-result-action"],
        )

    def test_unit_test_jobs_cannot_write_pull_requests(self):
        jobs = load("12-check-unit-tests.yml")["jobs"]
        for name, job in jobs.items():
            with self.subTest(job=name):
                self.assertNotEqual(
                    job.get("permissions", {}).get("pull-requests"), "write"
                )
            for s in job.get("steps", []):
                if "publish-unit-test-result-action" in s.get("uses", ""):
                    with self.subTest(job=name, step=s.get("name")):
                        # PyYAML reads the bare word off as False.
                        self.assertIs(s["with"]["comment_mode"], False)

    def test_clone_test_grants_write_rights_to_one_job(self):
        workflow = load("48-railway-clone-preview-test.yml")
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        jobs = workflow["jobs"]
        self.assertEqual(jobs["clone-cycles"]["permissions"], {"contents": "read"})
        self.assertEqual(
            jobs["lifecycle-proof"]["permissions"],
            {
                "contents": "read",
                "packages": "write",
                "pull-requests": "write",
                "actions": "read",
            },
        )

    def test_preview_tests_get_no_signing_key(self):
        """Preview test workflows must not receive deployment signing keys. Check all
        workflow keys and values."""
        workflow = load("44-railway-tests.yml")
        allowed = "AGENTA_TEST_OSS_ADMIN_KEY"
        self.assertEqual(
            list(workflow["on"]["workflow_call"].pop("secrets")), [allowed]
        )
        for name, job in workflow["jobs"].items():
            self.assertNotIn("uses", job, name)
        rest = re.sub(rf"secrets\.{allowed}\b", "", yaml.safe_dump(workflow))
        self.assertNotRegex(rest.lower(), "secrets|auth_key|secret_token_key")

    def test_wrapper_scripts_get_no_cache(self):
        tags = load("42-railway-build.yml")["jobs"]["wrapper-tags"]
        self.assertEqual(tags["cache-mode"], "none")
        self.assertEqual(tags["permissions"], {"contents": "read"})

    def test_wrapper_build_gets_no_secret(self):
        build = step(
            load("42-railway-build.yml")["jobs"]["wrapper-images"],
            "Build and push wrapper image",
        )
        for key in ["secrets", "secret-envs", "secret-files", "build-args", "ssh"]:
            with self.subTest(key=key):
                self.assertNotIn(key, build["with"])
        self.assertNotIn("env", build)


def run_script(script, env, cwd=None):
    return subprocess.run(
        ["bash", "-e", "-c", script],
        env={"PATH": os.environ["PATH"], **env},
        cwd=cwd,
        check=False,
        capture_output=True,
        text=True,
    )


GITHUB_CONTEXT = {
    "GITHUB_REPOSITORY": "Agenta-AI/agenta",
    "GITHUB_ACTOR": "someone",
    "GITHUB_EVENT_NAME": "workflow_dispatch",
    "GITHUB_RUN_ID": "1",
    "GITHUB_RUN_ATTEMPT": "1",
}
REFUSED = (
    "::error::Refused (repository=Agenta-AI/agenta actor=someone "
    "event=workflow_dispatch run=1): "
)


class ManualInputTest(unittest.TestCase):
    """The shell checks of manual inputs refuse values that are not plain."""

    BAD = ("1; id", "$(id)", "1\nx", "`id`", "a b")

    def setUp(self):
        self.repo = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.repo, ignore_errors=True)
        git = ["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@t"]
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "t"], check=True)
        self.head = subprocess.run(
            [*git, "rev-parse", "HEAD"], check=True, capture_output=True, text=True
        ).stdout.strip()

    def assert_refused(self, result, reason):
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(REFUSED + reason, result.stdout)

    def test_demo_trace_count(self):
        run = step(
            load("32-generate-demo-traces.yml")["jobs"]["generate-traces"],
            "Generate traces",
        )["run"]
        # Stop before uv runs: only the check is under test.
        check = run.split("\nuv run", 1)[0]
        self.assertIn('--count "$COUNT"', run)
        self.assertEqual(
            run_script(check, {**GITHUB_CONTEXT, "COUNT": "12"}).returncode, 0
        )
        for bad in [*self.BAD, "0", "1000", ""]:
            with self.subTest(count=bad):
                self.assert_refused(
                    run_script(check, {**GITHUB_CONTEXT, "COUNT": bad}),
                    "count must be a number from 1 to 999.",
                )

    def run_meta(self, pr, tag, source=""):
        meta = step(
            load("42-railway-build.yml")["jobs"]["prepare"], "Determine build metadata"
        )
        output = self.repo / "output"
        output.unlink(missing_ok=True)
        result = run_script(
            meta["run"],
            {
                **GITHUB_CONTEXT,
                "PR": pr,
                "INPUT_TAG": tag,
                "SOURCE_SHA": source,
                "GITHUB_OUTPUT": str(output),
            },
            cwd=self.repo,
        )
        return result, output.read_text() if output.exists() else ""

    def test_railway_build_inputs(self):
        result, output = self.run_meta("12", "pr-12-abc1234")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("image_tag=pr-12-abc1234\n", output)
        result, output = self.run_meta("", "")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertRegex(output, r"image_tag=manual-[0-9a-f]+\n")
        for bad in self.BAD:
            with self.subTest(pr=bad):
                result, output = self.run_meta(bad, "")
                self.assert_refused(result, "pr_number must be a number or empty.")
                self.assertEqual(output, "")
            with self.subTest(tag=bad):
                result, output = self.run_meta("12", bad)
                self.assert_refused(result, "image_tag is not a valid image tag.")
                self.assertEqual(output, "")

    def test_exact_head_build(self):
        result, output = self.run_meta("12", "", self.head)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn(f"image_tag=pr-12-{self.head}-1-1\n", output)
        cases = [
            ("12", "", self.head[:12], "source_sha must be a full commit hash."),
            ("", "", self.head, "An exact-head build needs a pull request number."),
            ("0", "", self.head, "An exact-head build needs a pull request number."),
            ("12", "", "b" * 40, "The checkout is not source_sha."),
            (
                "12",
                "pr-1-abc1234",
                self.head,
                "An exact-head build cannot accept image_tag.",
            ),
        ]
        for pr, tag, source, reason in cases:
            with self.subTest(reason=reason, pr=pr):
                result, output = self.run_meta(pr, tag, source)
                self.assert_refused(result, reason)
                self.assertEqual(output, "")


class DownloadChecksumTest(unittest.TestCase):
    def test_uv_version_and_checksum_are_pinned(self):
        # A tripwire: a change of UV_VERSION must also change the checksum.
        workflow = load("32-generate-demo-traces.yml")
        self.assertEqual(workflow["env"]["UV_VERSION"], "0.11.14")
        uv = step(workflow["jobs"]["generate-traces"], "Install uv")
        self.assertEqual(
            uv["with"]["checksum"],
            "f3b623eb0e6141a7053d571d59a0bdc341e0f238ea8f5f0b4815ddbec9a2a296",
        )

    def run_helm_step(self, archive_bytes):
        helm = step(
            load("12-check-unit-tests.yml")["jobs"]["run-helm-render-tests"],
            "Set up Helm",
        )
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        (tmp / "bin").mkdir()
        payload = tmp / "payload"
        payload.write_bytes(archive_bytes)
        # A fake curl that writes the payload to the -o path.
        curl = tmp / "bin" / "curl"
        curl.write_text(
            "#!/usr/bin/env bash\nwhile [ $# -gt 0 ]; do\n"
            '  if [ "$1" = -o ]; then cp "$PAYLOAD" "$2"; shift; fi; shift\ndone\n'
        )
        curl.chmod(0o755)
        github_path = tmp / "github_path"
        github_path.touch()
        env = {
            "PATH": f"{tmp / 'bin'}:{os.environ['PATH']}",
            "PAYLOAD": str(payload),
            "RUNNER_TEMP": str(tmp),
            "GITHUB_PATH": str(github_path),
            **helm["env"],
        }
        result = subprocess.run(
            ["bash", "-e", "-c", helm["run"]],
            env=env,
            check=False,
            capture_output=True,
            text=True,
        )
        return result, github_path.read_text(), tmp

    def test_helm_archive_with_wrong_checksum_is_refused(self):
        result, github_path, tmp = self.run_helm_step(b"not the helm archive")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("FAILED", result.stdout + result.stderr)
        self.assertEqual(github_path, "")
        self.assertFalse((tmp / "helm").exists())


if __name__ == "__main__":
    unittest.main()
