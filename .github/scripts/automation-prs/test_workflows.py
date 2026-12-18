"""Tests for the checks in workflows 01, 33 and 51, which open pull requests as the App.

The tests read each workflow file and run its check steps with bash, with good and bad
values, in temporary Git repositories. They call no GitHub API and need no secret. A
check that is removed from a workflow makes at least one test fail.

Run: python3 -m unittest discover -s .github/scripts/automation-prs -p 'test_*.py' -v
(needs PyYAML and git)
"""

import os
import re
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / "workflows"
W01 = "01-create-release-branch.yml"
W33 = "33-update-api-docs.yml"
W51 = "51-translate-locales.yml"
SHA = "0123456789abcdef0123456789abcdef01234567"
APP_ENVIRONMENT = "agenta-agents-ci"


def load(workflow):
    with open(WORKFLOWS / workflow) as f:
        return yaml.safe_load(f)


def step(workflow, job, name):
    for s in load(workflow)["jobs"][job]["steps"]:
        if s.get("name") == name:
            return s
    raise AssertionError(f"step {name!r} not found in {workflow} job {job}")


def run_step(workflow, job, name, env, cwd=None):
    """Runs the step's script with bash -e, as GitHub does. Returns (exit code, output)."""
    script = step(workflow, job, name)["run"]
    job_env = load(workflow)["jobs"][job].get("env", {})
    with tempfile.TemporaryDirectory() as tmp:
        full = {
            "PATH": os.environ["PATH"],
            "HOME": os.environ.get("HOME", tmp),
            "GITHUB_OUTPUT": os.path.join(tmp, "output"),
            "RUNNER_TEMP": env.get("RUNNER_TEMP", tmp),
            **{k: str(v) for k, v in job_env.items() if "${{" not in str(v)},
            **env,
        }
        p = subprocess.run(
            ["bash", "-e", "-c", script],
            env=full,
            cwd=cwd,
            capture_output=True,
            text=True,
        )
        output = ""
        if os.path.exists(full["GITHUB_OUTPUT"]):
            with open(full["GITHUB_OUTPUT"]) as f:
                output = f.read()
        return p.returncode, p.stdout + p.stderr + output


def git(cwd, *args):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
    )


