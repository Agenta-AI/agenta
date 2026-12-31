import {atom} from "jotai"

/** The `projectId:subjectKey` whose Ask Builder pane is open; another page's subject reads closed. */
export const builderAskOpenAtom = atom<string | null>(null)
