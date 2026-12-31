"""deploy_all of preview-clone-create.sh starts the API only when the store is up."""

import subprocess
import tempfile
import unittest

from test_preview_supertokens_key import SCRIPT

RUN = """
script="$1" failing="$2"
set --
source "$script"
refresh_clone_services() { :; }
clone_has_service() { :; }
clone_service_status() { :; }
needs_explicit_deploy() { return 1; }
wait_services_success() { shift; echo "wait $*"; [ "$1" != "$failing" ]; }
patch_commit_images() { echo "deploy app images"; }
deploy_all
"""


class DeployOrderTests(unittest.TestCase):
    def deploy(self, failing=""):
        with tempfile.TemporaryDirectory() as tmp:
            return subprocess.run(
                ["bash", "-c", RUN, "bash", str(SCRIPT), failing],
                capture_output=True,
                text=True,
                env={
                    "PATH": "/usr/local/bin:/usr/bin:/bin",
                    "TMPDIR": tmp,
                    "HOME": tmp,
                    "PR_NUMBER": "1",
                    "IMAGE_TAG": "pr-1-abc",
                    "RAILWAY_API_TOKEN": "fake",
                },
                timeout=60,
                check=False,
            )

    def test_the_store_is_up_before_the_api_is_deployed(self):
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        steps = result.stdout.splitlines()
        self.assertLess(steps.index("wait seaweedfs"), steps.index("deploy app images"))

    def test_a_store_that_does_not_start_stops_the_deploy(self):
        result = self.deploy(failing="seaweedfs")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("deploy app images", result.stdout)


if __name__ == "__main__":
    unittest.main()
