"""Tests for the checks in workflows 01, 33 and 51, which open pull requests as the App.

The tests read each workflow file. They run its check steps with bash, with good and bad
values, in temporary Git repositories, and with a stand-in for gh that answers from
fixtures. They also check the job structure and permissions of 01, 24, 33 and 51. They
call no GitHub API and need no secret.

Run: python3 -m unittest discover -s .github/scripts/automation-prs -p 'test_*.py' -v
(needs PyYAML and git)
"""

import json
import os
import re
import shutil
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
# The only account that may start 01, 33 and 51 by hand.
OWNER_ACTOR = {"ACTOR": "mmabrouk", "ACTOR_ID": "4510758"}
RUN = {"REPOSITORY": "Agenta-AI/agenta", "RUN_ID": "1"}
# The jobs that push or create an App token. Each starts with the step "Check the run".
RUN_CHECK_JOBS = [
    ("01-create-release-branch.yml", "bump-version"),
    ("01-create-release-branch.yml", "open-pr"),
    ("33-update-api-docs.yml", "generate"),
    ("33-update-api-docs.yml", "push-docs"),
    ("33-update-api-docs.yml", "open-pr"),
    ("51-translate-locales.yml", "translate"),
    ("51-translate-locales.yml", "open-pr"),
]
RUN_CHECK_ENV = {
    "EVENT_NAME": "${{ github.event_name }}",
    "ACTOR": "${{ github.actor }}",
    "ACTOR_ID": "${{ github.actor_id }}",
    "TRIGGERING_ACTOR": "${{ github.triggering_actor }}",
    "RUN_ATTEMPT": "${{ github.run_attempt }}",
    "REPOSITORY": "${{ github.repository }}",
    "RUN_ID": "${{ github.run_id }}",
}
REPOSITORY = "Agenta-AI/agenta"
OWNER = "Agenta-AI"
OTHER = "f" * 40


def load(workflow):
    with open(WORKFLOWS / workflow) as f:
        return yaml.safe_load(f)


def step(workflow, job, name):
    for s in load(workflow)["jobs"][job]["steps"]:
        if s.get("name") == name:
            return s
    raise AssertionError(f"step {name!r} not found in {workflow} job {job}")