class InputChecks(unittest.TestCase):
    """Every input and every string passed between jobs is checked against a pattern."""

    def check(self, workflow, job, name, env, should_pass):
        code, out = run_step(workflow, job, name, env)
        self.assertEqual(
            code == 0, should_pass, f"{name} with {env!r}: exit {code}\n{out}"
        )

    def test_01_inputs(self):
        name = "Check the run and its inputs"
        good = dict(
            RUN_REF="refs/heads/main",
            EVENT_NAME="workflow_dispatch",
            SENDER="someone",
            SOURCE="main",
            BUMP_TYPE="patch",
            EXACT_VERSION="",
        )
        cases = [
            ({}, True),
            ({"SOURCE": "release/v0.133.3"}, True),
            (
                {"EVENT_NAME": "repository_dispatch", "SENDER": "agenta-agents[bot]"},
                True,
            ),
            ({"EXACT_VERSION": "0.134.0"}, True),
            ({"RUN_REF": "refs/heads/release/v0.133.3"}, False),
            (
                {"EVENT_NAME": "repository_dispatch", "SENDER": "github-actions[bot]"},
                False,
            ),
            ({"SOURCE": "feature/x"}, False),
            ({"SOURCE": "main\nrelease/v1.2.3"}, False),
            ({"SOURCE": "main$(id)"}, False),
            ({"SOURCE": SHA}, False),
            ({"BUMP_TYPE": "patch;id"}, False),
            ({"EXACT_VERSION": "v1.2.3"}, False),
            ({"EXACT_VERSION": "1.2.3-rc"}, False),
        ]
        for change, should_pass in cases:
            with self.subTest(change=change):
                self.check(W01, "bump-version", name, {**good, **change}, should_pass)

    def test_01_open_pr(self):
        name = "Check the version and the commit"
        for env, should_pass in [
            ({"NEW_VERSION": "0.134.0", "PUSHED_SHA": SHA}, True),
            ({"NEW_VERSION": "0.134.0\n", "PUSHED_SHA": SHA}, False),
            ({"NEW_VERSION": "0.134", "PUSHED_SHA": SHA}, False),
            ({"NEW_VERSION": "0.134.0", "PUSHED_SHA": SHA[:39]}, False),
        ]:
            with self.subTest(env=env):
                self.check(W01, "open-pr", name, env, should_pass)

    def test_33_push_docs(self):
        name = "Check the main commit of the first job"
        self.check(W33, "push-docs", name, {"SOURCE_SHA": SHA}, True)
        self.check(W33, "push-docs", name, {"SOURCE_SHA": "main"}, False)

    def test_33_open_pr(self):
        name = "Check the commit"
        for env, should_pass in [
            ({"PUSHED_SHA": SHA, "REOPEN": "true"}, True),
            ({"PUSHED_SHA": "HEAD", "REOPEN": "true"}, False),
            ({"PUSHED_SHA": SHA, "REOPEN": "yes"}, False),
        ]:
            with self.subTest(env=env):
                self.check(W33, "open-pr", name, env, should_pass)

    def test_51_translate(self):
        name = "Check the run and the target branch"
        for env, should_pass in [
            ({"RUN_REF": "refs/heads/main", "TARGET_BRANCH": "main"}, True),
            ({"RUN_REF": "refs/heads/main", "TARGET_BRANCH": "release/v0.133.3"}, True),
            (
                {"RUN_REF": "refs/heads/release/v0.133.3", "TARGET_BRANCH": "main"},
                False,
            ),
            ({"RUN_REF": "refs/heads/main", "TARGET_BRANCH": "release/v1.2"}, False),
            (
                {"RUN_REF": "refs/heads/main", "TARGET_BRANCH": "release/v1.2.3/../x"},
                False,
            ),
        ]:
            with self.subTest(env=env):
                self.check(W51, "translate", name, env, should_pass)

    def test_51_open_pr(self):
        name = "Check the outputs of the first job"
        for env, should_pass in [
            ({"TARGET_BRANCH": "main", "PUSHED_SHA": SHA, "REOPEN": "false"}, True),
            ({"TARGET_BRANCH": "dev", "PUSHED_SHA": SHA, "REOPEN": "false"}, False),
            ({"TARGET_BRANCH": "main", "PUSHED_SHA": "", "REOPEN": "false"}, False),
            ({"TARGET_BRANCH": "main", "PUSHED_SHA": SHA, "REOPEN": "1"}, False),
        ]:
            with self.subTest(env=env):
                self.check(W51, "open-pr", name, env, should_pass)


