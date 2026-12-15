"""The preview wrapper images are built in every run and pinned by digest.

Checks workflow 42 (as text), template.json and the digest rule of apply.sh.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
WORKFLOW = ROOT / ".github" / "workflows" / "42-railway-build.yml"
OSS = ROOT / "hosting" / "railway" / "oss"
TEMPLATE = OSS / "template" / "template.json"
APPLY = OSS / "template" / "apply.sh"
WRAPPERS = ["gateway", "redis", "seaweedfs"]
PIN = re.compile(r"^content-[0-9a-f]{12}@sha256:[0-9a-f]{64}$")


def wrapper_job():
    text = WORKFLOW.read_text()
    start = text.index("\n  wrapper-images:\n")
    end = text.index("\n  merge-manifests:\n", start)
    return text[start:end]


def step(job, name):
    start = job.index(f"- name: {name}\n")
    end = job.find("\n      - ", start + 1)
    return job[start : end if end != -1 else len(job)]


class WrapperBuildTest(unittest.TestCase):
    def test_every_run_builds_and_pushes(self):
        job = wrapper_job()
        self.assertNotIn("manifest inspect", job)
        self.assertNotIn("steps.existing", job)
        build = step(job, "Build and push wrapper image")
        self.assertNotIn("\n        if:", build)
        self.assertIn("push: true", build)
        self.assertIn("id: build", build)

    def test_alias_and_summary_use_the_pushed_digest(self):
        job = wrapper_job()
        alias = step(job, "Tag per-build alias")
        self.assertIn("DIGEST: ${{ steps.build.outputs.digest }}", alias)
        self.assertIn('"${IMAGE}@${DIGEST}"', alias)
        self.assertIn("^sha256:[0-9a-f]{64}$", alias)
        self.assertIn("steps.build.outputs.digest", step(job, "Summary"))

    def test_wrapper_pushes_go_to_preview_packages(self):
        refs = re.findall(r"ghcr\.io/agenta-ai/(\S+)", wrapper_job())
        self.assertTrue(refs)
        for ref in refs:
            with self.subTest(ref=ref):
                self.assertTrue(ref.startswith("agenta-preview-"), ref)


class TemplatePinTest(unittest.TestCase):
    def setUp(self):
        self.template = json.loads(TEMPLATE.read_text())

    def test_wrappers_are_pinned_by_digest(self):
        for name in WRAPPERS:
            with self.subTest(wrapper=name):
                value = self.template["parameters"][f"{name}_tag"]["default"]
                self.assertRegex(value, PIN)

    def test_pinned_tag_matches_the_source(self):
        for name in WRAPPERS:
            with self.subTest(wrapper=name):
                value = self.template["parameters"][f"{name}_tag"]["default"]
                computed = subprocess.run(
                    [
                        "bash",
                        str(OSS / "images" / "compute-tag.sh"),
                        f"hosting/railway/oss/images/{name}",
                    ],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.strip()
                self.assertEqual(value.split("@")[0], computed)

    def test_wrapper_services_use_the_pinned_parameter(self):
        images = [
            s["image"] for s in self.template["services"].values() if "image" in s
        ]
        for name in WRAPPERS:
            with self.subTest(wrapper=name):
                self.assertIn(
                    f"ghcr.io/agenta-ai/agenta-preview-{name}:{{{name}_tag}}", images
                )
        for image in images:
            if "agenta-preview-" in image and "{app_tag}" not in image:
                with self.subTest(image=image):
                    self.assertRegex(image, r":\{(gateway|redis|seaweedfs)_tag\}$")


class ApplyDigestRuleTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.env = {
            "PATH": os.environ["PATH"],
            "HOME": str(self.tmp),
            "RAILWAY_API_TOKEN": "",
        }

    def run_apply(self, *args, definition=None):
        path = self.tmp / "template.json"
        path.write_text(json.dumps(definition or json.loads(TEMPLATE.read_text())))
        return subprocess.run(
            ["bash", str(APPLY), "--dry-run", "--definition", str(path), *args],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    def test_refuses_wrapper_without_digest_in_definition(self):
        definition = json.loads(TEMPLATE.read_text())
        definition["parameters"]["redis_tag"]["default"] = "content-cdbfac207702"
        result = self.run_apply(definition=definition)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "redis_tag must be content-<12 hex>@sha256:<64 hex>", result.stderr
        )

    def test_refuses_override_without_digest(self):
        result = self.run_apply("--wrapper-tag", "content-19357ba82883")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "gateway_tag must be content-<12 hex>@sha256:<64 hex>", result.stderr
        )

    def test_accepts_the_committed_definition(self):
        # With no Railway token the script stops later, but not on the rule.
        result = self.run_apply()
        self.assertNotIn("must be content-", result.stderr)


if __name__ == "__main__":
    unittest.main()
