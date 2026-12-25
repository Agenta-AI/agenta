/** The agent-icon palette and the colour maths the picker needs. */

/**
 * The swatch row, in order. Each entry pairs the solid colour with its hand-tuned light tint —
 * `tintFor` gets close but not to these, and the row is the one place the difference is visible
 * side by side. A colour typed into the custom field falls back to the derived tint.
 *
 * These are literals rather than palette.ts roles because they are user-chosen DATA, not theme
 * roles: the user picks "the purple one", and that choice must survive a theme retune.
 */
export const AGENT_ICON_COLORS: readonly (readonly [solid: string, tint: string])[] = [
    ["#113955", "#E5F1F9"],
    ["#475569", "#EEF1F5"],
    ["#1668DC", "#E7F0FD"],
    ["#0E7490", "#E2F1F5"],
    ["#0F766E", "#E3F2F0"],
    ["#389E0D", "#EDF7E7"],
    ["#CA8A04", "#FBF4DF"],
    ["#D61010", "#FBE7E7"],
    ["#7C3AED", "#F1EBFD"],
] as const

/** The custom-colour swatch on both apps — one gradient, so the two controls cannot drift. */
export const AGENT_ICON_CONIC =
    "conic-gradient(#d61010,#faad14,#389e0d,#0e7490,#1668dc,#7c3aed,#d61010)"

/**
 * What the picker previews when it has no value (an icon still loading). An agent's own default
 * look comes from {@link agentIconForId}, not from here.
 */
export const DEFAULT_AGENT_ICON = {icon: "robot", color: "#113955"} as const

/** The glyphs an agent can start with (catalog names). */
export const AGENT_ICON_GLYPHS = [
    "robot",
    "sparkle",
    "lightning",
    "brain",
    "code",
    "bug",
    "git-pull-request",
    "terminal-window",
    "lifebuoy",
    "chats-circle",
    "envelope-open",
    "calendar-blank",
    "books",
    "clipboard-text",
    "chart-line-up",
    "presentation-chart",
    "magnifying-glass",
    "globe",
    "handshake",
    "megaphone",
    "rocket",
    "shield",
    "database",
    "microphone",
] as const

/** The look of an agent nobody styled: a glyph and a swatch, the same for the same id everywhere. */
export const agentIconForId = (id: string): {icon: string; color: string} => {
    // FNV-1a: stable across devices and sessions, so an agent keeps its look until someone picks one.
    let hash = 0x811c9dc5
    for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193)
    hash >>>= 0
    const colors = AGENT_ICON_COLORS.length
    return {
        icon: AGENT_ICON_GLYPHS[Math.floor(hash / colors) % AGENT_ICON_GLYPHS.length],
        color: AGENT_ICON_COLORS[hash % colors][0],
    }
}

export const clamp = (n: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, n))

export const toRgb = (hex: string): [number, number, number] => {
    const raw = (hex || "").replace("#", "")
    const full =
        raw.length === 3
            ? raw
                  .split("")
                  .map((c) => c + c)
                  .join("")
            : raw.padEnd(6, "0")
    return [
        parseInt(full.slice(0, 2), 16) || 0,
        parseInt(full.slice(2, 4), 16) || 0,
        parseInt(full.slice(4, 6), 16) || 0,
    ]
}

export const hsvToHex = (h: number, s: number, v: number): string => {
    const channel = (n: number) => {
        const k = (n + h / 60) % 6
        const c = v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
        return Math.round(c * 255)
            .toString(16)
            .padStart(2, "0")
    }
    return "#" + channel(5) + channel(3) + channel(1)
}

export const hexToHsv = (hex: string): {h: number; s: number; v: number} => {
    const [r, g, b] = toRgb(hex).map((c) => c / 255)
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const delta = max - min
    let h = 0
    if (delta) {
        if (max === r) h = 60 * (((g - b) / delta) % 6)
        else if (max === g) h = 60 * ((b - r) / delta + 2)
        else h = 60 * ((r - g) / delta + 4)
    }
    return {h: (h + 360) % 360, s: max ? delta / max : 0, v: max}
}

const mix = (hex: string, target: number, amount: number): string =>
    "#" +
    toRgb(hex)
        .map((c) =>
            Math.round(c + (target - c) * amount)
                .toString(16)
                .padStart(2, "0"),
        )
        .join("")

/** A custom colour has no hand-tuned pair, so lighten it 88% toward white for the chip. */
export const tintFor = (hex: string): string => mix(hex, 255, 0.88)

/** A light tint is unreadable on a dark surface, and so is the solid colour, so dark mode lifts the
 * colour toward white. */
export const darkColorFor = (hex: string): string => mix(hex, 255, 0.45)

/** The dark tile is a translucent wash of the LIFTED colour, not the original — washing the dark
 * original leaves an invisible tile. Same construction as palette.ts TAG_SLOT, which washes its
 * dark accent (`rgba(140, 207, 255, 0.14)` under text `#8ccfff`), never the light one. */
export const darkTintFor = (hex: string): string => {
    const [r, g, b] = toRgb(darkColorFor(hex))
    return `rgba(${r}, ${g}, ${b}, 0.16)`
}

/**
 * The tint that goes with a colour. Derived, never stored: a stored tint would freeze against the
 * palette, so retuning a swatch would leave every already-saved agent on the old pair.
 */
export const tintForColor = (hex: string): string => {
    const match = AGENT_ICON_COLORS.find(([solid]) => solid.toLowerCase() === hex.toLowerCase())
    return match ? match[1] : tintFor(hex)
}

/** WCAG relative luminance, the input to a contrast ratio. */
const relativeLuminance = (hex: string): number => {
    const [r, g, b] = toRgb(hex).map((c) => {
        const s = c / 255
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrastRatio = (a: string, b: string): number => {
    const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x)
    return (high + 0.05) / (low + 0.05)
}

/** WCAG's floor for a graphical object. The glyph is an icon, not body text. */
const MIN_GLYPH_CONTRAST = 3

/**
 * The glyph ink for a colour, darkened until it clears 3:1 on its own tint. Perceived lightness
 * alone is not enough: mid-greys like `#A9A9A9` read as dark yet land at 2.16:1 on their tint.
 */
export const readableInk = (hex: string): string => {
    const tint = tintForColor(hex)
    let ink = hex
    for (let step = 0; step < 20 && contrastRatio(ink, tint) < MIN_GLYPH_CONTRAST; step++) {
        ink = mix(ink, 0, 0.1)
    }
    return ink
}

export const isHexColor = (value: string): boolean => /^#?[0-9a-f]{6}$/i.test(value.trim())

export const normalizeHex = (value: string): string => {
    const trimmed = value.trim()
    return trimmed.startsWith("#") ? trimmed : `#${trimmed}`
}