class Structure(unittest.TestCase):
    """The rules for the App job, the caches, the permissions and the action pins."""

    def test_app_job(self):
        for workflow in (W01, W33, W51):
            with self.subTest(workflow=workflow):
                job = load(workflow)["jobs"]["open-pr"]
                self.assertEqual(job.get("environment"), APP_ENVIRONMENT)
                self.assertEqual(job.get("permissions"), {})
                uses = [s["uses"] for s in job["steps"] if "uses" in s]
                self.assertEqual(len(uses), 1, uses)
                self.assertTrue(
                    uses[0].startswith("actions/create-github-app-token@"), uses
                )
                token = next(s for s in job["steps"] if "uses" in s)["with"]
                permissions = {
                    k: v for k, v in token.items() if k.startswith("permission-")
                }
                self.assertEqual(
                    permissions,
                    {
                        "permission-contents": "read",
                        "permission-pull-requests": "write",
                    },
                )
                self.assertEqual(
                    token.get("repositories"), "${{ github.event.repository.name }}"
                )
                # The first step checks the strings from the earlier job before the token.
                self.assertIn("run", job["steps"][0])

    def test_no_cache(self):
        for workflow in (W01, W33, W51):
            with self.subTest(workflow=workflow):
                doc = load(workflow)
                self.assertEqual(doc.get("cache-mode"), "none")
                text = (WORKFLOWS / workflow).read_text()
                self.assertNotIn("actions/cache", text)
                self.assertIsNone(re.search(r"^\s+cache:", text, re.M))

    def test_default_token_is_read_only(self):
        for workflow in (W01, W33, W51):
            with self.subTest(workflow=workflow):
                self.assertEqual(load(workflow)["permissions"], {"contents": "read"})

    def test_actions_pinned(self):
        for workflow in (W01, W33, W51):
            for line in (WORKFLOWS / workflow).read_text().splitlines():
                if "uses:" in line:
                    with self.subTest(workflow=workflow, line=line):
                        self.assertRegex(
                            line, r"uses: [\w.-]+/[\w./-]+@[0-9a-f]{40} # v\d"
                        )

    def test_01_runs_no_tool_setup(self):
        steps = load(W01)["jobs"]["bump-version"]["steps"]
        uses = [s["uses"].split("@")[0] for s in steps if "uses" in s]
        self.assertEqual(uses, ["actions/checkout"])
        first = steps[0]
        self.assertEqual(first["name"], "Check the run and its inputs")

    def test_51_api_key_only_in_translate_step(self):
        job = load(W51)["jobs"]["translate"]
        self.assertNotIn("ANTHROPIC_API_KEY", job.get("env", {}))
        holders = [
            s["name"] for s in job["steps"] if "ANTHROPIC_API_KEY" in s.get("env", {})
        ]
        self.assertEqual(holders, ["Translate"])


def make_version_repo(root):
    """A small repository with the 12 version files at version 0.1.0."""
    files = {}
    for path, name in [
        ("web", "web"),
        ("web/mobile", "mobile"),
        ("web/packages/agenta-api-client", "agenta-api-client"),
    ]:
        files[f"{path}/package.json"] = (
            f'{{\n  "name": "{name}",\n  "version": "0.1.0",\n  "private": true\n}}\n'
        )
    locks = {
        "clients/python": ("agenta-client", [("agenta-client", 'editable = "."')]),
        "sdks/python": (
            "agenta",
            [
                ("agenta", 'editable = "."'),
                ("agenta-client", 'editable = "../../clients/python"'),
            ],
        ),
        "api": (
            "api",
            [("agenta", 'editable = "../sdks/python"'), ("api", 'virtual = "."')],
        ),
        "services": ("services", [("services", 'virtual = "."')]),
    }
    for path, (name, entries) in locks.items():
        files[f"{path}/pyproject.toml"] = (
            f'[project]\nname = "{name}"\nversion = "0.1.0"\n'
        )
        lock = 'version = 1\nrevision = 3\n\n[[package]]\nname = "pyyaml"\nversion = "0.1.0"\nsource = { registry = "https://pypi.org/simple" }\n'
        for entry, source in entries:
            lock += f'\n[[package]]\nname = "{entry}"\nversion = "0.1.0"\nsource = {{ {source} }}\n'
        files[f"{path}/uv.lock"] = lock
    files["hosting/kubernetes/helm/Chart.yaml"] = (
        'apiVersion: v2\nname: agenta\nversion: 0.1.0\nappVersion: "v0.1.0"\n'
    )
    files["README.md"] = "readme\n"
    for path, text in files.items():
        p = Path(root) / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "init")


