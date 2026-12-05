import builtins as _py_builtins
import inspect
import types
from typing import Any, Dict, Union, Optional

from RestrictedPython import compile_restricted, safe_builtins, PrintCollector
from RestrictedPython.Eval import default_guarded_getiter, default_guarded_getitem
from RestrictedPython.Guards import (
    safer_getattr,
    guarded_iter_unpack_sequence,
    full_write_guard,
)

from agenta.sdk.engines.running.runners.base import CodeRunner, normalize_result


# Pure data/iteration builtins that RestrictedPython's safe_builtins omits but
# evaluators routinely need. All operate on data only — none reach the host or
# the class graph.
_SAFE_EXTRA_BUILTINS = (
    "dict",
    "list",
    "set",
    "frozenset",
    "min",
    "max",
    "sum",
    "enumerate",
    "map",
    "filter",
    "reversed",
    "all",
    "any",
)


# Pure-computation stdlib modules only: no filesystem, network, or process reach.
# Deliberately strict — anything that can touch the host (os, subprocess, sys,
# pathlib, socket, importlib, io, shutil, ...) or the network (httpx, urllib,
# requests, ...) is excluded. This runner is not an isolation boundary; use
# `daytona` when untrusted users can author evaluators, or `local` when
# unrestricted in-process execution is needed in trusted deployments.
#
# Because stdlib modules bind other modules on public attributes and
# RestrictedPython's default `safer_getattr` only blocks underscore-prefixed
# names, `_guarded_getattr` refuses any attribute whose value is a module
# object (and blocks `sys`, `os`, `builtins`, and `importlib` by name as
# defense in depth). `_safe_import` enforces exact top-level allowlist names
# and validates every `from ... import ...` target through `_guarded_getattr`.
#
# `typing`, `datetime`, and `statistics` remain excluded from the allowlist.
_ALLOWED_IMPORTS = frozenset(
    {
        "math",
        "json",
        "re",
        "random",
        "string",
        "collections",
        "itertools",
        "functools",
    }
)

_MISSING = object()

# Defense-in-depth attribute name blocklist for host-reaching stdlib modules.
_BLOCKED_ATTR_NAMES = frozenset(
    {
        "sys",
        "os",
        "builtins",
        "importlib",
    }
)


def _guarded_getattr(obj: Any, name: str, default: Any = _MISSING) -> Any:
    """Attribute guard wrapping RestrictedPython's ``safer_getattr``.

    Rejects host-reaching module attribute names as defense in depth, delegates
    to ``safer_getattr`` (blocking underscore-prefixed names, ``str.format*``,
    ``string.Formatter``, and ``inspect`` frame attributes), and refuses any
    attribute whose resolved value is a module object so code cannot traverse
    from an allowlisted module to non-allowlisted modules.
    """
    if isinstance(name, str) and name in _BLOCKED_ATTR_NAMES:
        raise AttributeError(
            f"Access to attribute '{name}' is not allowed in the restricted evaluator sandbox."
        )

    if default is _MISSING:
        value = safer_getattr(obj, name)
    else:
        value = safer_getattr(obj, name, default)

    if isinstance(value, types.ModuleType) or inspect.ismodule(value):
        raise AttributeError(
            f"Access to module attribute '{name}' is not allowed in the restricted evaluator sandbox."
        )

    return value


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    """Guarded ``__import__`` that only permits the pure-stdlib allowlist.

    Replaces the real ``__import__`` inside the sandbox so user evaluator code
    cannot import host-reaching modules. Relative imports (``level != 0``) and
    dotted submodule imports are rejected outright, and ``from ... import ...``
    targets are validated through ``_guarded_getattr`` so module objects and
    restricted attributes cannot be imported directly.
    """
    if level != 0 or not isinstance(name, str) or name not in _ALLOWED_IMPORTS:
        raise ImportError(
            f"Import of '{name}' is not allowed in the restricted evaluator sandbox. "
            f"Allowed modules: {', '.join(sorted(_ALLOWED_IMPORTS))}. "
            "To run unrestricted evaluator code set "
            "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=local (trusted deployments only)."
        )

    # Import only the top-level allowlisted module without passing fromlist so
    # `from pkg import submod` cannot trigger loading non-allowlisted submodules.
    module = __import__(name, globals, locals, (), level)

    if fromlist:
        for attr in fromlist:
            if not isinstance(attr, str):
                raise ImportError(
                    f"Import from '{name}' requires string attribute names."
                )
            if not hasattr(module, attr):
                raise ImportError(
                    f"Cannot import name '{attr}' from '{name}' in the restricted evaluator sandbox."
                )
            try:
                _guarded_getattr(module, attr)
            except (AttributeError, NotImplementedError, TypeError) as exc:
                raise ImportError(
                    f"Import of '{name}.{attr}' is not allowed in the restricted evaluator sandbox."
                ) from exc

    return module


