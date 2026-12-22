"""The access log wraps the auth middleware in the real app, so a 401 answer gets a line.

Starlette runs the middleware added last first. The test reads the order of the
`app.add_middleware(...)` and `app.middleware("http")(...)` calls in entrypoints/routers.py,
without importing the app.
"""

import ast
from pathlib import Path

_ROUTERS = Path(__file__).resolve().parents[5] / "entrypoints" / "routers.py"


def _middleware_order() -> list[str]:
    """Middleware names in the order routers.py adds them: innermost first."""

    added = []
    for node in ast.walk(ast.parse(_ROUTERS.read_text())):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        # app.add_middleware(Middleware, ...)
        if (
            isinstance(func, ast.Attribute)
            and func.attr == "add_middleware"
            and isinstance(func.value, ast.Name)
            and func.value.id == "app"
            and node.args
        ):
            added.append((node.lineno, ast.unparse(node.args[0])))
        # app.middleware("http")(function)
        if (
            isinstance(func, ast.Call)
            and isinstance(func.func, ast.Attribute)
            and func.func.attr == "middleware"
            and isinstance(func.func.value, ast.Name)
            and func.func.value.id == "app"
            and node.args
        ):
            added.append((node.lineno, ast.unparse(node.args[0])))
    return [name for _, name in sorted(added)]


def test_access_log_sits_outside_auth_and_inside_the_prefix_strip():
    order = _middleware_order()

    assert "auth_middleware" in order, order
    assert "AccessLogMiddleware" in order, order
    assert "ApiPrefixStripMiddleware" in order, order
    assert (
        order.index("auth_middleware")
        < order.index("AccessLogMiddleware")
        < order.index("ApiPrefixStripMiddleware")
    ), order


def test_access_log_sits_outside_the_supertokens_middleware():
    order = _middleware_order()

    assert "get_supertokens_middleware()" in order, order
    assert order.index("get_supertokens_middleware()") < order.index(
        "AccessLogMiddleware"
    ), order
