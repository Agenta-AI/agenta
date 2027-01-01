// Every theme variable and its job. Names follow shadcn, so the kit and Tailwind read them as they are;
// an extra name (selected, border-muted, data-1) names a role, never a product entity or a component.
// The rules are in rules.json; the principles and the layout are in web/DESIGN.md.

export type ThemeMode = "light" | "dark"

export interface ColorValue {
    light: string
    dark: string
}

export interface ThemeVariable<V = string> {
    name: string
    value: V
    usage: string
}

export interface TextStyle {
    name: string
    family: "sans" | "mono"
    fontSize: string
    lineHeight: string
    fontWeight: number
    letterSpacing?: string
    usage: string
}

export const colors: ThemeVariable<ColorValue>[] = [
    {
        name: "background",
        value: {light: "#fefdfc", dark: "#0f0e0d"},
        usage: "Main content area. The ground for every text color.",
    },
    {
        name: "foreground",
        value: {light: "#1f1e1c", dark: "#eeecea"},
        usage: "Primary text and icons (≥12:1). Also the tooltip fill and the inner focus ring.",
    },
    {
        name: "muted",
        value: {light: "#f8f6f4", dark: "#151412"},
        usage: "Sidebar, the right pane, grouped blocks and Marks. Separates an area by tone, not by a border.",
    },
    {
        name: "muted-foreground",
        value: {light: "#605d59", dark: "#9a9893"},
        usage: "Secondary text: descriptions, meta, timestamps, placeholders, inactive nav, icon buttons (≥4.5:1 on every surface).",
    },
    {
        name: "sidebar-soft",
        value: {light: "#4f4e4c", dark: "#bebcba"},
        usage: "Names in the sidebar at rest: pages and sessions. 78% foreground on muted, so the open row and what needs you stand out.",
    },
    {
        name: "sidebar-soft-icon",
        value: {light: "#767472", dark: "#979694"},
        usage: "Icons in the sidebar at rest, beside a sidebar-soft name: pages and group headings. 60% foreground on muted. Never text.",
    },
    {
        name: "secondary",
        value: {light: "#1f1e1c0a", dark: "#eeecea0a"},
        usage: "Fill of quiet controls: secondary button, segmented control, chips, user chat turns. Ink at 4%, so it stays one step darker than any surface it sits on, hover included.",
    },
    {
        name: "accent",
        value: {light: "#1f1e1c0d", dark: "#eeecea0f"},
        usage: "The one hover fill: rows, nav items, menu items and ghost controls. Ink at 5% (6% in dark), so hover is one step darker than the surface under it, and fills inside the row stay visible.",
    },
    {
        name: "selected",
        value: {light: "#ebe9e6", dark: "#262422"},
        usage: "Selected row, active nav item, pressed state.",
    },
    {
        name: "popover",
        value: {light: "#fefdfc", dark: "#1c1b19"},
        usage: "Menus, popovers, dialogs, sheets, toasts. A step lighter than background in dark.",
    },
    {
        name: "overlay",
        value: {light: "rgba(15, 14, 13, 0.40)", dark: "rgba(0, 0, 0, 0.60)"},
        usage: "Dims the page behind a dialog or sheet.",
    },
    // Media: the same in both themes, because they sit on images, video and brand logos.
    {
        name: "scrim",
        value: {light: "rgba(0, 0, 0, 0.55)", dark: "rgba(0, 0, 0, 0.55)"},
        usage: "Media only: the dark film behind captions and controls on images and video.",
    },
    {
        name: "on-scrim",
        value: {light: "#ffffff", dark: "#ffffff"},
        usage: "Media only: text and icons on scrim.",
    },
    {
        name: "logo-ground",
        value: {light: "#ffffff", dark: "#ffffff"},
        usage: "Media only: the white tile behind a third-party brand logo.",
    },
    {
        name: "on-logo-ground",
        value: {light: "#1f1e1c", dark: "#1f1e1c"},
        usage: "Media only: text and lines on logo-ground, as on a page thumbnail.",
    },
    // Data: categories and chart series only (span types, file kinds, agent Marks, chart lines). Never UI state.
    {
        name: "data-1",
        value: {light: "#4f7cac", dark: "#7ea6d4"},
        usage: "Data only: first category or series.",
    },
    {
        name: "data-2",
        value: {light: "#5b8f68", dark: "#86bd93"},
        usage: "Data only: second category or series.",
    },
    {
        name: "data-3",
        value: {light: "#b07d36", dark: "#d8ad6b"},
        usage: "Data only: third category or series.",
    },
    {
        name: "data-4",
        value: {light: "#8a64a3", dark: "#b796cc"},
        usage: "Data only: fourth category or series.",
    },
    {
        name: "data-5",
        value: {light: "#b5605f", dark: "#dc9190"},
        usage: "Data only: fifth category or series.",
    },
    {
        name: "data-6",
        value: {light: "#3f8a8a", dark: "#74bcbc"},
        usage: "Data only: sixth category or series.",
    },
    {
        name: "on-data",
        value: {light: "#ffffff", dark: "#0f0e0d"},
        usage: "Data only: letters and glyphs on a data-* fill.",
    },
    // Code: syntax colors in code blocks and editors only. Comments and punctuation take muted-foreground.
    {
        name: "code-keyword",
        value: {light: "#76518f", dark: "#b796cc"},
        usage: "Code only: keywords and operators.",
    },
    {name: "code-string", value: {light: "#3b6f4d", dark: "#86bd93"}, usage: "Code only: strings."},
    {
        name: "code-number",
        value: {light: "#855711", dark: "#d8ad6b"},
        usage: "Code only: numbers and constants.",
    },
    {
        name: "code-function",
        value: {light: "#386492", dark: "#7ea6d4"},
        usage: "Code only: function, class and tag names.",
    },
    {
        name: "code-property",
        value: {light: "#2a6d6d", dark: "#74bcbc"},
        usage: "Code only: property names and keys.",
    },
    {
        name: "border",
        value: {light: "#e2e0dc", dark: "#2f2d2a"},
        usage: "Card edges, inputs and outline buttons at rest.",
    },
    {
        name: "border-muted",
        value: {light: "#ebe9e6", dark: "#242220"},
        usage: "Dividers inside a card or list.",
    },
    {
        name: "border-strong",
        value: {light: "#797773", dark: "#7c7a76"},
        usage: "Edges that carry meaning: checkbox, switch, radio, hovered input (≥3:1 on every surface).",
    },
    {
        name: "primary",
        value: {light: "#242424", dark: "#f2f25c"},
        usage: "LOCKED. The default (primary) button. Ink in light, brand yellow in dark.",
    },
    {
        name: "primary-hover",
        value: {light: "#413f3f", dark: "#e8e47e"},
        usage: "LOCKED. Primary hover.",
    },
    {
        name: "brand",
        value: {light: "#f2f25c", dark: "#d1d151"},
        usage: "LOCKED brand yellow. The one brand action, New agent on Home. Tint: brand/15.",
    },
    {
        name: "brand-hover",
        value: {light: "#e7e712", dark: "#dcdc6b"},
        usage: "LOCKED. Brand hover.",
    },
    {name: "brand-foreground", value: {light: "#242424", dark: "#141414"}, usage: "Text on brand."},
    {
        name: "link",
        value: {light: "#1c2c3d", dark: "#f2f25c"},
        usage: "LOCKED. Inline links, always underlined.",
    },
    {
        name: "ring",
        value: {light: "#797773", dark: "#7c7a76"},
        usage: "Focus. Neutral, never brand yellow: the 2px outline on a focused control (a foreground line inside it), and the 2px edge of a focused field.",
    },
    {
        name: "destructive",
        value: {light: "#b6322d", dark: "#f66d62"},
        usage: "Errors and destructive actions. Text, icons and the confirm button; tint with destructive/10.",
    },
    {
        name: "success",
        value: {light: "#007835", dark: "#37bb62"},
        usage: "Passed, done. Text and icons; tint with success/10.",
    },
    {
        name: "warning",
        value: {light: "#965802", dark: "#df8605"},
        usage: "Needs attention. Text and icons; tint with warning/10.",
    },
    {
        name: "info",
        value: {light: "#0068a5", dark: "#1fa6ff"},
        usage: "Running, informational. Text and icons; tint with info/10.",
    },
]

