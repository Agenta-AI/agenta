"""Tests for build-and-push-images.sh with a fake docker on PATH."""

import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("build-and-push-images.sh")

FAKE_DOCKER = """#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$FAKE_DOCKER_LOG"
"""


class BuildAndPushImagesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        docker = self.tmp / "bin" / "docker"
        docker.parent.mkdir()
        docker.write_text(FAKE_DOCKER)
        docker.chmod(docker.stat().st_mode | stat.S_IEXEC)
        self.log = self.tmp / "docker.log"
        self.env = {
            "PATH": f"{docker.parent}:{os.environ['PATH']}",
            "FAKE_DOCKER_LOG": str(self.log),
            "IMAGE_OUTPUT_FILE": str(self.tmp / "images.env"),
        }

    def run_script(self, tag):
        env = dict(self.env, IMAGE_TAG=tag)
        return subprocess.run(
            ["bash", str(SCRIPT)], env=env, capture_output=True, text=True
        )

    def docker_calls(self):
        return self.log.read_text().splitlines() if self.log.exists() else []

    def test_refuses_release_tags(self):
        for tag in ["latest", "v1.2.3", "v0"]:
            with self.subTest(tag=tag):
                result = self.run_script(tag)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("reserved for releases", result.stderr)
                self.assertEqual(self.docker_calls(), [])

    def test_pushes_only_to_preview_packages(self):
        result = self.run_script("dev-abc")
        self.assertEqual(result.returncode, 0, result.stderr)
        pushes = [c for c in self.docker_calls() if c.startswith("push ")]
        self.assertEqual(
            pushes,
            [
                f"push ghcr.io/agenta-ai/agenta-preview-{name}:dev-abc"
                for name in ["api", "web-mobile", "services", "runner"]
            ],
        )


if __name__ == "__main__":
    unittest.main()
