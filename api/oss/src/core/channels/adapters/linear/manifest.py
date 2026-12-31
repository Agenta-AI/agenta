"""The manifest that fills Linear's "create app" form, and the link to it.
Linear's schema: https://linear.app/.well-known/oauth-app-manifest.schema.json"""

import ipaddress
import json
import re
from typing import Any, Dict, Optional
from urllib.parse import quote, urlsplit

from oss.src.core.channels.dtos import ChannelSetupDoc, ChannelSetupIdentity

_CREATE_APP_URL = "https://linear.app/settings/api/applications/new"
_HOME_URL = "https://agenta.ai"
_ICON_URL = "https://agenta.ai/android-chrome-512x512.png"

_NAME_MIN = 2
_NAME_MAX = 80
_DESCRIPTION_MAX = 1000
_DEFAULT_NAME = "Agenta agent"

_URL = re.compile(r"https?://\S*", re.IGNORECASE)


def linear_app_name(name: Optional[str]) -> str:
    """Linear refuses a name that has a URL, or the letters "linear" in any
    word."""

    words = _URL.sub(" ", name or "").split()
    kept = " ".join(word for word in words if "linear" not in word.lower())
    kept = kept[:_NAME_MAX].strip()
    return kept if len(kept) >= _NAME_MIN else _DEFAULT_NAME


def _publicly_reachable(url: str) -> bool:
    """Whether Linear can accept this webhook address. Only a loopback host is
    recognised: Linear's own form refuses the other private ones."""

    parsed = urlsplit(url)
    host = (parsed.hostname or "").rstrip(".")
    if parsed.scheme != "https" or not host:
        return False
    if host == "localhost" or host.endswith(".localhost"):
        return False
    try:
        return not ipaddress.ip_address(host).is_loopback
    except ValueError:
        return True


def build_setup_document(
    *, request_url: str, identity: Optional[ChannelSetupIdentity] = None
) -> ChannelSetupDoc:
    """The manifest and, when Linear can reach `request_url`, the link that
    opens Linear's form with it. It holds no secret and no Agenta id, so the
    owner can send the link to a Linear admin."""

    identity = identity or ChannelSetupIdentity()
    display: Dict[str, Any] = {"iconUrl": _ICON_URL}
    description = " ".join((identity.description or "").split())
    description = description[:_DESCRIPTION_MAX].strip()
    if description:
        display["description"] = description
    manifest = {
        "schemaVersion": "1.0.0",
        "display": display,
        "developer": {"name": "Agenta"},
        "oauth": {
            "client_name": linear_app_name(identity.name),
            "client_uri": _HOME_URL,
            # Linear requires a redirect address and `authorization_code`.
            # Agenta uses only the client credentials.
            "redirect_uris": [_HOME_URL],
            "grant_types": ["authorization_code", "client_credentials"],
        },
        "webhook": {"url": request_url, "resourceTypes": ["AgentSessionEvent"]},
    }
    link = None
    if _publicly_reachable(request_url):
        compact = json.dumps(manifest, separators=(",", ":"))
        link = f"{_CREATE_APP_URL}?manifest={quote(compact, safe='')}"
    return ChannelSetupDoc(
        format="json",
        content=json.dumps(manifest, indent=2),
        filename="agenta-linear-manifest.json",
        link=link,
    )
