"""The digest of the configuration a run executes.

The API signs it into the run credential for a revision it read itself. The service
computes it again over what it is about to run, so both sides must use this function.
"""

from hashlib import sha256
from json import dumps
from typing import Any, Dict, Optional, Union

from agenta.sdk.models.workflows import WorkflowRevisionData

# Part of the hashed text: a change of the form changes every digest.
_FORM = "agenta-run-configuration:1"

_TARGET_KEYS = tuple(
    f"{family}{level}"
    for family in ("workflow", "application", "evaluator")
    for level in ("", "_variant", "_revision")
)


def may_hold_embed(value: Any) -> bool:
    """Whether the value has the text of an embed, in any of its three forms. Plain text
    that only mentions an embed counts too."""
    text = dumps(value, default=str)
    return "@ag.embed" in text or "@{{" in text


def _reference_ids(references: Optional[Dict[str, Any]]) -> Dict[str, str]:
    ids: Dict[str, str] = {}
    for key in _TARGET_KEYS:
        reference = (references or {}).get(key)
        value = (
            reference.get("id")
            if isinstance(reference, dict)
            else getattr(reference, "id", None)
        )
        if value is not None:
            ids[key] = str(value).lower()
    return ids


def run_configuration_digest(
    *,
    revision: Union[WorkflowRevisionData, Dict[str, Any], None],
    parameters: Optional[Dict[str, Any]],
    references: Optional[Dict[str, Any]],
    run_id: Optional[str],
) -> Optional[str]:
    """The SHA-256 of the revision's content with `parameters` in place of its own, the
    ids of the workflow it belongs to, and the run id.

    The order of keys does not count. A revision field that is null equals one that is
    missing, because the revision model reads both the same way. Inside free-form values
    (the parameters) null and missing differ, and so do `1`, `1.0` and `true`: a handler
    can tell them apart. `None` when there is no run id, no revision id, or a value JSON
    cannot hold. The caller must read `None` as "no proof".
    """
    ids = _reference_ids(references)
    if (
        revision is None
        or not run_id
        or not any(key.endswith("_revision") for key in ids)
    ):
        return None
    try:
        if not isinstance(revision, WorkflowRevisionData):
            revision = WorkflowRevisionData(**revision)
        content = revision.model_dump(mode="json", exclude_none=True)
        content.pop("parameters", None)
        text = dumps(
            {
                "form": _FORM,
                "run_id": str(run_id),
                "references": ids,
                "revision": content,
                "parameters": parameters or {},
            },
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=True,
            allow_nan=False,
        )
    except (TypeError, ValueError, RecursionError):
        return None
    return sha256(text.encode("ascii")).hexdigest()
