import type {ReactNode} from "react"

import {ResultMention} from "@agenta/chat/components"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {Spinner} from "@agenta/ui/ui"
import {Chats, WarningCircle} from "@phosphor-icons/react"

import type {TestSessionStatus} from "./builderTestSessions"

const TITLE_KEYS = {
    running: "builder.page.testRunning",
    completed: "builder.page.testCompleted",
    failed: "builder.page.testFailed",
    cancelled: "builder.page.testCancelled",
    paused: "builder.page.testPaused",
    lost: "builder.page.testLost",
} as const satisfies Record<TestSessionStatus, string>

const SENTENCE_KEYS = {
    running: "builder.page.testRunningName",
    completed: "builder.page.testCompletedName",
    failed: "builder.page.testFailedName",
    cancelled: "builder.page.testCancelledName",
    paused: "builder.page.testPausedName",
    lost: "builder.page.testLostName",
} as const satisfies Record<TestSessionStatus, string>

const ICONS: Record<Exclude<TestSessionStatus, "running">, ReactNode> = {
    completed: <Chats size={12} aria-hidden />,
    failed: <WarningCircle size={12} aria-hidden className="text-destructive" />,
    cancelled: <Chats size={12} aria-hidden />,
    paused: <Chats size={12} aria-hidden />,
    lost: <Chats size={12} aria-hidden />,
}

/**
 * The builder's test session in the chat (design D8, drawn as R2): a pill on the session's name
 * where the answer names it, with the live state as its icon. It opens a receipt with the state
 * and "View". Under the answer when the answer does not name it.
 */
export const TestSessionMention = ({
    callId,
    status,
    session,
    agentName,
    onView,
}: {
    callId: string
    status: TestSessionStatus
    session: Parameters<typeof sessionRowVm>[0]
    agentName: string
    /** Hidden when the session cannot be shown (its agent is not in the agent list). */
    onView?: () => void
}) => {
    const t = useT(builderPageCatalog)
    const sessionName = sessionRowVm(session, {pinned: false, pending: undefined}).title
    const title = t(TITLE_KEYS[status])
    return (
        <ResultMention
            id={`test-session:${callId}`}
            text={sessionName}
            sentence={(name) => t(SENTENCE_KEYS[status], {name})}
            icon={status === "running" ? <Spinner className="size-3" /> : ICONS[status]}
            title={title}
            onOpen={onView}
            meta={
                agentName
                    ? t("builder.page.testSessionLine", {session: sessionName, agent: agentName})
                    : sessionName
            }
            openLabel={onView ? t("builder.page.testView") : undefined}
        />
    )
}
