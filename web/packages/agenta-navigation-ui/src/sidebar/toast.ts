import {atom} from "jotai"

/** The one message at the bottom of the sidebar. A failure stays until the person acts. */
export type SidebarToast =
    | {kind: "note"; text: string; action?: {label: string; onSelect: () => void}}
    | {kind: "failed"; text: string; onRetry: () => void}

export const sidebarToastAtom = atom<SidebarToast | null>(null)
