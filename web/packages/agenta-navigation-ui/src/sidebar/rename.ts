import type {SidebarSurface} from "@agenta/navigation/sidebar"
import {atom} from "jotai"

/**
 * The session whose name is a field, and the text in it. It is kept outside the row: the first click
 * of a double click opens the session, and the sidebar of the new page then takes the place of the
 * one with the field.
 */
export const sessionRenameAtom = atom<{
    /** The key of the session's row. */
    key: string
    surface: SidebarSurface
    draft: string
} | null>(null)
