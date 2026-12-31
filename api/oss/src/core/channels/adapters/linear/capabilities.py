from oss.src.core.channels.adapters.normalise import normalise_capabilities
from oss.src.core.channels.dtos import ChannelCapabilities

# The static declaration for an agent the user registers as their own Linear
# app. What differs from the other channels comes from Linear itself:
#   - One Linear agent session is one conversation, so it is both the space
#     and the thread. A second mention on the same issue is a new session.
#   - A posted activity cannot change. The answer is a new activity, and the
#     tools a run uses are shown as steps.
COMMAND_SIGIL = "!"
LINEAR_CAPABILITIES: dict = {
    "channel": "linear",
    "protocol": {"versions": ["0.1.0"]},
    "addressing": {"sigils": {"command": COMMAND_SIGIL}},
    "spaces": {"private": True},
    "conversation": {"units": ["thread"], "default": "thread"},
    "rendering": {
        "controls": {
            "update": False,
            "ephemeral": False,
            "indicator": "message",
            "steps": True,
            "progress_reopens": True,
            "stop_shown": True,
        },
        "buttons": {"supported": True, "max": 2},
        "text": {"format": "markdown", "max_chars": 40000},
    },
    "identity": {
        "scope": "workspace",
        "stable": True,
        "keys": {
            "connection": ["linear_organization_id", "app_user_id"],
            "space": ["linear_organization_id", "agent_session_id"],
            "thread": ["linear_organization_id", "agent_session_id"],
        },
    },
    "people": {"directory": True},
    "setup": {
        "fields": [
            {"name": "client_id", "label": "Client ID", "required": True},
            {
                "name": "client_secret",
                "label": "Client secret",
                "secret": True,
                "required": True,
            },
            {
                "name": "signing_secret",
                "label": "Webhook signing secret",
                "secret": True,
                "required": True,
            },
        ],
    },
    "commands": ["stop"],
}


def fetch_linear_capabilities() -> ChannelCapabilities:
    return normalise_capabilities(LINEAR_CAPABILITIES)
