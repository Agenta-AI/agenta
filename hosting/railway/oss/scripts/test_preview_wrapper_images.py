"""Workflow 42 builds the preview wrapper images in two jobs.

wrapper-tags runs the repository scripts with a read-only token.
wrapper-images checks each tag in workflow code, runs no repository script,
and pushes the content tag only for a run started by hand on main.
Reads the workflow as text (no YAML library on the runner).
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
WORKFLOW = ROOT / ".github" / "workflows" / "42-railway-build.yml"
TEMPLATE = ROOT / "hosting" / "railway" / "oss" / "template" / "template.json"
WRAPPERS = ["gateway", "redis", "seaweedfs"]
CONTENT = "content-0123456789ab"
RUN_TAG = "pr-12-" + "a" * 40 + "-345-1"


def job(name):
    text = WORKFLOW.read_text()
    start = text.index(f"\n  {name}:\n")
    match = re.compile(r"\n  [a-z-]+:\n").search(text, start + 1)
    return text[start : match.start() if match else len(text)]


def step(job_text, name):
    start = job_text.index(f"- name: {name}\n")
    end = job_text.find("\n      - ", start + 1)
    return job_text[start : end if end != -1 else len(job_text)]


def run_block(step_text):
    lines = step_text.split("\n")
    i = next(n for n, line in enumerate(lines) if line.strip() == "run: |")
    return textwrap.dedent("\n".join(lines[i + 1 :]))


class WrapperJobsTest(unittest.TestCase):
    def test_scripts_run_only_in_the_read_only_job(self):
        tags = job("wrapper-tags")
        self.assertIn("permissions:\n      contents: read\n    outputs:", tags)
        self.assertNotIn("packages:", tags)
        self.assertNotIn("secrets.", tags)
        self.assertIn("verify-wrappers.sh", tags)
        self.assertIn("compute-tag.sh", tags)

    def test_push_job_runs_no_repository_script(self):
        images = job("wrapper-images")
        self.assertIn("packages: write", images)
        self.assertNotIn("hosting/railway/oss/images/verify", images)
        self.assertIsNone(re.search(r"\.(sh|py)\b", images))
        self.assertIn("tags: ${{ steps.check.outputs.tags }}", images)
        self.assertNotIn("\n        if:", step(images, "Build and push wrapper image"))

    def test_main_build_condition(self):
        check = step(job("wrapper-images"), "Check the tags")
        self.assertIn(
            "MAIN_BUILD: ${{ github.workflow_ref == format('{0}/.github/workflows/"
            "42-railway-build.yml@refs/heads/main', github.repository) "
            "&& inputs.source_sha == '' }}",
            check,
        )


class CheckStepTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.script = run_block(step(job("wrapper-images"), "Check the tags"))

    def run_check(self, name="gateway", content=CONTENT, run_tag=RUN_TAG, main="false"):
        output = self.tmp / "output"
        output.unlink(missing_ok=True)
        env = {
            "PATH": os.environ["PATH"],
            "GITHUB_OUTPUT": str(output),
            "GITHUB_REPOSITORY": "Agenta-AI/agenta",
            "GITHUB_ACTOR": "someone",
            "GITHUB_EVENT_NAME": "pull_request",
            "GITHUB_RUN_ID": "987",
            "IMAGE": f"ghcr.io/agenta-ai/agenta-preview-{name}",
            "CONTENT_TAG": content,
            "RUN_TAG": run_tag,
            "MAIN_BUILD": main,
        }
        result = subprocess.run(
            ["bash", "-e", "-c", self.script], env=env, capture_output=True, text=True
        )
        tags = []
        if output.exists():
            text = output.read_text()
            tags = text.split("tags<<EOF\n", 1)[1].split("EOF\n", 1)[0].split()
        return result, tags

    def test_branch_run_pushes_only_the_run_tag(self):
        for name in WRAPPERS:
            with self.subTest(wrapper=name):
                result, tags = self.run_check(name)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(
                    tags, [f"ghcr.io/agenta-ai/agenta-preview-{name}:{RUN_TAG}"]
                )

    def test_main_build_also_pushes_the_content_tag(self):
        result, tags = self.run_check(main="true")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            tags,
            [
                f"ghcr.io/agenta-ai/agenta-preview-gateway:{RUN_TAG}",
                f"ghcr.io/agenta-ai/agenta-preview-gateway:{CONTENT}",
            ],
        )

    def assert_refused(self, message, **kwargs):
        result, tags = self.run_check(**kwargs)
        text = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, text)
        self.assertEqual(tags, [])
        self.assertIn(
            "::error::Refused (repository=Agenta-AI/agenta actor=someone "
            "event=pull_request run=987 image=",
            text,
        )
        self.assertIn(message, text)
        self.assertEqual(text.count("::error::"), 1)

    def test_refuses_bad_content_tag_for_each_wrapper(self):
        for name in WRAPPERS:
            for bad in [
                "",
                "content-0123456789a",
                "content-0123456789ab,ghcr.io/agenta-ai/agenta-api:latest",
                "content-0123456789ab\nx",
                "latest",
            ]:
                with self.subTest(wrapper=name, tag=bad):
                    self.assert_refused(
                        "The content tag is not valid.", name=name, content=bad
                    )

    def test_refuses_bad_run_tag(self):
        for bad in [
            "",
            "latest",
            "v1.2.3",
            "pr-1-abc,other",
            "pr-1-" + "a" * 7 + "\nx",
        ]:
            with self.subTest(tag=bad):
                self.assert_refused("The run tag is not valid.", run_tag=bad)

    def test_refuses_other_image(self):
        self.assert_refused("The image name is not valid.", name="api")


class TemplateTest(unittest.TestCase):
    def test_pinned_tag_matches_the_source(self):
        template = json.loads(TEMPLATE.read_text())
        for name in WRAPPERS:
            with self.subTest(wrapper=name):
                computed = subprocess.run(
                    [
                        "bash",
                        "hosting/railway/oss/images/compute-tag.sh",
                        f"hosting/railway/oss/images/{name}",
                    ],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.strip()
                self.assertEqual(
                    template["parameters"][f"{name}_tag"]["default"], computed
                )


if __name__ == "__main__":
    unittest.main()
