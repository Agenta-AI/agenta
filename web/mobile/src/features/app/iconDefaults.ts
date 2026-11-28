import {iconStrokeAttr, iconWeight} from "@agenta/ui/design/icons"

// The Phosphor `IconContext` value for the whole app (`_app.tsx`). Every icon draws at the design
// system weight (ICON-01). One stable object, so the context never changes identity between
// renders. This value replaces Phosphor's own context default, and Phosphor has no fallback for
// `size`: without `size: "1em"` an icon with no size prop draws at 0 x 0. Color and mirrored keep
// Phosphor's defaults so the whole default stays in one place.
export const ICON_DEFAULTS = {
    color: "currentColor",
    size: "1em",
    mirrored: false,
    weight: iconWeight,
    [iconStrokeAttr]: "",
}