// shadcn slot names the kit expects; each points at a core color. Tailwind mapping only.
export const colorAliases: Record<string, string> = {
    card: "background",
    "card-foreground": "foreground",
    "primary-foreground": "background",
    "destructive-foreground": "background",
    "popover-foreground": "foreground",
    "secondary-foreground": "foreground",
    "accent-foreground": "foreground",
    "selected-foreground": "foreground",
    input: "border",
    "ring-offset": "foreground",
    sidebar: "muted",
    "sidebar-foreground": "muted-foreground",
    "sidebar-accent": "selected",
    "sidebar-accent-foreground": "foreground",
    "sidebar-border": "border-muted",
    "sidebar-ring": "ring",
}

// `--font-inter` and `--font-jetbrains-mono` hold the self-hosted next/font faces (src/features/app/AppFonts.tsx).
export const fontFamilies = {
    sans: 'var(--font-inter, "Inter"), ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    mono: 'var(--font-jetbrains-mono, "JetBrains Mono"), ui-monospace, SFMono-Regular, Menlo, monospace',
}

export const textStyles: TextStyle[] = [
    {
        name: "text-display",
        family: "sans",
        fontSize: "28px",
        lineHeight: "34px",
        fontWeight: 600,
        letterSpacing: "-0.02em",
        usage: "The Home greeting, first-run hero screens, and the title on auth and error pages. Nowhere else.",
    },
    {
        name: "text-heading",
        family: "sans",
        fontSize: "20px",
        lineHeight: "28px",
        fontWeight: 600,
        letterSpacing: "-0.015em",
        usage: "Page titles. One per page, the anchor of the alignment line.",
    },
    {
        name: "text-title",
        family: "sans",
        fontSize: "16px",
        lineHeight: "22px",
        fontWeight: 600,
        letterSpacing: "-0.01em",
        usage: "Card and dialog titles.",
    },
    {
        name: "text-body-lg",
        family: "sans",
        fontSize: "16px",
        lineHeight: "24px",
        fontWeight: 400,
        usage: "Page and session names in the sidebar below 768px. Nowhere else.",
    },
    {
        name: "text-body",
        family: "sans",
        fontSize: "14px",
        lineHeight: "22px",
        fontWeight: 400,
        usage: "Chat messages, descriptions, prose. Multi-line text.",
    },
    {
        name: "text-label",
        family: "sans",
        fontSize: "13px",
        lineHeight: "18px",
        fontWeight: 500,
        usage: "The default for controls, nav, list rows and labels. Single-line text. The kit applies it through text-btn-md and text-field-md.",
    },
    {
        name: "text-body-sm",
        family: "sans",
        fontSize: "13px",
        lineHeight: "20px",
        fontWeight: 400,
        usage: "13px text that can wrap: field and cell values, card descriptions, short secondary prose.",
    },
    {
        name: "text-detail",
        family: "sans",
        fontSize: "13px",
        lineHeight: "18px",
        fontWeight: 400,
        usage: "A detail beside or under a name: the value at the end of a row, a hint, a banner. It keeps its size on the phone scale (data-phone-scale), where names take 15px.",
    },
    {
        name: "text-subtitle",
        family: "sans",
        fontSize: "13px",
        lineHeight: "18px",
        fontWeight: 600,
        usage: "Section and panel titles inside a page or the right pane.",
    },
    {
        name: "text-metric",
        family: "sans",
        fontSize: "20px",
        lineHeight: "28px",
        fontWeight: 500,
        usage: "A number that is the point of a tile: credits, counts, scores. With tabular-nums.",
    },
    {
        name: "text-meta",
        family: "sans",
        fontSize: "12px",
        lineHeight: "16px",
        fontWeight: 450,
        usage: "Meta lines, timestamps, secondary table cells.",
    },
    {
        name: "text-caption",
        family: "sans",
        fontSize: "11px",
        lineHeight: "16px",
        fontWeight: 500,
        letterSpacing: "0.01em",
        usage: "Badges, keyboard hints, and the letter in a 16–24px Mark.",
    },
    {
        name: "text-code",
        family: "mono",
        fontSize: "13px",
        lineHeight: "20px",
        fontWeight: 400,
        usage: "Code blocks, JSON, tool calls.",
    },
    {
        name: "text-code-sm",
        family: "mono",
        fontSize: "12px",
        lineHeight: "16px",
        fontWeight: 500,
        usage: "Inline code, IDs, keys.",
    },
]

