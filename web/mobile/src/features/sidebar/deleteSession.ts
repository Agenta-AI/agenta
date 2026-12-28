import type {SidebarSession} from "@agenta/navigation/sidebar"
import {atom} from "jotai"

/** The session the delete dialog asks about. One dialog for every sidebar. */
export const deleteSessionRequestAtom = atom<{session: SidebarSession; title: string} | null>(null)
