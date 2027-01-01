/** Naming rules for the Files pane's inline create / rename (pure). */

/** Why a name cannot be used; the UI says it in words. */
export type DriveNameProblem = "empty" | "slash" | "reserved" | "long" | "taken"

/** What a file system takes. */
const MAX_NAME_BYTES = 255

/** `current` is the name being renamed: it may stay itself. */
export const validateDriveName = (
    value: string,
    siblings: readonly string[],
    current?: string,
): DriveNameProblem | null => {
    const name = value.trim()
    if (!name) return "empty"
    if (name.includes("/")) return "slash"
    if (name === "." || name === "..") return "reserved"
    if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return "long"
    if (name !== current && siblings.includes(name)) return "taken"
    return null
}

const splitExt = (name: string): [string, string] => {
    const dot = name.lastIndexOf(".")
    return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
}

/** `base` if free, else `base 2`, `base 3`… (the suffix sits before the extension). */
export const uniqueDriveName = (base: string, siblings: readonly string[]): string => {
    if (!siblings.includes(base)) return base
    const [stem, ext] = splitExt(base)
    for (let n = 2; ; n++) {
        const candidate = `${stem} ${n}${ext}`
        if (!siblings.includes(candidate)) return candidate
    }
}

/** The default name for a new entry, unique among `siblings`. */
export const newDriveName = (kind: "folder" | "file", siblings: readonly string[]): string =>
    uniqueDriveName(kind === "folder" ? "untitled folder" : "untitled.md", siblings)