export const spacing: ThemeVariable[] = [
    {
        name: "spacing-0.5",
        value: "2px",
        usage: "Hairline offsets; the gap between dense rows (menus, sidebar, trees).",
    },
    {
        name: "spacing-1",
        value: "4px",
        usage: "The tightest gap: inside badges and xs buttons, between grouped buttons, inside menus.",
    },
    {name: "spacing-1.5", value: "6px", usage: "Gaps inside a control."},
    {name: "spacing-2", value: "8px", usage: "Gaps inside a row."},
    {
        name: "spacing-3",
        value: "12px",
        usage: "List row side padding. Gap between a label and its field group.",
    },
    {name: "spacing-4", value: "16px", usage: "Page gutter on compact windows; card padding."},
    {name: "spacing-5", value: "20px", usage: "Dialog padding."},
    {
        name: "spacing-6",
        value: "24px",
        usage: "Gap between the title row and the body; the right pane's own margins; section gap on compact.",
    },
    {
        name: "spacing-8",
        value: "32px",
        usage: "Top of every page; section gap on medium and expanded windows.",
    },
    {name: "spacing-10", value: "40px", usage: "Space above an empty state."},
    {name: "spacing-12", value: "48px", usage: "Page top padding on expanded windows."},
    {name: "spacing-16", value: "64px", usage: "Largest layout gap."},
]

