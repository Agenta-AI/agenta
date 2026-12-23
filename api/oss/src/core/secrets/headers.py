"""Masking of stored HTTP header values on user-facing reads, and the rule that keeps
them on a write. The rule lives in the SDK (`agenta.sdk.utils.header_masking`), because the
SDK runtime uses it too (traces, the inspect answer, the refusal of masks in a run's inline
configuration); this module is the API's name for it."""

from agenta.sdk.utils.header_masking import (
    MaskedHeaderValueError,
    has_masked_header_values,
    has_masked_revision_data,
    mask_header_values,
    mask_revision_data,
    mask_typed_revision_data,
    restore_data_header_values,
    restore_header_values,
    restore_revision_data,
)

__all__ = [
    "MaskedHeaderValueError",
    "has_masked_header_values",
    "has_masked_revision_data",
    "mask_header_values",
    "mask_revision_data",
    "mask_typed_revision_data",
    "restore_data_header_values",
    "restore_header_values",
    "restore_revision_data",
]