def run_step(workflow, job, name, env, cwd=None, path=None):
    """Runs the step's script with bash -e, as GitHub does. Returns (exit code, output)."""
    doc = load(workflow)
    doc_job = doc["jobs"][job]
    found = next(s for s in doc_job["steps"] if s.get("name") == name)
    script = found["run"]
    # Use fixed workflow, job and step values. The test supplies context values.
    job_env = {**doc.get("env", {}), **doc_job.get("env", {}), **found.get("env", {})}
    with tempfile.TemporaryDirectory() as tmp:
        full = {
            "PATH": (path + os.pathsep if path else "") + os.environ["PATH"],
            "HOME": os.environ.get("HOME", tmp),
            "GITHUB_OUTPUT": os.path.join(tmp, "output"),
            "GITHUB_STEP_SUMMARY": os.path.join(tmp, "summary"),
            "RUNNER_TEMP": tmp,
            **{k: str(v) for k, v in job_env.items() if "${{" not in str(v)},
            # A first run: the triggering actor is the actor, unless a test sets it.
            **({"TRIGGERING_ACTOR": env["ACTOR"]} if "ACTOR" in env else {}),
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
            ({"EXACT_VERSION": "01.134.0"}, False),
            ({"EXACT_VERSION": "0.0134.0"}, False),
            ({"EXACT_VERSION": "0.134.00"}, False),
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
            ({"NEW_VERSION": "01.134.0", "PUSHED_SHA": SHA}, False),
            ({"NEW_VERSION": "0.134.0\n", "PUSHED_SHA": SHA}, False),
            ({"NEW_VERSION": "0.134", "PUSHED_SHA": SHA}, False),
            ({"NEW_VERSION": "0.134.0", "PUSHED_SHA": SHA[:39]}, False),
        ]:
            with self.subTest(env=env):
                self.check(W01, "open-pr", name, env, should_pass)

    def test_run_check(self):
        owner = {**OWNER_ACTOR, "TRIGGERING_ACTOR": "mmabrouk"}
        other = {"ACTOR": "someone", "ACTOR_ID": "123", "TRIGGERING_ACTOR": "someone"}
        for workflow, job in RUN_CHECK_JOBS:
            allowed = set(load(workflow)[True])
            automatic = sorted(allowed - {"workflow_dispatch"})[0]
            cases = [
                ({"EVENT_NAME": "workflow_dispatch", **owner}, True),
                # Each clause of the manual start check alone.
                (
                    {"EVENT_NAME": "workflow_dispatch", **owner, "ACTOR_ID": "123"},
                    False,
                ),
                (
                    {"EVENT_NAME": "workflow_dispatch", **owner, "ACTOR": "someone"},
                    False,
                ),
                (
                    {
                        "EVENT_NAME": "workflow_dispatch",
                        **owner,
                        "TRIGGERING_ACTOR": "someone",
                    },
                    False,
                ),
                ({"EVENT_NAME": automatic, **other}, True),
                # A re-run needs the release owner as the triggering account.
                ({"EVENT_NAME": automatic, **other, "RUN_ATTEMPT": "2"}, False),
                (
                    {
                        "EVENT_NAME": automatic,
                        **other,
                        "TRIGGERING_ACTOR": "mmabrouk",
                        "RUN_ATTEMPT": "2",
                    },
                    True,
                ),
                (
                    {"EVENT_NAME": "workflow_dispatch", **owner, "RUN_ATTEMPT": "3"},
                    True,
                ),
                # An event that does not start this workflow.
                ({"EVENT_NAME": "pull_request", **owner}, False),
            ]
            for env, should_pass in cases:
                with self.subTest(workflow=workflow, job=job, env=env):
                    full = {"RUN_ATTEMPT": "1", **RUN, **env}
                    code, out = run_step(workflow, job, "Check the run", full)
                    self.assertEqual(code == 0, should_pass, out)
                    if not should_pass:
                        self.assertIn(
                            f"Refused: repository=Agenta-AI/agenta actor={full['ACTOR']} "
                            f"actor_id={full['ACTOR_ID']} "
                            f"triggering_actor={full['TRIGGERING_ACTOR']} "
                            f"event={full['EVENT_NAME']} attempt={full['RUN_ATTEMPT']} run=1",
                            out,
                        )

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
                # After the run check, a step checks the strings from the earlier job
                # before the token.
                self.assertIn("run", job["steps"][1])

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
        self.assertEqual(steps[1]["name"], "Check the run and its inputs")

    def test_job_permissions(self):
        push_permissions = {
            "contents": "write",
            "pull-requests": "read",
            "actions": "read",
        }
        expected = {
            W01: {"bump-version": {"contents": "write"}, "open-pr": {}},
            W33: {
                "generate": {"contents": "read"},
                "push-docs": push_permissions,
                "open-pr": {},
            },
            W51: {"translate": push_permissions, "open-pr": {}},
        }
        for workflow, jobs in expected.items():
            doc_jobs = load(workflow)["jobs"]
            with self.subTest(workflow=workflow):
                self.assertEqual(set(doc_jobs), set(jobs))
                for job, permissions in jobs.items():
                    self.assertEqual(doc_jobs[job].get("permissions"), permissions, job)

    def test_33_runs_only_on_main(self):
        condition = load(W33)["jobs"]["generate"]["if"]
        self.assertTrue(
            condition.startswith("github.ref == 'refs/heads/main' &&"), condition
        )

    def test_run_check_first_in_every_writing_job(self):
        texts = set()
        found = []
        for workflow in (W01, W33, W51):
            doc = load(workflow)
            for name, job in doc["jobs"].items():
                writes = "write" in (job.get("permissions") or {}).values()
                app_token = any(
                    "create-github-app-token" in s.get("uses", "") for s in job["steps"]
                )
                # A job that writes or creates an App token needs the check. The first
                # job of 33 has it too, so that a refused run does no work.
                if not (writes or app_token or (workflow, name) in RUN_CHECK_JOBS):
                    continue
                found.append((workflow, name))
                with self.subTest(workflow=workflow, job=name):
                    first = job["steps"][0]
                    self.assertEqual(first["name"], "Check the run")
                    env = dict(first["env"])
                    self.assertEqual(
                        set(env.pop("ALLOWED_EVENTS").split()), set(doc[True])
                    )
                    # Pins which context field feeds which variable.
                    self.assertEqual(env, RUN_CHECK_ENV)
                    texts.add(first["run"])
        self.assertEqual(sorted(found), sorted(RUN_CHECK_JOBS))
        self.assertEqual(len(texts), 1, "the run check differs between jobs")

    def test_workflow_24(self):
        name = "24-check-automation-pr-workflows.yml"
        doc = load(name)
        text = (WORKFLOWS / name).read_text()
        # PyYAML reads the key "on" as True.
        self.assertEqual(set(doc[True]), {"pull_request", "workflow_dispatch"})
        self.assertNotIn("pull_request_target", text)
        self.assertNotIn("secrets.", text)
        self.assertEqual(doc["permissions"], {})
        for job in doc["jobs"].values():
            self.assertEqual(job["permissions"], {"contents": "read"})
            checkouts = [
                s for s in job["steps"] if "actions/checkout@" in s.get("uses", "")
            ]
            for s in checkouts:
                self.assertIs(s["with"]["persist-credentials"], False)

    def test_51_scripts_come_from_main(self):
        job = load(W51)["jobs"]["translate"]
        names = [s.get("name") for s in job["steps"]]
        scripts = step(W51, "translate", "Check out the scripts from main")
        self.assertEqual(scripts["with"]["ref"], "${{ github.sha }}")
        self.assertEqual(scripts["with"]["path"], ".main-scripts")
        use = step(W51, "translate", "Use the scripts from main")["run"]
        self.assertIn(
            "cp -R .main-scripts/web/packages/agenta-i18n/scripts web/packages/agenta-i18n/scripts",
            use,
        )
        order = [
            "Check out the branch",
            "Check the target checkout",
            "Check out the scripts from main",
            "Use the scripts from main",
            "Translate",
        ]
        self.assertEqual([n for n in names if n in order], order)

    def test_git_calls_disable_hooks_and_fsmonitor(self):
        # The jobs that work in a checkout of a branch that any writer can create.
        safe = "git -c core.hooksPath=/dev/null -c core.fsmonitor=false"
        for workflow, job in ((W01, "bump-version"), (W51, "translate")):
            for s in load(workflow)["jobs"][job]["steps"]:
                for m in re.finditer(r"(?<![\w-])git ", s.get("run", "")):
                    text = s["run"][m.start() : m.start() + len(safe)]
                    with self.subTest(workflow=workflow, step=s.get("name")):
                        self.assertEqual(text, safe)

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

    def test_python_imports_no_module_from_checkout(self):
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
        self.assertIn("not a tracked regular file", self.refuse("folder link"))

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

    def test_lock_entry_the_writer_misses(self):
        # A comment line between name and version is valid TOML, but the writer changes
        # only a version line right after the name line. The read-back finds it.
        p = Path(self.repo, "api/uv.lock")
        p.write_text(
            p.read_text().replace(
                'name = "api"\nversion', 'name = "api"\n# note\nversion'
            )
        )
        git(self.repo, "commit", "-q", "-am", "comment")
        code, out = self.bump()
        self.assertNotEqual(code, 0, out)
        self.assertIn("do not all equal 0.1.1", out)

    def test_current_version_not_x_y_z(self):
        for path in Path(self.repo).rglob("*"):
            if path.is_file() and ".git" not in path.parts:
                path.write_text(path.read_text().replace("0.1.0", "0.1.0-rc"))
        git(self.repo, "commit", "-q", "-am", "short version")
        code, out = self.bump()
        self.assertNotEqual(code, 0, out)
        self.assertIn("is not X.Y.Z", out)

    def test_current_version_with_leading_zero(self):
        path = Path(self.repo, "web/package.json")
        path.write_text(path.read_text().replace("0.1.0", "01.134.0"))
        code, out = self.bump()
        self.assertNotEqual(code, 0, out)
        self.assertIn("The current version '01.134.0' is not X.Y.Z", out)

    def test_git_runs_no_hook_and_no_fsmonitor(self):
        marker = Path(self.tmp.name, "ran")
        program = Path(self.tmp.name, "program")
        program.write_text(f"#!/bin/sh\ntouch {marker}\nexit 1\n")
        program.chmod(0o755)
        hooks = Path(self.tmp.name, "hooks")
        hooks.mkdir()
        for hook in ("pre-commit", "commit-msg", "post-commit", "post-checkout"):
            (hooks / hook).symlink_to(program)
        git(self.repo, "config", "core.hooksPath", str(hooks))
        git(self.repo, "config", "core.fsmonitor", str(program))
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        code, out = self.commit("0.1.1")
        self.assertEqual(code, 0, out)
        self.assertFalse(marker.exists(), "a hook or the fsmonitor program ran")

    def test_commit_refuses_unstaged_change(self):
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        Path(self.repo, "README.md").write_text("changed\n")
        code, out = self.commit("0.1.1")
        self.assertNotEqual(code, 0, out)

    def test_commit_refuses_other_staged_file(self):
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        Path(self.repo, "README.md").write_text("changed\n")
        git(self.repo, "add", "README.md")
        code, out = self.commit("0.1.1")
        self.assertNotEqual(code, 0, out)
        self.assertIn("not exactly the version files", out)

    def test_commit_refuses_mode_change(self):
        code, out = self.bump()
        self.assertEqual(code, 0, out)
        p = Path(self.repo, "web/package.json")
        p.chmod(p.stat().st_mode | stat.S_IXUSR)
        code, out = self.commit("0.1.1")
        self.assertNotEqual(code, 0, out)
        self.assertIn("not only the version lines", out)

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


