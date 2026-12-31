"""
Unit tests for the RestrictedRunner (opt-in in-process custom-code evaluator
runner) and the runner registry.

The RestrictedRunner executes evaluator code in-process via RestrictedPython.
It is not an isolation boundary; Daytona is used when untrusted users can author
evaluators. These tests assert two things:

1. Functionality — normal evaluators run and the v1/v2 interfaces both work,
   allowlisted pure-stdlib imports (e.g. math, json, re, collections) are
   available.
2. Security — host-reaching imports, module-object attribute traversal, and
   attribute-gadget escapes are blocked (they raise instead of executing).

The runner re-raises any failure as one of SyntaxError / ImportError / KeyError /
RuntimeError, so "blocked" is asserted against that union rather than a single
type (RestrictedPython rejects some escapes at compile time and others at run
time, and we want the test to hold regardless of which path fires).
"""

import pytest

from agenta.sdk.engines.running.runners import registry
from agenta.sdk.engines.running.runners.local import LocalRunner
from agenta.sdk.engines.running.runners.registry import get_runner
from agenta.sdk.engines.running.runners.restricted import (
    RestrictedRunner,
    _build_restricted_globals,
    _guarded_getattr,
)


# Errors that all count as "the sandbox blocked this".
BLOCKED = (SyntaxError, ImportError, RuntimeError, NameError, AttributeError, KeyError)


def v1(body: str) -> str:
    """Wrap a one-liner body in a legacy v1 evaluate() function."""
    return f"def evaluate(app_params, inputs, output, correct_answer):\n    {body}\n"


def v2(body: str) -> str:
    """Wrap a one-liner body in a v2 evaluate() function."""
    return f"def evaluate(inputs, output, trace):\n    {body}\n"


def run_v2(runner, code, *, inputs=None, output="", trace=None):
    return runner.run(
        code, {}, inputs or {}, output, None, "python", None, version="2", trace=trace
    )


def run_v1(runner, code, *, inputs=None, output="", correct_answer=None):
    return runner.run(
        code, {}, inputs or {}, output, correct_answer, "python", None, version="1"
    )


# ---------------------------------------------------------------------------
# 1. Functionality
# ---------------------------------------------------------------------------


