import {atom, useAtom} from "jotai"
import dynamic from "next/dynamic"

/** `run` writes and shows its own failure, with Retry; the dialog closes once it settles. */
export type AgentActionRequest =
    | {kind: "rename"; name: string; run: (name: string) => Promise<unknown>}
    | {kind: "archive"; name: string; run: () => Promise<unknown>}

/** The agent action that waits for an answer. It stays while its dialog leaves the screen. */
export const agentActionRequestAtom = atom<{open: boolean; request: AgentActionRequest} | null>(
    null,
)

// Loaded on first open: the host is in the app shell, and the pane parts must stay out of it.
const AgentActionDialog = dynamic(
    () => import("./AgentActionDialog").then((module) => module.AgentActionDialog),
    {ssr: false},
)

/** The rename and archive dialogs of every agent menu. Mounted once, beside the providers. */
export const AgentActionHost = () => {
    const [shown, setShown] = useAtom(agentActionRequestAtom)
    if (!shown) return null
    return (
        <AgentActionDialog
            open={shown.open}
            request={shown.request}
            onClose={() => setShown((last) => last && {...last, open: false})}
            onClosed={() => setShown(null)}
        />
    )
}