export const radius: ThemeVariable[] = [
    {
        name: "radius-xs",
        value: "2px",
        usage: "Timeline nodes, skeleton bars, legend swatches and thin bars of 4–8px.",
    },
    {
        name: "radius-sm",
        value: "4px",
        usage: "Badges, kbd, chips, menu items, checkboxes, 16 and 20px Marks.",
    },
    {name: "radius-md", value: "6px", usage: "Controls, inputs, nav items, 24 and 32px Marks."},
    {
        name: "radius-lg",
        value: "8px",
        usage: "Cards, menus, popovers, banners, toasts, the 40px Mark.",
    },
    {
        name: "radius-xl",
        value: "12px",
        usage: "Dialogs and sheets. Inner parts use radius-lg (12 − 4 padding).",
    },
    {
        name: "radius-round",
        value: "9999px",
        usage: "Only for things that are round by nature: status dots, typing dots, the switch track and thumb, the radio and its dot, the slider handle.",
    },
]

// The icon weight lives in its own small module so the app shell can import it without this file.
export {iconWeight} from "./icons"

export const sizes: ThemeVariable[] = [
    {name: "control-xs", value: "24px", usage: "Controls inside inputs and dense toolbars."},
    {
        name: "control-sm",
        value: "28px",
        usage: 'Small controls: size="sm" buttons and selects, toolbar and row actions.',
    },
    {
        name: "control-md",
        value: "32px",
        usage: "The default control height: buttons, inputs and selects.",
    },
    {name: "control-lg", value: "40px", usage: "The composer and the brand action on Home."},
    {
        name: "control-md-compact",
        value: "28px",
        usage: "control-md on a compact window (below 640px): the default control steps down one size.",
    },
    {
        name: "control-lg-compact",
        value: "32px",
        usage: "control-lg on a compact window (below 640px).",
    },
    {name: "icon-xs", value: "10px", usage: "Icons inside a 16px Mark."},
    {name: "icon-sm", value: "12px", usage: "Icons in badges and xs buttons, and in a 20px Mark."},
    {name: "icon-md", value: "14px", usage: "Icons in 28px controls, and in a 24px Mark."},
    {
        name: "icon-lg",
        value: "16px",
        usage: "Icons in menu rows, list rows, tabs and 32px controls, and in a 32px Mark.",
    },
    {name: "icon-xl", value: "20px", usage: "Icons inside a 40px Mark."},
    {
        name: "mark-xs",
        value: "16px",
        usage: "Mark inside text, in nav and in menus. Radius radius-sm, icon 10.",
    },
    {
        name: "mark-sm",
        value: "20px",
        usage: "Mark in pickers and composer chips. Radius radius-sm, icon 12.",
    },
    {
        name: "mark-md",
        value: "24px",
        usage: "Mark in list rows. Radius radius-sm, icon 14, 8px to its text.",
    },
    {
        name: "mark-lg",
        value: "32px",
        usage: "Mark in two-line and table rows (row-double, 48px: Home lists, the Agents, Skills and Automations tables), the title row, dialog headers and cards. Radius radius-md, icon 16, 12px to its text.",
    },
    {name: "mark-xl", value: "40px", usage: "Mark in empty states. Radius radius-lg, icon 20."},
    {
        name: "header-h",
        value: "44px",
        usage: "The compact header: the one bar at the top of a compact window.",
    },
    {name: "sidebar-w", value: "240px", usage: "Sidebar width on medium and expanded windows."},
    {name: "sidebar-w-closed", value: "48px", usage: "Sidebar width when it is closed."},
    {
        name: "page-margin",
        value: "80px",
        usage: "Smallest margin on each side of the content column on medium and expanded windows. More room grows both margins equally.",
    },
    {
        name: "page-band",
        value: "148px",
        usage: "Not used by the agreed layout, which has a title row. To be removed with the layout work.",
    },
    {name: "popover-sm", value: "240px", usage: "Menus."},
    {name: "popover-md", value: "320px", usage: "Pickers and popovers with search."},
    {name: "popover-lg", value: "400px", usage: "Rich popovers."},
    {name: "content-sm", value: "560px", usage: "Dialogs, forms, settings."},
    {name: "content-md", value: "760px", usage: "Chat column, documents."},
    {name: "content-lg", value: "1040px", usage: "Lists and tables."},
    {
        name: "panel-side",
        value: "320px",
        usage: "The right pane: a layout slot on every page that any feature can fill (details, activity, the agent chat, a preview). One thing at a time. Its own 24px margins and alignment line.",
    },
    {name: "row-dense", value: "28px", usage: "Height of a tree row or a rail row."},
    {name: "row-single", value: "36px", usage: "Height of a one-line list row."},
    {name: "row-double", value: "48px", usage: "Height of a two-line list row (title + meta)."},
    {
        name: "dock-body",
        value: "236px",
        usage: "Height cap of a dock body on expanded windows; past it the body scrolls with a bottom fade.",
    },
    {name: "border-w", value: "1px", usage: "Every border and divider."},
    {
        name: "border-w-thin",
        value: "0.5px",
        usage: "The line around a group of rows and between its rows, and the frame of a block that stands in for a group.",
    },
    // Inter sits low in its line box. Measured from its baseline to the middle of its capitals and small letters.
    {name: "lift-meta", value: "0.2px", usage: "Moves centred 12px text up to its middle."},
    {name: "lift-label", value: "0.85px", usage: "Moves centred 13px text up to its middle."},
    {
        name: "lift-detail",
        value: "0.85px",
        usage: "The same for text-detail, which is 13px on every screen.",
    },
    {name: "lift-body", value: "0.55px", usage: "Moves centred 14px text up to its middle."},
    {name: "lift-title", value: "0.9px", usage: "Moves centred 16px text up to its middle."},
]

