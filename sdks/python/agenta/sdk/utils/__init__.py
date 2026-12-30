from agenta.sdk.utils.assets import *  # noqa: F401, F403
from agenta.sdk.utils.types import *  # noqa: F401, F403


def __getattr__(name):
    # `model_metadata` is built on first use (it imports litellm), so the star import above
    # does not pick it up. Forward it lazily to keep `from agenta.sdk.utils import
    # model_metadata` working without building it at import.
    if name == "model_metadata":
        from agenta.sdk.utils import assets  # pylint: disable=import-outside-toplevel

        return assets.model_metadata
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
