import type {DockAccess} from "@agenta/chat/dock"

import type {SessionReadOnly} from "./sessionReadOnly"

/** Whether this viewer can answer the chat's docks, from the session's sharing state. */
export const dockAccessFor = ({
    readOnly,
    accessPending,
    retry,
}: {
    readOnly: SessionReadOnly | null | undefined
    accessPending: boolean
    retry: () => void
}): DockAccess => {
    if (accessPending) return {kind: "checking"}
    if (!readOnly) return {kind: "can-answer"}
    if (readOnly.reason === "access_unknown") return {kind: "unknown", retry}
    return {kind: "read-only", line: readOnly.approvalNote ?? readOnly.text}
}
