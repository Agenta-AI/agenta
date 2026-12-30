"""The private port steps of preview-clone-create.sh against a fake Railway."""

import json
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
from http.server import HTTPServer
from pathlib import Path

from test_preview_supertokens_key import (
    CLONE,
    SCRIPT,
    SERVICES,
    TEMPLATE,
    FakeRailway,
)

RUN = """
script="$1" services="$2"
set --
source "$script"
PROJECT_ID=project TEMPLATE_ENV_ID=env-template CLONE_ENV_ID=env-clone
CLONE_SERVICES_JSON="$services"
load_pending_restarts
apply_ci_crypt_key
empty_former_auth_key
apply_ci_runtime_key
apply_supertokens_core_key
apply_ci_private_port_keys
apply_ci_telemetry_project
apply_ci_license_key
apply_template_api_start_command
remove_unread_cron_vars
printf 'FORCED=%s\\n' "$FORCE_DEPLOY_SERVICES"
[ "$STOP_BEFORE_DEPLOY" = true ] || store_pending_restarts none
"""
# railway_call stands for the Railway CLI; remove_required_vars has its own test in
# hosting/kubernetes/helm/tests/test_services_env.py.
CONFIGURE = """
source "$1"
RAILWAY_PROJECT_ID=project RAILWAY_ENVIRONMENT_ID=env-clone
_service_id_with_retry() { printf '%s' "$1"; }
railway_call() { printf '%s' "$CRON"; }
remove_required_vars() { shift; printf '%s\\n' "$@"; }
set_vars api "AGENTA_ADMIN_KEY=$KEY" A=1
remove_unread_cron_vars
"""
APPLY_MISSING_VARS = """
source "$1/lib-graphql.sh"
DEFINITION="$1/template.json" PROJECT_ID=project ENV_ID=env-clone
DESIRED="$(jq -c .services "$DEFINITION")"
declare -A SECRET_CACHE=() LIVE_VARS=() LIVE_SID=([api]=api)
DRIFT_FILE="$TMPDIR/drift"
for name in AGENTA_ADMIN_KEY AGENTA_STORE_JWT_PRIVATE_KEY AGENTA_API_PRIVATE_PORT; do
    printf 'DRIFT var-missing service=api name=%s\\n' "$name" >>"$DRIFT_FILE"
done
apply_missing_vars api
"""
# set_vars stores through the API, so the list that the CLI prints comes from there too.
EMPTY_FORMER_KEY = """
source "$1"
RAILWAY_PROJECT_ID=project RAILWAY_ENVIRONMENT_ID=env-clone
_service_id_with_retry() { printf '%s' "$1"; }
railway_call() {
    [ "$1 $2" = "variable list" ] || { echo "CALLED $*"; return 1; }
    [ "$5" != "$UNREADABLE" ] || return 1
    _railway_graphql "$(jq -nc --arg s "$5" \\
        '{query: "variables(", variables: {e: "env-clone", s: $s}}')" \\
        | jq -r '.data.variables | to_entries[]
            | if .value == null then "# \\(.key) is sealed; its value cannot be read"
              else "\\(.key)=\\(.value)" end'
}
empty_former_auth_key
"""
# Every command that the script starts writes its arguments to $ARGUMENTS first. PATH
# holds nothing else, so a command that is not listed here fails the test.
SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin"
COMMANDS = (
    "cat",
    "curl",
    "dirname",
    "grep",
    "head",
    "jq",
    "mktemp",
    "openssl",
    "rm",
    "sed",
)
RECORDER = """#!/bin/bash
printf '%s\\n' "$@" >>"$ARGUMENTS"
exec {} "$@"
"""
TOKEN = "railway-token-of-the-test"
SECRET_NAME = re.compile("KEY|TOKEN|PASSWORD|_URI")
KEYS = ("AGENTA_ADMIN_KEY", "AGENTA_MAINTENANCE_KEY")
TEST_STACK = (
    "AGENTA_TEST_STACK_ENABLED",
    "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED",
)