class VersionBump(unittest.TestCase):
    """The bump step of 01 treats the checkout as untrusted data."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = os.path.join(self.tmp.name, "repo")
        os.mkdir(self.repo)
        make_version_repo(self.repo)

    def tearDown(self):
        self.tmp.cleanup()

    def bump(self, bump_type="patch", exact=""):
        return run_step(
            W01,
            "bump-version",
            "Bump versions and compare",
            {"BUMP_TYPE": bump_type, "EXACT_VERSION": exact},
            cwd=self.repo,
        )

    def commit(self, version):
        return run_step(
            W01,
            "bump-version",
            "Commit the release branch",
            {"NEW_VERSION": version, "ACTOR": "x", "ACTOR_ID": "1"},
            cwd=self.repo,
        )

    def changed_lines(self):
        diff = subprocess.run(
            ["git", "diff", "-U0", "--no-color"],
            cwd=self.repo,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        return [
            line
            for line in diff.splitlines()
            if line[:1] in "+-" and not line.startswith(("+++", "---"))
        ]

    def test_bump_types(self):
        for bump_type, exact, expected in [
            ("patch", "", "0.1.1"),
            ("minor", "", "0.2.0"),
            ("major", "", "1.0.0"),
            ("patch", "3.4.5", "3.4.5"),
        ]:
            with self.subTest(bump_type=bump_type, exact=exact):
                git(self.repo, "checkout", "-q", "--", ".")
                code, out = self.bump(bump_type, exact)
                self.assertEqual(code, 0, out)
                self.assertIn(f"version={expected}", out)
                lines = self.changed_lines()
                # 3 package.json, 4 pyproject.toml, 6 local uv.lock entries, 2 Chart lines.
                self.assertEqual(len(lines), 30, lines)
                self.assertTrue(
                    all(expected in line for line in lines if line[0] == "+"), lines
                )
                self.assertFalse(any("pyyaml" in line for line in lines))

    def test_planted_modules_do_not_run(self):
        for module in ("tomllib.py", "json.py", "re.py"):
            Path(self.repo, module).write_text("raise SystemExit(7)\n")
        code, out = self.bump()
        self.assertEqual(code, 0, out)

    def refuse(self, message):
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", message)
        code, out = self.bump()
        self.assertNotEqual(code, 0, f"{message}: {out}")
        return out

    def test_symbolic_link_file(self):
        p = Path(self.repo, "web/package.json")
        p.unlink()
        p.symlink_to("../README.md")
        self.assertIn("not a tracked regular file", self.refuse("link"))

    def test_symbolic_link_folder(self):
        os.rename(Path(self.repo, "api"), Path(self.repo, "api2"))
        Path(self.repo, "api").symlink_to("api2")
        self.refuse("folder link")

    def test_symbolic_link_folder_in_work_tree(self):
        # The index still lists api/pyproject.toml as a regular file. Only the check for
        # symbolic links in the path finds the linked folder.
        os.rename(Path(self.repo, "api"), Path(self.repo, "api2"))
        Path(self.repo, "api").symlink_to("api2")
        code, out = self.bump()
        self.assertNotEqual(code, 0, out)
        self.assertIn("is a symbolic link", out)

    def test_executable_mode(self):
        p = Path(self.repo, "services/pyproject.toml")
        p.chmod(p.stat().st_mode | stat.S_IXUSR)
        self.assertIn("not a tracked regular file", self.refuse("mode"))

    def test_version_mismatch(self):
        p = Path(self.repo, "api/pyproject.toml")
        p.write_text(p.read_text().replace("0.1.0", "0.0.9"))
        self.assertIn("do not match", self.refuse("mismatch"))

    def test_version_mismatch_with_exact_version(self):
        p = Path(self.repo, "hosting/kubernetes/helm/Chart.yaml")
        p.write_text(
            p.read_text().replace('appVersion: "v0.1.0"', 'appVersion: "v0.0.9"')
        )
        git(self.repo, "commit", "-q", "-am", "mismatch")
        code, out = self.bump(exact="0.2.0")
        self.assertNotEqual(code, 0, out)

    def test_lock_without_own_entry(self):
        p = Path(self.repo, "services/uv.lock")
        p.write_text(p.read_text().replace('name = "services"', 'name = "services2"'))
        self.refuse("renamed entry")

    def test_commit_stages_only_version_files(self):
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        Path(self.repo, "README.md").write_text("changed\n")
        code, out = self.commit("0.1.1")
        self.assertNotEqual(code, 0, out)

    def test_commit_good(self):
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        code, out = self.commit("0.1.1")
        self.assertEqual(code, 0, out)
        names = subprocess.run(
            ["git", "show", "--name-only", "--format=", "HEAD"],
            cwd=self.repo,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.split()
        self.assertEqual(len(names), 12, names)


class DocsPatch(unittest.TestCase):
    """The push job of 33 accepts only regular text files under docs/docs/reference."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = os.path.join(self.tmp.name, "repo")
        self.work = os.path.join(self.tmp.name, "work")
        self.runner_temp = os.path.join(self.tmp.name, "runner")
        os.makedirs(os.path.join(self.runner_temp, "docs-patch"))
        for d in (self.repo, self.work):
            os.mkdir(d)
            ref = Path(d, "docs/docs/reference")
            ref.mkdir(parents=True)
            (ref / "openapi.json").write_text("{}\n")
            (ref / "a.mdx").write_text("a\n")
            Path(d, "README.md").write_text("readme\n")
            git(d, "init", "-q", "-b", "main")
            git(d, "add", "-A")
            git(d, "commit", "-q", "-m", "init")

    def tearDown(self):
        self.tmp.cleanup()

    def patch_from(self, change, *diff_args):
        change(Path(self.work))
        git(self.work, "add", "-A")
        patch = subprocess.run(
            ["git", "diff", "--cached", "--no-color", *diff_args],
            cwd=self.work,
            capture_output=True,
            check=True,
        ).stdout
        git(self.work, "reset", "-q", "--hard")
        git(self.work, "clean", "-qfd")
        return patch

    def apply(self, patch):
        target = Path(self.runner_temp, "docs-patch", "docs.patch")
        if patch is None:
            target.unlink(missing_ok=True)
        else:
            target.write_bytes(patch)
        return run_step(
            W33,
            "push-docs",
            "Apply and check the docs patch",
            {"RUNNER_TEMP": self.runner_temp},
            cwd=self.repo,
        )

    def test_good_changes(self):
        def change(root):
            (root / "docs/docs/reference/openapi.json").write_text('{"a": 1}\n')
            (root / "docs/docs/reference/new.mdx").write_text("new\n")
            (root / "docs/docs/reference/a.mdx").unlink()

        code, out = self.apply(self.patch_from(change, "--no-renames"))
        self.assertEqual(code, 0, out)

    def test_empty_patch(self):
        code, out = self.apply(b"")
        self.assertEqual(code, 0, out)

    def test_refused(self):
        def outside(root):
            (root / "README.md").write_text("changed\n")

        def binary(root):
            (root / "docs/docs/reference/b.bin").write_bytes(b"\x00\x01\x02")

        def mode(root):
            p = root / "docs/docs/reference/a.mdx"
            p.chmod(p.stat().st_mode | stat.S_IXUSR)

        def link(root):
            (root / "docs/docs/reference/link.mdx").symlink_to("/etc/hostname")

        def rename(root):
            os.rename(
                root / "docs/docs/reference/a.mdx", root / "docs/docs/reference/b.mdx"
            )

        cases = [
            ("outside", outside, []),
            ("binary", binary, ["--binary"]),
            ("mode", mode, []),
            ("link", link, []),
            ("rename", rename, ["-M"]),
        ]
        for label, change, args in cases:
            with self.subTest(label=label):
                git(self.repo, "checkout", "-q", "--", ".")
                git(self.repo, "clean", "-qfd")
                code, out = self.apply(self.patch_from(change, *args))
                self.assertNotEqual(code, 0, out)

    def test_missing_patch(self):
        code, out = self.apply(None)
        self.assertNotEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
