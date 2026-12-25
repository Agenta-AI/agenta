import subprocess
import sys

from agenta.sdk.utils.assets import get_model_metadata
from agenta.sdk.utils.types import CATALOG_TYPES, MCField
from pydantic import BaseModel


def test_importing_agenta_does_not_import_litellm():
    # Importing litellm downloads its model price table; the SDK must defer that to first use.
    code = (
        "import sys\n"
        "import agenta\n"
        "from agenta.sdk.utils.types import CATALOG_TYPES\n"
        "assert 'model' in CATALOG_TYPES\n"
        "assert 'litellm' not in sys.modules, 'litellm imported at module import'\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


def test_model_catalog_entry_carries_the_model_metadata():
    entry = CATALOG_TYPES["model"]

    assert entry["x-ag-type"] == "grouped_choice"
    assert entry["x-ag-metadata"] == get_model_metadata()
    assert "model" in dict(CATALOG_TYPES.items())


def test_mcfield_adds_the_model_metadata_to_the_schema():
    class Config(BaseModel):
        model: str = MCField(default="gpt-4o", choices={"openai": ["gpt-4o"]})

    schema = Config.model_json_schema()["properties"]["model"]

    assert schema["choices"] == {"openai": ["gpt-4o"]}
    assert schema["x-ag-type"] == "grouped_choice"
    assert schema["x-ag-metadata"] == get_model_metadata()


def test_model_metadata_is_still_importable_from_the_utils_package():
    from agenta.sdk.utils import model_metadata

    assert model_metadata == get_model_metadata()