# A stand-in for gh. It logs each call as one JSON line (method, endpoint, fields) and
# answers from a JSON fixture file. The key of an answer is "<METHOD> <endpoint>", or
# "<METHOD> <endpoint> state=<value>" when the call sets a state. A call with -f and no
# -X is a POST, as with the real gh. A GET without an answer fails. --jq runs jq -r.
# For --paginate, return one PR per page to exercise checks across pages.
FAKE_GH = r"""#!/usr/bin/env python3
import json, os, subprocess, sys
args = sys.argv[1:]
assert args[0] == "api", args
endpoint, method, fields, jq = None, None, {}, None
i = 1
while i < len(args):
    a = args[i]
    if a == "-X":
        method = args[i + 1]; i += 2
    elif a in ("-f", "-F"):
        k, _, v = args[i + 1].partition("="); fields[k] = v; i += 2
    elif a == "--paginate":
        i += 1
    elif a == "--jq":
        jq = args[i + 1]; i += 2
    else:
        endpoint = a; i += 1
method = method or ("POST" if fields else "GET")
with open(os.environ["FAKE_GH_LOG"], "a") as log:
    log.write(json.dumps({"method": method, "endpoint": endpoint, "fields": fields}) + "\n")
with open(os.environ["FAKE_GH_FIXTURES"]) as f:
    fixtures = json.load(f)
key = f"{method} {endpoint}"
if "state" in fields and f"{key} state={fields['state']}" in fixtures:
    key = f"{key} state={fields['state']}"
if key not in fixtures:
    if method == "GET":
        print(f"gh: Not Found (HTTP 404) {key}", file=sys.stderr)
        sys.exit(1)
    answer = {}
else:
    answer = fixtures[key]
text = json.dumps(answer)
if jq:
    text = subprocess.run(["jq", "-r", jq], input=text, capture_output=True, text=True, check=True).stdout
    sys.stdout.write(text)
elif "--paginate" in args and answer:
    for item in answer:
        print(json.dumps([item]))
else:
    print(text)
"""