class TestRestrictedRunnerFunctionality:
    def setup_method(self):
        self.runner = RestrictedRunner()

    def test_v2_returns_float(self):
        assert run_v2(self.runner, v2("return 0.5")) == 0.5

    def test_v1_returns_float(self):
        assert run_v1(self.runner, v1("return 1.0")) == 1.0

    def test_int_coerced_to_float(self):
        assert run_v2(self.runner, v2("return 1")) == 1.0

    def test_bool_coerced_to_float(self):
        assert run_v2(self.runner, v2("return True")) == 1.0

    def test_inputs_accessible(self):
        code = v2("return 1.0 if inputs.get('x') == 'hi' else 0.0")
        assert run_v2(self.runner, code, inputs={"x": "hi"}) == 1.0

    def test_output_and_builtins_accessible(self):
        code = v2("return float(len(output)) / 10.0")
        assert run_v2(self.runner, code, output="abcde") == 0.5

    def test_trace_accessible(self):
        code = v2("return 1.0 if (trace or {}).get('latency') == 42 else 0.0")
        assert run_v2(self.runner, code, trace={"latency": 42}) == 1.0

    def test_allowed_import_math(self):
        code = (
            "import math\n"
            "def evaluate(inputs, output, trace):\n"
            "    return math.sqrt(0.25)\n"
        )
        assert run_v2(self.runner, code) == 0.5

    def test_allowed_import_json(self):
        code = (
            "import json\n"
            "def evaluate(inputs, output, trace):\n"
            "    return float(json.loads('1'))\n"
        )
        assert run_v2(self.runner, code) == 1.0

    def test_allowed_modules_legitimate_uses(self):
        code = (
            "import math\n"
            "import json\n"
            "import re\n"
            "import random\n"
            "import string\n"
            "import collections\n"
            "import itertools\n"
            "import functools\n"
            "def evaluate(inputs, output, trace):\n"
            "    parsed = json.loads(output)\n"
            "    matched = re.compile(r'^[a-z]+$').match(parsed['word'])\n"
            "    counts = collections.Counter(parsed['word'])\n"
            "    grouped = collections.defaultdict(list)\n"
            "    grouped['a'].append(counts['a'])\n"
            "    chained = list(itertools.islice(itertools.chain([1, 2], [3, 4]), 3))\n"
            "    total = functools.reduce(lambda a, b: a + b, chained)\n"
            "    rng = random.Random(42)\n"
            "    picked = rng.randint(1, 1)\n"
            "    tpl = string.Template('$k').substitute(k='ok')\n"
            "    ok = (\n"
            "        matched is not None\n"
            "        and grouped['a'] == [3]\n"
            "        and grouped['missing'] == []\n"
            "        and total == 6\n"
            "        and picked == 1\n"
            "        and tpl == 'ok'\n"
            "        and math.isclose(math.sqrt(4.0), 2.0)\n"
            "        and 'a' in string.ascii_lowercase\n"
            "    )\n"
            "    return 1.0 if ok else 0.0\n"
        )
        assert run_v2(self.runner, code, output='{"word": "abaca"}') == 1.0

    def test_from_import_allowed_functions_and_classes(self):
        code = (
            "from math import sqrt\n"
            "from json import loads, dumps\n"
            "from re import compile as re_compile\n"
            "from collections import Counter, defaultdict\n"
            "from itertools import chain\n"
            "from functools import reduce\n"
            "def evaluate(inputs, output, trace):\n"
            "    data = loads(dumps({'vals': [1, 2, 3]}))\n"
            "    c = Counter(chain(data['vals'], [3]))\n"
            "    d = defaultdict(int, {'sum': reduce(lambda a, b: a + b, data['vals'])})\n"
            "    ok = (\n"
            "        sqrt(9.0) == 3.0\n"
            "        and c[3] == 2\n"
            "        and d['sum'] == 6\n"
            "        and d['missing'] == 0\n"
            "        and re_compile(r'\\d+').match('42') is not None\n"
            "    )\n"
            "    return 1.0 if ok else 0.0\n"
        )
        assert run_v2(self.runner, code) == 1.0

    def test_non_python_runtime_rejected(self):
        with pytest.raises(ValueError):
            self.runner.run(
                v2("return 1.0"),
                {},
                {},
                "",
                None,
                "javascript",
                None,
                version="2",
                trace={},
            )

    def test_missing_evaluate_raises(self):
        code = "def not_evaluate(inputs, output, trace):\n    return 1.0\n"
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)


# ---------------------------------------------------------------------------
# 2. Security — escapes must be blocked
# ---------------------------------------------------------------------------