def _build_restricted_globals() -> Dict[str, Any]:
    """Build the execution globals for RestrictedPython.

    Sets a guarded allowlist ``__import__`` and ``_guarded_getattr`` (wrapping
    ``safer_getattr`` to block underscore/dunder attribute access and module
    object traversal).
    """
    builtins = dict(safe_builtins)
    for name in _SAFE_EXTRA_BUILTINS:
        builtins[name] = getattr(_py_builtins, name)
    builtins["__import__"] = _safe_import
    builtins["_getattr_"] = _guarded_getattr

    return {
        "__builtins__": builtins,
        "_getattr_": _guarded_getattr,
        "_getitem_": default_guarded_getitem,
        "_getiter_": default_guarded_getiter,
        "_iter_unpack_sequence_": guarded_iter_unpack_sequence,
        "_write_": full_write_guard,
        # print() goes through PrintCollector (captured, not real stdout).
        "_print_": PrintCollector,
    }


class RestrictedRunner(CodeRunner):
    """Opt-in code runner: executes evaluator code in-process with RestrictedPython. Not an isolation boundary."""

    def run(
        self,
        code: str,
        app_params: Dict[str, Any],
        inputs: Dict[str, Any],
        output: Union[dict, str],
        correct_answer: Any,
        runtime: Optional[str] = None,
        templates: Optional[Dict[str, str]] = None,
        *,
        version: str = "1",
        trace: Optional[Dict[str, Any]] = None,
    ) -> Union[float, None]:
        """
        Execute provided Python code in a RestrictedPython sandbox.

        Args:
            code: The Python code to be executed
            app_params: The parameters of the app variant (v1 only)
            inputs: Inputs to be used during code execution
            output: The output of the app variant after being called
            correct_answer: The correct answer (or target) for comparison (v1 only)
            runtime: Runtime environment (only "python" is supported)
            templates: Wrapper templates keyed by runtime (unused for in-process runners).
            version: Evaluator interface version ("1" = legacy, "2" = new)
            trace: Full trace data (v2 only)

        Returns:
            Versions "1"/"2": float score between 0 and 1.
            Version "3": any JSON-serializable value (dict, list, str, float, bool).
        """
        # Normalize runtime: None means python
        runtime = runtime or "python"

        # The restricted sandbox runs in-process and only supports Python.
        # JavaScript and TypeScript require the Daytona runner
        # (AGENTA_SERVICES_CODE_SANDBOX_RUNNER=daytona).
        if runtime != "python":
            raise ValueError(
                f"Runtime '{runtime}' is not supported by the restricted runner. "
                "JavaScript and TypeScript evaluators require the Daytona runner. "
                "Set AGENTA_SERVICES_CODE_SANDBOX_RUNNER=daytona, or change the "
                "runtime to 'python'."
            )

        try:
            byte_code = compile_restricted(code, filename="<inline>", mode="exec")
        except SyntaxError as e:
            raise SyntaxError(f"Syntax error in provided code: {e}")

        environment = _build_restricted_globals()

        try:
            exec(byte_code, environment)

            fn = environment["evaluate"]

            if version in ("2", "3"):
                result = fn(inputs, output, trace)
            else:
                result = fn(app_params, inputs, output, correct_answer)

            return normalize_result(result, version)

        except KeyError as e:
            raise KeyError(f"Missing expected key in environment: {e}")

        except SyntaxError as e:
            raise SyntaxError(f"Syntax error in provided code: {e}")

        except Exception as e:
            raise RuntimeError(f"Error during code execution: {e}")
