import {atom, getDefaultStore} from "jotai"

/** What the one search window looks in, and the word in its field. */
export interface OpenSearch {
    scope: "builder" | "everything"
    text: string
}

/** The open search; null while the window is closed. */
export const openSearchAtom = atom<OpenSearch | null>(null)

export const openSearch = (scope: OpenSearch["scope"], text = "") =>
    getDefaultStore().set(openSearchAtom, {scope, text})
