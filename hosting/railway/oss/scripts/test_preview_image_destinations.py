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


if __name__ == "__main__":
    unittest.main()
