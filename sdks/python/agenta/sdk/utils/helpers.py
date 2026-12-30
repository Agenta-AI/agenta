import os
import importlib.metadata
import re
from typing import Dict, Optional, Tuple
from urllib.parse import urlsplit, urlunsplit


def get_current_version():
    """Returns the current version of Agenta's SDK."""

    version = importlib.metadata.version("agenta")
    return version


def parse_url(url: str) -> str:
    """
    Parses and potentially rewrites a URL based on the environment and Docker network mode.

    Args:
        url (str): The original URL to parse and potentially rewrite.

    Returns:
        str: The parsed or rewritten URL suitable for the current environment and Docker network mode.
    """

    url = url.rstrip("/")
    if "://" not in url:
        url = f"http://{url}"

    # Compare the parsed host: a substring check would also match 127.0.0.10.
    hostname = urlsplit(url).hostname
    if hostname not in {"localhost", "127.0.0.1", "0.0.0.0"}:
        return url

    # Replace only the host, not the same text in the user info or the path.
    rewritten = re.sub(
        rf"(://(?:[^/?#]*@)?){re.escape(hostname)}",
        r"\1host.docker.internal",
        url,
        count=1,
        flags=re.IGNORECASE,
    )

    docker_network_mode = os.getenv("DOCKER_NETWORK_MODE")

    if docker_network_mode and docker_network_mode.lower() == "bridge":
        return rewritten

    if (
        not docker_network_mode
        or (docker_network_mode and docker_network_mode.lower()) == "host"
    ):
        return url

    return url


_DEFAULT_PORTS = {"http": 80, "https": 443}


def url_origin(url: Optional[str]) -> Optional[Tuple[str, str, Optional[int]]]:
    """``(scheme, host, port)`` of ``url``, with the default port filled in, or ``None`` when
    it has no host or cannot be read. User info does not count: a caller that must refuse it
    checks for it."""
    try:
        parts = urlsplit(url or "")
        port = parts.port
    except ValueError:
        return None
    if not parts.hostname:
        return None
    scheme = parts.scheme.lower()
    return scheme, parts.hostname.lower(), port or _DEFAULT_PORTS.get(scheme)


def api_internal_url() -> Optional[str]:
    """``AGENTA_API_INTERNAL_URL``, or ``None`` when it is unset or blank."""
    return (os.getenv("AGENTA_API_INTERNAL_URL") or "").strip() or None


def strip_trailing_api_segment(url: str) -> str:
    """Strip a trailing ``/api`` PATH segment from a URL.

    Unlike a plain string ``replace("/api", "")``, this only removes ``/api``
    when it is a trailing path segment, so it never corrupts a host literally
    named ``api`` (e.g. ``http://api:8000/api`` -> ``http://api:8000``, not
    ``http://:8000``).

    Query string and fragment are deliberately DROPPED (not preserved): callers
    use the result as a plain string-concatenation base (e.g.
    ``f"{host}/api/otlp/v1/traces"``), not as a proper URL-join target. If a
    query were preserved here, an appended path would be swallowed into the
    query string instead of becoming a real path segment.
    """
    parts = urlsplit(url)
    path = parts.path.rstrip("/").removesuffix("/api")
    return urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def strip_query_and_fragment(url: str) -> str:
    """Drop any query string and fragment from a URL, keeping the path intact.

    Callers use the result as a plain string-concatenation base (e.g.
    ``f"{api_url}/projects/current"``), not as a proper URL-join target. If a
    query were preserved here, an appended path would be swallowed into the
    query string instead of becoming a real path segment. Unlike
    ``strip_trailing_api_segment``, the path (including a trailing ``/api``
    segment) is kept unchanged.
    """
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, parts.path.rstrip("/"), "", ""))


_PLACEHOLDER_RE = re.compile(r"\{\{\s*(.*?)\s*\}\}")


def apply_replacements_with_tracking(
    template: str, replacements: Dict[str, str]
) -> Tuple[str, set]:
    """
    Replace {{ expr }} and track which placeholders were successfully replaced.
    Returns (result, successfully_replaced_set).

    """
    successfully_replaced: set = set()

    def _repl(m: re.Match) -> str:
        expr = m.group(1).strip()
        if expr in replacements:
            successfully_replaced.add(expr)
            return replacements[expr]
        return m.group(0)

    result = _PLACEHOLDER_RE.sub(_repl, template)
    return result, successfully_replaced