APP_LOGIN = "agenta-agents[bot]"


def pr(number, sha=SHA, base="main", repo=REPOSITORY, user=APP_LOGIN, user_type="Bot"):
    return {
        "number": number,
        "head": {"sha": sha, "repo": {"full_name": repo}},
        "base": {"ref": base},
        "user": {"login": user, "type": user_type},
    }


class GhSteps(unittest.TestCase):
    """The App job opens or reopens a PR only at the pushed commit on the expected base."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bin = os.path.join(self.tmp.name, "bin")
        os.mkdir(self.bin)
        for name, text in (("gh", FAKE_GH), ("sleep", "#!/bin/sh\nexit 0\n")):
            path = os.path.join(self.bin, name)
            with open(path, "w") as f:
                f.write(text)
            os.chmod(path, 0o755)
        self.log = os.path.join(self.tmp.name, "log")
        self.fixtures = os.path.join(self.tmp.name, "fixtures.json")

    def tearDown(self):
        self.tmp.cleanup()

    def run_gh_step(self, workflow, name, fixtures, env, job="open-pr"):
        with open(self.fixtures, "w") as f:
            json.dump(fixtures, f)
        open(self.log, "w").close()
        code, out = run_step(
            workflow,
            job,
            name,
            {
                "GH_TOKEN": "x",
                "REPOSITORY": REPOSITORY,
                "OWNER": OWNER,
                "PUSHED_SHA": SHA,
                "FAKE_GH_LOG": self.log,
                "FAKE_GH_FIXTURES": self.fixtures,
                **env,
            },
            cwd=self.tmp.name,
            path=self.bin,
        )
        with open(self.log) as f:
            calls = [json.loads(line) for line in f]
        return code, out, calls

    @staticmethod
    def writes(calls):
        return [
            (c["method"], c["endpoint"], c["fields"].get("state"))
            for c in calls
            if c["method"] != "GET"
        ]

    # Workflow 33 and 51 share the same step text for these paths.
    def pr_cases(self, workflow, head, base, env):
        name = "Open the PR, or start the checks on the open PR"
        list_url = (
            f"GET repos/{REPOSITORY}/pulls?state=open&head={OWNER}:{head}&base={base}"
        )
        closed_url = (
            f"GET repos/{REPOSITORY}/pulls?state=closed&head={OWNER}:{head}"
            f"&base={base}&sort=created&direction=desc"
        )
        ref_url = f"GET repos/{REPOSITORY}/git/ref/heads/{head}"
        create = f"POST repos/{REPOSITORY}/pulls"
        endpoint = f"repos/{REPOSITORY}/pulls/5"
        patch = f"PATCH {endpoint}"
        close = ("PATCH", endpoint, "closed")
        reopen_pr = ("PATCH", endpoint, "open")
        no_open = {list_url: [], ref_url: {"object": {"sha": SHA}}, closed_url: []}
        skip = [
            {**pr(11, base=base), "merged_at": "2026-01-01T00:00:00Z"},
            pr(10, OTHER, base),
            pr(9, base=base, user="someone"),
            pr(8, base=base, user_type="User"),
            pr(7, base="other"),
            pr(6, base=base, repo="someone/agenta"),
        ]
        cases = [
            (
                "create",
                {**no_open, closed_url: skip, create: pr(5, base=base)},
                "false",
                True,
            ),
            (
                "branch moved before create",
                {**no_open, ref_url: {"object": {"sha": OTHER}}},
                "false",
                False,
            ),
            (
                "created at other commit",
                {**no_open, create: pr(5, OTHER, base)},
                "false",
                False,
            ),
            (
                "recover closed",
                {
                    **no_open,
                    closed_url: [*skip, pr(5, base=base), pr(4, base=base)],
                    f"{patch} state=open": pr(5, base=base),
                },
                "true",
                True,
            ),
            (
                "branch moved before recovery",
                {
                    **no_open,
                    closed_url: [pr(5, base=base)],
                    ref_url: {"object": {"sha": OTHER}},
                },
                "false",
                False,
            ),
            ("open, no reopen", {list_url: [pr(5, base=base)]}, "false", True),
            ("open, other base", {list_url: [pr(5, base="other")]}, "false", False),
            (
                "open, other head repository",
                {list_url: [pr(5, base=base, repo="someone/agenta")]},
                "false",
                False,
            ),
            ("open, old head", {list_url: [pr(5, OTHER, base)]}, "false", False),
            (
                "open by another account",
                {list_url: [pr(5, base=base, user="someone")]},
                "true",
                False,
            ),
            (
                "open by a user account with the App name",
                {list_url: [pr(5, base=base, user_type="User")]},
                "true",
                False,
            ),
            (
                "reopen",
                {list_url: [pr(5, base=base)], f"{patch} state=open": pr(5, base=base)},
                "true",
                True,
            ),
            (
                "reopen at other commit",
                {
                    list_url: [pr(5, base=base)],
                    f"{patch} state=open": pr(5, OTHER, base),
                },
                "true",
                False,
            ),
        ]
        for label, fixtures, reopen, should_pass in cases:
            with self.subTest(workflow=workflow, case=label):
                code, out, calls = self.run_gh_step(
                    workflow, name, fixtures, {**env, "REOPEN": reopen}
                )
                self.assertEqual(code == 0, should_pass, out)
                writes = self.writes(calls)
                if label == "create":
                    self.assertIn(("POST", f"repos/{REPOSITORY}/pulls", None), writes)
                if label == "recover closed":
                    self.assertEqual([w for w in writes if w[2]], [reopen_pr])
                    self.assertNotIn(
                        ("POST", f"repos/{REPOSITORY}/pulls", None), writes
                    )
                if label in (
                    "branch moved before create",
                    "branch moved before recovery",
                ):
                    self.assertEqual(writes, [])
                    self.assertIn(f"{head} is at {OTHER}", out)
                    self.assertEqual(
                        [f"{c['method']} {c['endpoint']}" for c in calls],
                        [list_url, closed_url, ref_url],
                    )
                if label in (
                    "created at other commit",
                    "open, other base",
                    "open, other head repository",
                ):
                    self.assertEqual(writes[-1], close, writes)
                if label == "reopen":
                    self.assertEqual([w for w in writes if w[2]], [close, reopen_pr])
                if label == "reopen at other commit":
                    self.assertEqual(writes, [close, reopen_pr, close])
                if label in (
                    "open, no reopen",
                    "open by another account",
                    "open by a user account with the App name",
                ):
                    self.assertFalse([w for w in writes if w[2]], writes)

    def test_33(self):
        self.pr_cases(W33, "automated/update-api-docs", "main", {})

    def test_51(self):
        self.pr_cases(
            W51,
            "i18n/translate-release/v1.2.3",
            "release/v1.2.3",
            {"TARGET_BRANCH": "release/v1.2.3"},
        )

    def test_51_reopen_checks_the_base(self):
        # Simulate a changed catalog and a push at a known commit.
        git_stub = Path(self.bin, "git")
        git_stub.write_text(
            "#!/bin/sh\n"
            'case " $* " in\n'
            '  *" status "*) echo changed ;;\n'
            '  *" rev-parse HEAD "*) echo "$PUSHED_SHA" ;;\n'
            "esac\n"
        )
        git_stub.chmod(0o755)
        base = "release/v1.2.3"
        url = f"GET repos/{REPOSITORY}/actions/runs?head_sha={SHA}&event=pull_request&per_page=100"
        w25 = ".github/workflows/25-check-workflow-permissions.yml"
        w21 = ".github/workflows/21-check-migration-gate.yml"
        cases = [
            ("main", w25, "true"),
            (base, w25, "false"),
            # A run of another workflow, such as the label-triggered 21, does not count.
            (base, w21, "true"),
        ]
        for run_base, path, expected in cases:
            with self.subTest(run_base=run_base, path=path):
                runs = [
                    {
                        "conclusion": "action_required",
                        "path": w25,
                        "pull_requests": [pr(5, base=base)],
                    },
                    {
                        "conclusion": "success",
                        "path": path,
                        "pull_requests": [pr(6, base=run_base)],
                    },
                ]
                code, out, _ = self.run_gh_step(
                    W51,
                    "Push the translation branch",
                    {
                        f"GET repos/{REPOSITORY}/pulls?state=open&head={OWNER}:i18n/translate-{base}": [
                            pr(5, base=base)
                        ],
                        url: {"workflow_runs": runs},
                    },
                    {"TARGET_BRANCH": base},
                    job="translate",
                )
                self.assertEqual(code, 0, out)
                self.assertIn(f"reopen={expected}", out)

    def test_01(self):
        name = "Open the release PR against main"
        head = "release/v0.134.0"
        list_url = (
            f"GET repos/{REPOSITORY}/pulls?state=open&head={OWNER}:{head}&base=main"
        )
        ref_url = f"GET repos/{REPOSITORY}/git/ref/heads/{head}"
        create = f"POST repos/{REPOSITORY}/pulls"
        good_ref = {ref_url: {"object": {"sha": SHA}}}
        cases = [
            ("create", {list_url: [], **good_ref, create: pr(5)}, True),
            (
                "branch moved",
                {list_url: [], ref_url: {"object": {"sha": OTHER}}},
                False,
            ),
            (
                "created at other commit",
                {list_url: [], **good_ref, create: pr(5, OTHER)},
                False,
            ),
            ("already open", {list_url: [pr(5)]}, True),
            ("already open at other commit", {list_url: [pr(5, OTHER)]}, False),
            (
                "already open, other head repository",
                {list_url: [pr(5, repo="someone/agenta")]},
                False,
            ),
            ("already open on another base", {list_url: [pr(5, base="other")]}, False),
            (
                "already open by another account",
                {list_url: [pr(5, user="someone")]},
                False,
            ),
            (
                "already open by a user account with the App name",
                {list_url: [pr(5, user_type="User")]},
                False,
            ),
        ]
        for label, fixtures, should_pass in cases:
            with self.subTest(case=label):
                code, out, calls = self.run_gh_step(
                    W01, name, fixtures, {"NEW_VERSION": "0.134.0"}
                )
                self.assertEqual(code == 0, should_pass, out)
                writes = self.writes(calls)
                not_closed = (
                    "branch moved",
                    "already open by another account",
                    "already open by a user account with the App name",
                )
                if label in ("already open", *not_closed):
                    self.assertEqual(writes, [])
                if not should_pass and label not in not_closed:
                    self.assertEqual(
                        writes[-1],
                        ("PATCH", f"repos/{REPOSITORY}/pulls/5", "closed"),
                        writes,
                    )


def stub_bin(root, git_script):
    """A folder with a git stand-in for PATH. Returns the folder."""
    folder = Path(root, "bin")
    folder.mkdir()
    (folder / "git").write_text(git_script)
    (folder / "git").chmod(0o755)
    return str(folder)


class ReleaseBranchPush(unittest.TestCase):
    """01 never overwrites a release branch."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log = Path(self.tmp.name, "log")
        self.bin = stub_bin(
            self.tmp.name,
            '#!/bin/sh\necho "$@" >> "$GIT_LOG"\nexit "${GIT_EXIT:-0}"\n',
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_refuse_existing_branch(self):
        name = "Refuse an existing release branch"
        # ls-remote --exit-code: 0 means the branch exists, 2 means it does not.
        for exit_code, should_pass in (("0", False), ("2", True), ("128", False)):
            with self.subTest(ls_remote_exit=exit_code):
                code, out = run_step(
                    W01,
                    "bump-version",
                    name,
                    {
                        "NEW_VERSION": "0.134.0",
                        "REPOSITORY": REPOSITORY,
                        "GIT_LOG": str(self.log),
                        "GIT_EXIT": exit_code,
                    },
                    path=self.bin,
                )
                self.assertEqual(code == 0, should_pass, out)
                if exit_code == "0":
                    self.assertIn("already exists", out)
                if exit_code == "128":
                    self.assertIn("Could not check", out)

    def test_failed_push_checks_remote_commit(self):
        Path(self.bin, "git").write_text(
            "#!/bin/sh\n"
            'case " $* " in\n'
            '  *" push "*) exit 128 ;;\n'
            '  *" rev-parse HEAD "*) echo "$LOCAL_SHA" ;;\n'
            '  *" ls-remote "*) [ -n "$REMOTE_SHA" ] || exit 2\n'
            '    printf "%s\\trefs/heads/release/v0.134.0\\n" "$REMOTE_SHA" ;;\n'
            "  *) exit 2 ;;\n"
            "esac\n"
        )
        for remote_sha in (SHA, OTHER, ""):
            with self.subTest(remote_sha=remote_sha):
                code, out = run_step(
                    W01,
                    "bump-version",
                    "Push the release branch",
                    {
                        "NEW_VERSION": "0.134.0",
                        "REPOSITORY": REPOSITORY,
                        "GH_TOKEN": "x",
                        "LOCAL_SHA": SHA,
                        "REMOTE_SHA": remote_sha,
                    },
                    path=self.bin,
                )
                self.assertEqual(code == 0, remote_sha == SHA, out)

    def test_push_does_not_force(self):
        code, out = run_step(
            W01,
            "bump-version",
            "Push the release branch",
            {
                "NEW_VERSION": "0.134.0",
                "REPOSITORY": REPOSITORY,
                "GH_TOKEN": "x",
                "GIT_LOG": str(self.log),
            },
            path=self.bin,
        )
        self.assertEqual(code, 0, out)
        args = self.log.read_text().split()
        self.assertIn("push", args)
        self.assertEqual(
            [a for a in args if a.startswith(("--force", "-f", "+"))],
            ["--force-with-lease=refs/heads/release/v0.134.0:"],
            args,
        )
        self.assertEqual(args[-1], "HEAD:refs/heads/release/v0.134.0")


class BranchLease(unittest.TestCase):
    """33 and 51 check open PRs and the branch lease before an update or deletion.

    A git stand-in reports the current or a stale head for ls-remote. Every other git
    call goes to the real git, and the GitHub URL points to a local bare repository.
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.real_git = shutil.which("git")
        self.remote = root / "remote.git"
        seed = root / "seed"
        (seed / "docs/docs/reference").mkdir(parents=True)
        (seed / "docs/docs/reference/openapi.json").write_text("{}\n")
        (seed / "web/packages/agenta-i18n/locales/de-DE").mkdir(parents=True)
        (seed / "web/packages/agenta-i18n/locales/de-DE/common.json").write_text("{}\n")
        git(seed, "init", "-q", "-b", "main")
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "main")
        subprocess.run(
            ["git", "clone", "-q", "--bare", str(seed), str(self.remote)],
            check=True,
            capture_output=True,
        )
        git(self.remote, "config", "uploadpack.allowAnySHA1InWant", "true")
        self.seed = seed
        self.bin = stub_bin(
            root,
            "#!/bin/sh\n"
            'for a in "$@"; do\n'
            '  if [ "$a" = ls-remote ]; then\n'
            '    printf "%s\\trefs/heads/%s\\n" "$FAKE_REMOTE_SHA" "$FAKE_HEAD"; exit 0\n'
            "  fi\n"
            "done\n"
            'echo git >> "$FAKE_GH_LOG"\n'
            f'exec {self.real_git} "$@"\n',
        )
        gh = Path(self.bin, "gh")
        gh.write_text(FAKE_GH)
        gh.chmod(0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def branch_with_two_commits(self, head):
        """Creates head with commits A then B on the remote. Returns (A, B)."""
        shas = []
        git(self.seed, "switch", "-q", "-c", head)
        for text in ("a", "b"):
            Path(self.seed, "docs/docs/reference/openapi.json").write_text(text + "\n")
            Path(
                self.seed, "web/packages/agenta-i18n/locales/de-DE/common.json"
            ).write_text('{"k": "' + text + '"}\n')
            git(self.seed, "commit", "-q", "-am", text)
            shas.append(
                subprocess.run(
                    ["git", "rev-parse", "HEAD"],
                    cwd=self.seed,
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.strip()
            )
        git(self.seed, "push", "-q", str(self.remote), f"{head}:refs/heads/{head}")
        git(self.seed, "switch", "-q", "main")
        return shas

    def remote_head(self, head):
        return subprocess.run(
            ["git", "rev-parse", f"refs/heads/{head}"],
            cwd=self.remote,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()

    def run_push(self, workflow, job, name, head, remote_sha, change, env, prs):
        fixtures = Path(self.tmp.name, "fixtures.json")
        url = f"GET repos/{REPOSITORY}/pulls?state=open&head={OWNER}:{head}"
        fixtures.write_text(json.dumps({url: prs}))
        work = Path(tempfile.mkdtemp(dir=self.tmp.name))
        subprocess.run(
            ["git", "clone", "-q", "-b", "main", str(self.remote), str(work)],
            check=True,
            capture_output=True,
        )
        if change:
            change(work)
        log = work / ".git" / "calls.log"
        code, out = run_step(
            workflow,
            job,
            name,
            {
                "GH_TOKEN": "x",
                "REPOSITORY": REPOSITORY,
                "OWNER": OWNER,
                "FAKE_GH_LOG": str(log),
                "FAKE_GH_FIXTURES": str(fixtures),
                "FAKE_REMOTE_SHA": remote_sha,
                "FAKE_HEAD": head,
                "GIT_CONFIG_COUNT": "1",
                "GIT_CONFIG_KEY_0": f"url.file://{self.remote}.insteadOf",
                "GIT_CONFIG_VALUE_0": f"https://github.com/{REPOSITORY}.git",
                **env,
            },
            cwd=str(work),
            path=self.bin,
        )
        if not prs:
            # The stale lease rejects the push. The PR check must immediately precede it.
            check, push = log.read_text().splitlines()[-2:]
            self.assertEqual(push, "git")
            self.assertIn("pulls?state=open", check)
        return code, out

    def cases(self, workflow, job, name, head, change, env):
        old, new = self.branch_with_two_commits(head)
        for path, edit in (("update", change), ("delete", None)):
            for case, sha, prs, message in (
                ("stale lease", old, [], "stale info"),
                (
                    "maintainer",
                    new,
                    [pr(5, user="maintainer", user_type="User")],
                    "Refusing",
                ),
                ("wrong account type", new, [pr(5, user_type="User")], "Refusing"),
                ("wrong base", new, [pr(5), pr(6, base="other")], "Refusing"),
            ):
                with self.subTest(workflow=workflow, path=path, case=case):
                    code, out = self.run_push(
                        workflow, job, name, head, sha, edit, env, prs
                    )
                    self.assertNotEqual(code, 0, out)
                    self.assertIn(message, out)
                    self.assertEqual(self.remote_head(head), new)

    def test_33(self):
        def change(work):
            Path(work, "docs/docs/reference/openapi.json").write_text("c\n")

        self.cases(
            W33,
            "push-docs",
            "Push the docs branch",
            "automated/update-api-docs",
            change,
            {},
        )

    def test_51(self):
        def change(work):
            Path(work, "web/packages/agenta-i18n/locales/de-DE/common.json").write_text(
                '{"k": "c"}\n'
            )

        self.cases(
            W51,
            "translate",
            "Push the translation branch",
            "i18n/translate-main",
            change,
            {"TARGET_BRANCH": "main"},
        )


class MainDidNotMove(unittest.TestCase):
    """The push job of 33 uses the patch only on the main commit it was made from."""

    def test_33(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "a").write_text("a\n")
            git(tmp, "init", "-q", "-b", "main")
            git(tmp, "add", "-A")
            git(tmp, "commit", "-q", "-m", "init")
            head = subprocess.run(
                ["git", "rev-parse", "HEAD"],
                cwd=tmp,
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            name = "Check that main did not move"
            code, out = run_step(W33, "push-docs", name, {"SOURCE_SHA": head}, cwd=tmp)
            self.assertEqual(code, 0, out)
            code, out = run_step(W33, "push-docs", name, {"SOURCE_SHA": OTHER}, cwd=tmp)
            self.assertNotEqual(code, 0, out)


class TranslateCheckout(unittest.TestCase):
    """51 refuses symbolic links where its later steps write."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def make_repo(self, name):
        repo = Path(self.tmp.name, name)
        package = repo / "web/packages/agenta-i18n"
        (package / "locales/en").mkdir(parents=True)
        (package / "scripts").mkdir()
        (package / "locales/en/common.json").write_text("{}\n")
        (package / "scripts/translate.ts").write_text("//\n")
        git(repo, "init", "-q", "-b", "main")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "init")
        return repo

    def check(self, repo):
        return run_step(W51, "translate", "Check the target checkout", {}, cwd=repo)

    def test_plain_checkout(self):
        code, out = self.check(self.make_repo("plain"))
        self.assertEqual(code, 0, out)

    def test_refused(self):
        def link_in_package(repo):
            (repo / "web/packages/agenta-i18n/locales/de-DE").symlink_to("/etc")
            git(repo, "add", "-A")

        def linked_scripts(repo):
            package = repo / "web/packages/agenta-i18n"
            os.rename(package / "scripts", package / "scripts2")
            (package / "scripts").symlink_to("scripts2")
            git(repo, "add", "-A")

        def linked_parent(repo):
            os.rename(repo / "web/packages", repo / "web/packages2")
            (repo / "web/packages").symlink_to("packages2")

        def main_scripts_exists(repo):
            (repo / ".main-scripts").mkdir()

        for change in (
            link_in_package,
            linked_scripts,
            linked_parent,
            main_scripts_exists,
        ):
            with self.subTest(change=change.__name__):
                repo = self.make_repo(change.__name__)
                change(repo)
                code, out = self.check(repo)
                self.assertNotEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
