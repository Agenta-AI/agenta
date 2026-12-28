import {atom, useAtom} from "jotai"
import dynamic from "next/dynamic"

export interface SessionDeleteRequest {
    title: string
    body: string
    /** Runs while the dialog waits, with Cancel off; it shows its own failure. */
    onDelete: () => Promise<void>
}

/** A session whose delete waits for the answer. */
export const sessionDeleteRequestAtom = atom<SessionDeleteRequest | null>(null)

// Loaded on first open: the host is in the app shell, and the pane parts must stay out of it.
const SessionDeleteDialog = dynamic(
    () => import("./SessionDeleteDialog").then((module) => module.SessionDeleteDialog),
    {ssr: false},
)

/** The one delete question of the app, for every list, menu and title. Mounted once, beside the providers. */
export const SessionDeleteHost = () => {
    const [request, setRequest] = useAtom(sessionDeleteRequestAtom)
    if (!request) return null
    return <SessionDeleteDialog request={request} onClose={() => setRequest(null)} />
}
