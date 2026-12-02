import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {sessionRowVm} from "@agenta/sessions/row"
import {Button, Spinner} from "@agenta/ui/ui"
import {ChatsCircle, Pause, Prohibit, Question, Warning} from "@phosphor-icons/react"

import type {TestSessionStatus} from "./builderTestSessions"

const TITLE_KEYS = {
    running: "builder.page.testRunning",
    completed: "builder.page.testCompleted",
    failed: "builder.page.testFailed",
    cancelled: "builder.page.testCancelled",
    paused: "builder.page.testPaused",
    lost: "builder.page.testLost",
} as const satisfies Record<TestSessionStatus, string>

const ICONS: Record<Exclude<TestSessionStatus, "running">, ReactNode> = {
    completed: <ChatsCircle size={12} />,
    failed: <Warning size={12} />,
    cancelled: <Prohibit size={12} />,
    paused: <Pause size={12} />,
    lost: <Question size={12} />,
}

/**
 * The builder's test session in the chat (design D8), in the look of the change card: a 16 px
 * tile, the state, "{{session}} · {{agent}}" and "View". It changes in place as the session runs
 * and ends.
 */
export const TestSessionCard = ({
    status,
    session,
    agentName,
    onView,
}: {
    status: TestSessionStatus
    session: Parameters<typeof sessionRowVm>[0]
    agentName: string
    /** Hidden when the card cannot show the session (its agent is not in the agent list). */
    onView?: () => void
}) => {
    const t = useT(builderPageCatalog)
    const sessionName = sessionRowVm(session, {pinned: false, pending: undefined}).title
    const detail = agentName
        ? t("builder.page.testSessionLine", {session: sessionName, agent: agentName})
        : sessionName
    return (
        <div
            // The change card's frame (C01): one row.
            className="flex min-w-0 flex-col rounded-lg border border-solid border-border-muted bg-background py-1"
            data-testid="test-session-card"
            data-status={status}
        >
            <div
                className="flex min-w-0 items-center gap-2 px-3 py-2"
                {...(status === "running" ? {role: "status", "aria-live": "polite" as const} : {})}
            >
                <span
                    aria-hidden
                    className={`flex size-4 shrink-0 items-center justify-center rounded ${
                        status === "failed"
                            ? "bg-destructive/10 text-destructive"
                            : "bg-border-muted text-muted-foreground"
                    }`}
                >
                    {status === "running" ? <Spinner className="size-3" /> : ICONS[status]}
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-label font-medium text-foreground">
                        {t(TITLE_KEYS[status])}
                    </span>
                    <span className="truncate text-meta text-muted-foreground" title={detail}>
                        {detail}
                    </span>
                </div>
                {onView ? (
                    <Button
                        variant="ghost"
                        size="compact"
                        // The change card's 44 px tap area on touch.
                        className="relative shrink-0 after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"
                        onClick={onView}
                    >
                        {t("builder.page.testView")}
                    </Button>
                ) : null}
            </div>
        </div>
    )
}