export const durations: ThemeVariable[] = [
    {name: "duration-fast", value: "120ms", usage: "Hover, press, toggles."},
    {name: "duration-base", value: "200ms", usage: "Menus, popovers, view swaps."},
    {name: "duration-slow", value: "320ms", usage: "Sheets, dialogs, page transitions."},
]

export const easings: ThemeVariable[] = [
    {name: "ease-out", value: "cubic-bezier(0.2, 0.8, 0.2, 1)", usage: "Things that enter."},
    {name: "ease-in", value: "cubic-bezier(0.4, 0, 1, 1)", usage: "Things that leave."},
    {
        name: "ease-in-out",
        value: "cubic-bezier(0.4, 0, 0.2, 1)",
        usage: "Things that move on screen.",
    },
]

export const breakpoints: ThemeVariable[] = [
    {
        name: "breakpoint-sm",
        value: "640px",
        usage: "From here: two-pane layouts, popovers instead of sheets.",
    },
    {name: "breakpoint-lg", value: "1024px", usage: "From here: permanent sidebar."},
]

export const zIndex: ThemeVariable[] = [
    {name: "z-sticky", value: "10", usage: "Sticky headers and composers."},
    {name: "z-modal", value: "40", usage: "Dialogs and sheets."},
    {
        name: "z-popover",
        value: "50",
        usage: "Menus, selects and popovers; above dialogs so a Select inside a Dialog opens on top. Portal them to body.",
    },
    {name: "z-toast", value: "60", usage: "Toasts."},
    {name: "z-tooltip", value: "70", usage: "Tooltips."},
]

export const shadows: ThemeVariable<{light: string; dark: string}>[] = [
    {
        name: "shadow-raised",
        value: {
            light: "0 1px 2px rgba(31, 30, 28, 0.08), 0 2px 8px -2px rgba(31, 30, 28, 0.08)",
            dark: "0 1px 2px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.05)",
        },
        usage: "A card while it is dragged.",
    },
    {
        name: "shadow-overlay",
        value: {
            light: "0 8px 24px -6px rgba(31, 30, 28, 0.16), 0 2px 6px -2px rgba(31, 30, 28, 0.10), 0 0 0 1px rgba(31, 30, 28, 0.06)",
            dark: "0 8px 24px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.07)",
        },
        usage: "Popovers, tooltips, toasts.",
    },
    {
        name: "shadow-menu",
        value: {
            light: "0 4px 12px -4px rgba(31, 30, 28, 0.08)",
            dark: "0 4px 12px -4px rgba(0, 0, 0, 0.5)",
        },
        usage: "Menus and lists that open from a control; the 1px border draws the edge.",
    },
    {
        name: "shadow-modal",
        value: {
            light: "0 24px 48px -12px rgba(31, 30, 28, 0.25), 0 0 0 1px rgba(31, 30, 28, 0.06)",
            dark: "0 24px 48px -12px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.07)",
        },
        usage: "Dialogs and sheets.",
    },
]
