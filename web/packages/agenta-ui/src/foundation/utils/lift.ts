/**
 * Centred text, moved up to where the eye sees its middle: Inter sits low in its line box, by an
 * amount that depends only on the text size. For a one-line text beside an icon or in a control;
 * a paragraph stays as it is. `translate` changes no size.
 */
export const LIFT = {
    /** 12px */
    meta: "[translate:0_calc(-1*var(--lift-meta))]",
    /** 13px */
    label: "[translate:0_calc(-1*var(--lift-label))]",
    /** 13px, also on the phone scale, where `label` is 15px. */
    detail: "[translate:0_calc(-1*var(--lift-detail))]",
    /** 14px */
    body: "[translate:0_calc(-1*var(--lift-body))]",
    /** 16px */
    title: "[translate:0_calc(-1*var(--lift-title))]",
} as const
