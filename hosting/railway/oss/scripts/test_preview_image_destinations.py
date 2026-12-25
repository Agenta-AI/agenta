"""Workflows 17 and 42 push preview images only to agenta-preview-* packages.

Reads the workflow files as text (no YAML library on the runner).
"""

import re
import unittest
from pathlib import Path

WORKFLOWS = Path(__file__).resolve().parents[4] / ".github" / "workflows"
FILES = ["17-check-mobile.yml", "42-railway-build.yml"]
MATRIX_REF = "${{ matrix.image_name }}"


class PreviewImageDestinationsTest(unittest.TestCase):
    def read(self, name):
        return (WORKFLOWS / name).read_text()

    def test_every_image_reference_is_a_preview_package(self):
        for name in FILES:
            text = self.read(name)
            refs = re.findall(
                r"ghcr\.io/agenta-ai/(\$\{\{ matrix\.image_name \}\}|\S+)", text
            )
            self.assertTrue(refs, name)
            for ref in refs:
                with self.subTest(workflow=name, ref=ref):
                    self.assertTrue(
                        ref.startswith("agenta-preview-") or ref.startswith(MATRIX_REF),
                        ref,
                    )

    def test_matrix_image_names_of_workflow_42(self):
        text = self.read("42-railway-build.yml")
        # Application images: matrix entries that start with "agenta".
        names = re.findall(r"^\s+-\s+(?:image_name:\s+)?(agenta\S*)\s*$", text, re.M)
        self.assertTrue(names)
        for image in names:
            with self.subTest(image=image):
                self.assertTrue(image.startswith("agenta-preview-"), image)
                self.assertFalse(image.startswith("agenta-preview-agenta-"), image)

    def test_no_registry_build_cache(self):
        for name in FILES:
            text = self.read(name)
            with self.subTest(workflow=name):
                self.assertNotIn("cache-from", text)
                self.assertNotIn("cache-to", text)
                self.assertNotIn("type=registry", text)
                self.assertNotIn("buildcache", text)


def job(workflow, name):
    text = (WORKFLOWS / workflow).read_text()
    start = text.index(f"\n  {name}:\n")
    match = re.compile(r"\n  [a-z-]+:\n").search(text, start + 1)
    return text[start : match.start() if match else len(text)]


def permissions(job_text):
    match = re.search(r"\n    permissions:\n((?:      [a-z-]+: [a-z]+\n)+)", job_text)
    if not match:
        return None
    return dict(
        line.strip().split(": ") for line in match.group(1).strip().splitlines()
    )


class JobPermissionsTest(unittest.TestCase):
    def test_mobile_checks_run_without_package_write(self):
        build = job("17-check-mobile.yml", "build-image")
        self.assertEqual(permissions(build), {"contents": "read"})
        self.assertIn("web/mobile/scripts/speed/check.mjs", build)
        self.assertNotIn("login-action", build)
        self.assertIn("push: false", build)

    def test_mobile_push_job_runs_no_repository_script(self):
        push = job("17-check-mobile.yml", "push-image")
        self.assertEqual(permissions(push), {"contents": "read", "packages": "write"})
        self.assertIn("needs: [prepare, build-image]", push)
        self.assertIn("if: needs.prepare.outputs.push == 'true'", push)
        self.assertNotIn("run:", push)
        self.assertNotIn("node ", push)
        for key in [
            "secrets:",
            "build-args:",
            "ssh:",
            "github-token:",
            "secret-files:",
            "secret-envs:",
            "env:",
        ]:
            with self.subTest(key=key):
                self.assertNotIn(key, push)

    def test_checkouts_keep_no_credentials(self):
        for name in FILES:
            text = (WORKFLOWS / name).read_text()
            checkouts = re.findall(
                r"uses: actions/checkout@\S+.*\n((?:        .*\n)*)", text
            )
            self.assertTrue(checkouts, name)
            for block in checkouts:
                with self.subTest(workflow=name):
                    self.assertIn("persist-credentials: false", block)

    def test_railway_build_jobs_have_only_needed_permissions(self):
        self.assertEqual(
            permissions(job("42-railway-build.yml", "prepare")), {"contents": "read"}
        )
        self.assertEqual(
            permissions(job("42-railway-build.yml", "merge-manifests")),
            {"packages": "write"},
        )


if __name__ == "__main__":
    unittest.main()
