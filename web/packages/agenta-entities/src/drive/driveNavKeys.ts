/**
 * The Files pane's chords, resolved from a key event (pure, so the map is testable). The list and
 * the grid own their arrows; this map holds what works wherever the focus is in the pane.
 */
export type DriveNavAction =
    /** ⌥← / ⌘[ and ⌘]: through the history. */
    | "back"
    | "forward"
    /** ⌫ / ⌘↑: one level up. */
    | "up"
    /** Esc: what is open now, one thing at a time. */
    | "close"
    /** ⌘F */
    | "search"
    /** F2 */
    | "rename"
    /** Delete */
    | "delete"
    /** ⌥M */
    | "comment"

export interface DriveNavKeyEvent {
    key: string
    /** ⌥M types "µ" on a Mac: the physical key says what was pressed. */
    code: string
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
    /** The event's target is a text field or editor, which owns its editing shortcuts. */
    editable: boolean
}

export const isEditableTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement &&
    (/^(input|textarea|select)$/i.test(target.tagName) || target.isContentEditable)

export const driveNavAction = (e: DriveNavKeyEvent): DriveNavAction | null => {
    const mod = e.metaKey || e.ctrlKey
    if (e.shiftKey) return null
    // These two work from inside an editor too.
    if (e.altKey && !mod && e.code === "KeyM") return "comment"
    if (mod && !e.altKey && e.key.toLowerCase() === "f") return "search"
    if (e.editable) return null
    if (e.altKey && !mod) return e.key === "ArrowLeft" ? "back" : null
    if (mod && !e.altKey) {
        if (e.key === "[") return "back"
        if (e.key === "]") return "forward"
        return e.key === "ArrowUp" ? "up" : null
    }
    if (mod || e.altKey) return null
    switch (e.key) {
        case "Backspace":
            return "up"
        case "Escape":
            return "close"
        case "F2":
            return "rename"
        case "Delete":
            return "delete"
        default:
            return null
    }
}