class TestRestrictedRunnerSecurity:
    def setup_method(self):
        self.runner = RestrictedRunner()

    def test_blocks_import_os(self):
        code = (
            "import os\n"
            "def evaluate(inputs, output, trace):\n"
            "    os.system('echo pwned')\n"
            "    return 1.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_import_subprocess(self):
        code = (
            "import subprocess\ndef evaluate(inputs, output, trace):\n    return 1.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_import_httpx_no_network(self):
        # httpx is deliberately excluded: no outbound network from the sandbox.
        code = "import httpx\ndef evaluate(inputs, output, trace):\n    return 1.0\n"
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_dunder_import_call(self):
        code = v2("return __import__('os').system('echo pwned')")
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_open_builtin(self):
        code = v2("return float(open('/etc/passwd').read()[:0] == '')")
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_class_gadget_escape(self):
        # The classic RestrictedPython escape: reach a host module via the object
        # graph. Blocked because dunder attribute access is denied.
        code = v2("return float(len(().__class__.__bases__[0].__subclasses__()) > 0)")
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_eval_builtin(self):
        code = v2("return float(eval('1+1'))")
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_module_traversal_re_enum_sys(self):
        code = (
            "import re\n"
            "def evaluate(inputs, output, trace):\n"
            "    pid = re.enum.sys.modules['os'].getpid()\n"
            "    return 1.0 if pid > 0 else 0.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_module_traversal_json_codecs_sys(self):
        code = (
            "import json\n"
            "def evaluate(inputs, output, trace):\n"
            "    pid = json.codecs.sys.modules['os'].getpid()\n"
            "    return 1.0 if pid > 0 else 0.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_blocks_module_traversal_collections_abc_sys(self):
        code = (
            "import collections\n"
            "def evaluate(inputs, output, trace):\n"
            "    pid = collections.abc.sys.modules['os'].getpid()\n"
            "    return 1.0 if pid > 0 else 0.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    @pytest.mark.parametrize(
        "import_stmt",
        [
            "from re import enum",
            "from json import codecs",
            "from collections import abc",
            "from json import decoder",
            "from json import encoder",
            "from json import scanner",
            "from re import copyreg",
            "from re import functools",
        ],
    )
    def test_blocks_from_import_module_attributes(self, import_stmt):
        code = f"{import_stmt}\ndef evaluate(inputs, output, trace):\n    return 1.0\n"
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    @pytest.mark.parametrize(
        "import_stmt",
        [
            "from collections.abc import sys",
            "import collections.abc as abc",
            "from json.tool import sys",
            "from json import tool",
            "from string import Formatter",
        ],
    )
    def test_blocks_dotted_and_restricted_from_imports(self, import_stmt):
        code = f"{import_stmt}\ndef evaluate(inputs, output, trace):\n    return 1.0\n"
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    @pytest.mark.parametrize(
        "expr",
        [
            "getattr(re, 'enum')",
            "vars(re)",
            "dir(re)",
            "re.__dict__",
        ],
    )
    def test_blocks_introspection_routes_to_modules(self, expr):
        code = (
            "import re\n"
            "def evaluate(inputs, output, trace):\n"
            f"    _ = {expr}\n"
            "    return 1.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_guarded_getattr_allows_data_attributes_with_module_names(self):
        code = (
            "from collections import namedtuple\n"
            "Row = namedtuple('Row', ['os', 'sys'])\n"
            "def evaluate(inputs, output, trace):\n"
            "    row = Row('linux', 'x')\n"
            "    return 1.0 if row.os == 'linux' and row.sys == 'x' else 0.0\n"
        )
        assert run_v2(self.runner, code) == 1.0

    def test_submodule_attribute_access_is_blocked(self):
        # Known trade-off: submodules are module objects, so `collections.abc`
        # is refused too. Use the top-level names (`json.JSONDecodeError`) or
        # builtin types (`dict`, `list`) instead.
        code = (
            "import collections\n"
            "def evaluate(inputs, output, trace):\n"
            "    return 1.0 if isinstance({}, collections.abc.Mapping) else 0.0\n"
        )
        with pytest.raises(BLOCKED):
            run_v2(self.runner, code)

    def test_restricted_builtins_hide_unguarded_introspection(self):
        env = _build_restricted_globals()
        builtins = env["__builtins__"]
        assert env["_getattr_"] is _guarded_getattr
        assert builtins["_getattr_"] is _guarded_getattr
        for forbidden in ("getattr", "vars", "dir", "globals", "locals"):
            assert forbidden not in builtins


# ---------------------------------------------------------------------------
# 3. Registry selection
# ---------------------------------------------------------------------------


class TestGetRunner:
    def _clear(self, monkeypatch):
        monkeypatch.delenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", raising=False)
        monkeypatch.delenv("AGENTA_SERVICES_SANDBOX_RUNNER", raising=False)

    def test_default_is_local(self, monkeypatch):
        self._clear(monkeypatch)
        assert isinstance(get_runner(), LocalRunner)

    def test_explicit_restricted(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "restricted")
        assert isinstance(get_runner(), RestrictedRunner)

    def test_local_opt_in(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "local")
        assert isinstance(get_runner(), LocalRunner)

    def test_legacy_var_still_works(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_SANDBOX_RUNNER", "local")
        assert isinstance(get_runner(), LocalRunner)

    def test_canonical_overrides_legacy(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "restricted")
        monkeypatch.setenv("AGENTA_SERVICES_SANDBOX_RUNNER", "local")
        assert isinstance(get_runner(), RestrictedRunner)

    def test_unknown_value_raises(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "nope")
        with pytest.raises(ValueError):
            get_runner()

    def test_daytona_import_error_does_not_recommend_restricted(self, monkeypatch):
        self._clear(monkeypatch)
        monkeypatch.setenv("AGENTA_SERVICES_CODE_SANDBOX_RUNNER", "daytona")

        def _missing_daytona():
            raise ImportError("No module named 'daytona'")

        monkeypatch.setattr(registry, "_get_daytona_runner", _missing_daytona)

        with pytest.raises(ValueError) as exc_info:
            get_runner()

        msg = str(exc_info.value)
        assert "daytona" in msg.lower()
        assert "not isolation boundaries" in msg
        assert "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=restricted" not in msg
