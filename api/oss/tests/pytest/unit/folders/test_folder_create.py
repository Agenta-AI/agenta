import pytest
from pydantic import ValidationError

from oss.src.apis.fastapi.folders.models import FolderCreateRequest
from oss.src.core.folders.types import FolderCreate


def test_folder_create_requires_slug():
    with pytest.raises(ValidationError):
        FolderCreateRequest.model_validate({"folder": {"name": "No slug"}})


def test_folder_create_rejects_null_slug():
    with pytest.raises(ValidationError):
        FolderCreate.model_validate({"slug": None})


def test_folder_create_still_validates_slug_url_safety():
    with pytest.raises(ValidationError):
        FolderCreate(slug="not a slug!")


def test_folder_create_accepts_slug():
    assert FolderCreate(slug="support").slug == "support"