CI = {"RAILWAY_PREVIEW_TEST_STACK": "true", "AGENTA_ADMIN_KEY": "ci-admin-key" * 4}
STARTED_TOGETHER = {"api", "cron", "services"}
TEMPLATE_DIR = SCRIPT.parent.parent / "template"
TEMPLATE_JSON = json.loads((TEMPLATE_DIR / "template.json").read_text())
# Every name that the template gives to a service, except the settings of Railway itself.
TEMPLATE_NAMES = {
    name
    for service in TEMPLATE_JSON["services"].values()
    for name in (*service["variables"], *service.get("optionalVariables", []))
    if not name.startswith("RAILWAY_")
}
RAILWAY_TOKENS = {"RAILWAY_API_TOKEN", "RAILWAY_TOKEN"}
CRON_NAMES = set(TEMPLATE_JSON["services"]["cron"]["variables"])
CRYPT_KEY_HOLDERS = {"web-mobile", "api", "worker-queues", "worker-streams", "alembic"}


def run_recorded(code, *args, **env):
    """Run bash code. Returns the result, and the arguments of its commands + its output."""
    with tempfile.TemporaryDirectory() as tmp:
        arguments = Path(tmp) / "arguments"
        commands = Path(tmp) / "bin"
        commands.mkdir()
        for name in COMMANDS:
            command = shutil.which(name, path=SYSTEM_PATH)
            (commands / name).write_text(RECORDER.format(command))
            (commands / name).chmod(0o755)
        result = subprocess.run(
            ["/bin/bash", "-c", code, "bash", *args],
            capture_output=True,
            text=True,
            env={
                "PATH": str(commands),
                "ARGUMENTS": str(arguments),
                "TMPDIR": tmp,
                "HOME": tmp,
                "RAILWAY_API_TOKEN": TOKEN,
                **env,
            },
            timeout=120,
            check=False,
        )
        return result, arguments.read_text() + result.stdout + result.stderr


class PrivatePortTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), FakeRailway)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FakeRailway.variables = {}
        FakeRailway.start_commands = {}

    def apply(self, stop_before_deploy=False, **keys):
        """Run the steps once. Returns the services that must start again."""
        names = [*SERVICES, "web-mobile"]
        for service in CRYPT_KEY_HOLDERS:
            held = FakeRailway.variables.setdefault((CLONE, service), {})
            held.setdefault("AGENTA_WEB_URL", "https://preview.example.com")
        edges = [
            {
                "node": {
                    "serviceId": s,
                    "serviceName": s,
                    "startCommand": FakeRailway.start_commands.get((CLONE, s)),
                }
            }
            for s in names
        ]
        services = {"data": {"environment": {"serviceInstances": {"edges": edges}}}}
        result, seen = run_recorded(
            RUN,
            str(SCRIPT),
            json.dumps(services),
            PR_NUMBER="1",
            IMAGE_TAG="pr-1-abc",
            RW_GRAPHQL_URL=f"http://127.0.0.1:{self.server.server_port}/",
            RW_RETRY_MAX="1",
            STOP_BEFORE_DEPLOY=str(stop_before_deploy).lower(),
            **keys,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.output = result.stdout + result.stderr
        self.assertIn("mutation(", seen)
        secrets = {TOKEN, *(v for k, v in keys.items() if k.endswith("_KEY"))}
        for held in FakeRailway.variables.values():
            secrets |= {v for k, v in held.items() if v and SECRET_NAME.search(k)}
        self.assertGreater(len(secrets), 4)
        for secret in secrets:
            self.assertNotIn(secret, seen)
        forced = re.search(r"^FORCED=(.*)$", result.stdout, re.M).group(1)
        return set(forced.split())

    def clone(self, service):
        return FakeRailway.variables.get((CLONE, service), {})

    def assert_only_api_and_cron_hold_the_keys(self):
        self.assertEqual(
            self.clone("cron")["AGENTA_MAINTENANCE_KEY"],
            self.clone("api")["AGENTA_MAINTENANCE_KEY"],
        )
        self.assertEqual(
            self.clone("cron").keys(),
            {"AGENTA_API_PRIVATE_URL", "AGENTA_MAINTENANCE_KEY"},
        )
        for service in set(SERVICES) - {"api", "cron"}:
            self.assertFalse(set(KEYS) & self.clone(service).keys(), service)

    def test_a_run_without_the_switch_keeps_the_public_port_closed(self):
        loaded = "admin-key-of-another-stack-" * 2
        self.apply(AGENTA_ADMIN_KEY=loaded)
        self.assertNotEqual(self.clone("api")["AGENTA_ADMIN_KEY"], loaded)
        api = self.clone("api")
        for key in KEYS:
            self.assertRegex(api[key], r"^[0-9a-f]{64}$")
        self.assertNotEqual(api[KEYS[0]], api[KEYS[1]])
        self.assertEqual([api[name] for name in TEST_STACK], ["false", "false"])
        self.assert_only_api_and_cron_hold_the_keys()

    def test_the_admin_key_of_ci_opens_the_public_port(self):
        self.apply(**CI)
        api = self.clone("api")
        self.assertEqual(api["AGENTA_ADMIN_KEY"], CI["AGENTA_ADMIN_KEY"])
        self.assertEqual([api[name] for name in TEST_STACK], ["true", "true"])
        self.assert_only_api_and_cron_hold_the_keys()

    def test_an_old_template_gets_the_second_port_and_cron_keeps_only_its_settings(
        self,
    ):
        self.assertLess({"AGENTA_RUNNER_TOKEN", "DAYTONA_API_KEY"}, TEMPLATE_NAMES)
        names = TEMPLATE_NAMES | {"AGENTA_LICENSE_KEY", "MY_OWN_TOKEN"}
        FakeRailway.variables = {
            (CLONE, "cron"): {name: f"old-{name}-value" for name in names}
        }
        self.apply(
            AGENTA_CRYPT_KEY="ci-crypt-key",
            POSTHOG_API_KEY="ci-telemetry-key",
            AGENTA_PREVIEW_LICENSE_KEY="ci-license-key",
        )
        self.assert_only_api_and_cron_hold_the_keys()
        cron = self.clone("cron")
        self.assertEqual(
            cron["AGENTA_API_PRIVATE_URL"], "http://api.railway.internal:8001"
        )
        command = FakeRailway.start_commands[(CLONE, "api")]
        self.assertIn("--bind 0.0.0.0:8000 --bind 0.0.0.0:8001 ", command)

    def test_the_settings_of_railway_stay_on_cron_without_its_tokens(self):
        railway = {"RAILWAY_SERVICE_NAME": "cron", "RAILWAY_RUN_UID": "0"}
        tokens = {name: f"old-{name}-value" for name in RAILWAY_TOKENS}
        FakeRailway.variables = {(CLONE, "cron"): railway | tokens}
        self.apply()
        self.assertEqual(self.clone("cron").keys(), CRON_NAMES | railway.keys())

    def test_a_secret_with_special_characters_is_stored_unchanged(self):
        key = 'it\'s "a" $key=with\\ \n{odd} characters\u00e9'
        self.apply(**{**CI, "AGENTA_ADMIN_KEY": key})
        self.assertEqual(self.clone("api")["AGENTA_ADMIN_KEY"], key)

    def test_the_template_key_is_replaced_and_a_second_run_keeps_the_key(self):
        shared = {"AGENTA_MAINTENANCE_KEY": "t" * 64}
        FakeRailway.variables = {
            (TEMPLATE, "api"): dict(shared),
            (CLONE, "api"): dict(shared),
        }
        self.apply()
        first = self.clone("api")["AGENTA_MAINTENANCE_KEY"]
        self.assertNotEqual(first, "t" * 64)
        self.apply()
        self.assertEqual(self.clone("api")["AGENTA_MAINTENANCE_KEY"], first)
        self.assert_only_api_and_cron_hold_the_keys()

    def test_a_rerun_restarts_the_api_and_its_callers_only_after_a_change(self):
        with_the_core = {"supertokens", "worker-streams", "worker-queues"}
        self.assertEqual(self.apply(**CI), STARTED_TOGETHER | with_the_core)
        self.assertEqual(self.apply(**CI), set())

        new_key = {**CI, "AGENTA_ADMIN_KEY": "new-admin-key" * 4}
        self.assertEqual(self.apply(**new_key), STARTED_TOGETHER)
        self.assertEqual(self.apply(), STARTED_TOGETHER)  # test stack off
        self.assertEqual(self.apply(), set())

        FakeRailway.start_commands[(CLONE, "api")] = "gunicorn --bind 0.0.0.0:8000"
        self.assertEqual(self.apply(), STARTED_TOGETHER)

        FakeRailway.variables[(CLONE, "cron")]["AGENTA_MAINTENANCE_KEY"] = "old"
        self.assertEqual(self.apply(), STARTED_TOGETHER)

    def test_a_run_that_stops_before_the_deploy_leaves_its_restarts_to_the_next(self):
        first = self.apply(stop_before_deploy=True, **CI)
        self.assertLess(STARTED_TOGETHER, first)
        self.assertEqual(self.apply(**CI), first)
        self.assertEqual(self.apply(**CI), set())
        # The same after the switch goes off, and after two stopped runs.
        for _ in range(2):
            self.assertEqual(self.apply(stop_before_deploy=True), STARTED_TOGETHER)
        self.assertEqual(self.apply(), STARTED_TOGETHER)
        self.assertEqual(self.apply(), set())

    def test_a_changed_crypt_key_restarts_every_service_that_holds_it(self):
        self.apply(AGENTA_CRYPT_KEY="crypt-1")
        self.assertEqual(self.apply(AGENTA_CRYPT_KEY="crypt-1"), set())
        # services has no such key, but it must start together with the api.
        restarted = CRYPT_KEY_HOLDERS | {"services"}
        keys = {"AGENTA_CRYPT_KEY": "crypt-2"}
        self.assertEqual(self.apply(stop_before_deploy=True, **keys), restarted)
        self.assertEqual(self.apply(**keys), restarted)
        self.assertEqual(self.apply(**keys), set())
        for service in CRYPT_KEY_HOLDERS:
            self.assertLessEqual(keys.items(), self.clone(service).items())
        self.assertNotIn("AGENTA_CRYPT_KEY", self.clone("services"))

    def empty_former_key(self, unreadable=""):
        return run_recorded(
            EMPTY_FORMER_KEY,
            str(SCRIPT.parent / "configure.sh"),
            UNREADABLE=unreadable,
            RAILWAY_GRAPHQL_URL=f"http://127.0.0.1:{self.server.server_port}/",
            RAILWAY_RETRY_MAX="1",
        )

    def test_configure_empties_the_former_auth_key_without_a_deploy(self):
        holders = CRYPT_KEY_HOLDERS - {"web-mobile"}
        before = {
            (CLONE, service): {"A": "1", "AGENTA_AUTH_KEY": "former-key"}
            for service in holders
        }
        # A sealed variable has no value in the list. Here Railway stores the empty one.
        before[(CLONE, "alembic")]["AGENTA_AUTH_KEY"] = None
        FakeRailway.variables = {k: dict(v) for k, v in before.items()}
        result, seen = self.empty_former_key()
        self.assertEqual(result.returncode, 0, result.stderr)
        # No other call of the CLI, and FakeRailway refuses a write that starts a deploy.
        self.assertNotIn("CALLED", result.stdout)
        self.assertNotIn("former-key", seen)
        # web-mobile does not have the key and gets no variable.
        self.assertEqual(
            FakeRailway.variables,
            {
                (CLONE, service): {"A": "1", "AGENTA_AUTH_KEY": ""}
                for service in holders
            },
        )
        self.assertEqual(self.empty_former_key("api")[0].returncode, 1)

    def test_a_former_auth_key_that_stays_stops_the_scripts(self):
        self.addCleanup(FakeRailway.keeps.clear)
        FakeRailway.keeps.add("AGENTA_AUTH_KEY")
        # Railway keeps the old value, or the variable stays sealed.
        for value in ("former-key", None):
            FakeRailway.variables = {(CLONE, "api"): {"AGENTA_AUTH_KEY": value}}
            result, seen = self.empty_former_key()
            self.assertEqual(result.returncode, 1)
            self.assertIn("api still has a value in AGENTA_AUTH_KEY", result.stderr)
            self.assertNotIn("former-key", seen)
            with self.assertRaisesRegex(AssertionError, "api in the clone still has"):
                self.apply()

    def test_the_former_auth_key_is_empty_or_gone_on_every_service(self):
        former = {"AGENTA_AUTH_KEY": "former-key-of-the-template"}
        FakeRailway.variables = {
            (CLONE, service): dict(former) for service in {*CRYPT_KEY_HOLDERS, "cron"}
        }
        FakeRailway.deleted = []
        # A value in the shell of the run does not come back either.
        self.apply(**former)
        for service in {*SERVICES, "web-mobile"}:
            self.assertEqual(
                self.clone(service).get("AGENTA_AUTH_KEY", ""), "", service
            )
        # A delete can start a deploy of the old images; cron does not need the key.
        self.assertEqual(FakeRailway.deleted, [("cron", "AGENTA_AUTH_KEY")])

    def test_apply_stores_a_generated_secret_without_showing_it(self):
        script = (TEMPLATE_DIR / "apply.sh").read_text()
        functions = [
            f"{name}() {{"
            + script.split(f"\n{name}() {{")[1].split("\n}\n")[0]
            + "\n}\n"
            for name in (
                "die",
                "contains_word",
                "resolve_secret_into",
                "resolve_variable_value_into",
                "apply_missing_vars",
            )
        ]
        result, seen = run_recorded(
            "".join(functions) + APPLY_MISSING_VARS,
            str(TEMPLATE_DIR),
            RW_GRAPHQL_URL=f"http://127.0.0.1:{self.server.server_port}/",
            RW_RETRY_MAX="1",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        api = self.clone("api")
        self.assertEqual(api["AGENTA_API_PRIVATE_PORT"], "8001")
        self.assertRegex(api["AGENTA_ADMIN_KEY"], r"^[0-9a-f]{64}$")
        self.assertIn("PRIVATE KEY", api["AGENTA_STORE_JWT_PRIVATE_KEY"])
        self.assertIn("mutation(", seen)
        for name in ("AGENTA_ADMIN_KEY", "AGENTA_STORE_JWT_PRIVATE_KEY"):
            self.assertNotIn(api[name], seen)
        self.assertNotIn(TOKEN, seen)

    def test_a_preview_without_the_switch_drops_the_shared_admin_key(self):
        self.apply(**CI)
        self.apply()
        own = self.clone("api")["AGENTA_ADMIN_KEY"]
        self.assertRegex(own, r"^[0-9a-f]{64}$")
        self.apply()
        self.assertEqual(self.clone("api")["AGENTA_ADMIN_KEY"], own)

    def test_the_switch_without_an_admin_key_stops(self):
        with self.assertRaisesRegex(AssertionError, "needs AGENTA_ADMIN_KEY"):
            self.apply(RAILWAY_PREVIEW_TEST_STACK="true")

    def test_configure_stores_a_key_without_showing_it_and_cleans_cron(self):
        key = 'it\'s "a" $key=with\\ \n{odd} characters'
        old = TEMPLATE_NAMES - CRON_NAMES | {"AGENTA_LICENSE_KEY"} | RAILWAY_TOKENS
        names = old | CRON_NAMES | {"MY_OWN_TOKEN", "RAILWAY_SERVICE_NAME"}
        cron = {name: f"old-{name}-value" for name in names}
        result, seen = run_recorded(
            CONFIGURE,
            str(SCRIPT.parent / "configure.sh"),
            KEY=key,
            CRON=json.dumps(cron),
            RAILWAY_GRAPHQL_URL=f"http://127.0.0.1:{self.server.server_port}/",
            RAILWAY_RETRY_MAX="1",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.clone("api"), {"AGENTA_ADMIN_KEY": key, "A": "1"})
        for secret in (key, TOKEN, *cron.values()):
            self.assertNotIn(secret, seen)
        # The Railway CLI removes these; cron keeps the rest.
        self.assertEqual(set(result.stdout.split()), old)
        self.assertEqual(
            result.stderr,
            "cron has settings that the Railway template of Agenta does not know: "
            "MY_OWN_TOKEN\n"
            "cron does not need them. If one of them is a key or a password, "
            "remove it from cron in Railway.\n",
        )


if __name__ == "__main__":
    unittest.main()
