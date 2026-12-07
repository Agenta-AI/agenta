import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Button} from "@agenta/ui/ui"
import {ArrowSquareOut, Broadcast, Play, Plugs, UsersThree} from "@phosphor-icons/react"

import {isNextStepsClosed, readNextSteps, useNextStepsActions, type NextStepKind} from "./nextSteps"

const STEP_TITLES = {
    connect_channel: "builder.page.stepConnectChannel",
    share_access: "builder.page.stepShareAccess",
    connect_app: "builder.page.stepConnectApp",
} as const satisfies Record<NextStepKind, string>

const STEP_ICONS: Record<NextStepKind, ReactNode> = {
    connect_channel: <Broadcast aria-hidden className="size-3.5" />,
    share_access: <UsersThree aria-hidden className="size-3.5" />,
    connect_app: <Plugs aria-hidden className="size-3.5" />,
}

// One quiet line per step (R2): a 14 px glyph and the step in muted text, filled on hover.
const ROW =
    "focus-ring -mx-2 flex h-auto min-h-7 w-fit max-w-full min-w-0 items-center justify-start gap-2 rounded-md border-0 bg-transparent px-2 py-0.5 text-left text-label font-normal text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:shrink-0"

/**
 * The steps under the builder's report (design D7, drawn as R2): "Test it", "Open agent" (in
 * the pane), then the builder's steps from `suggest_next_steps`, each one quiet line. Shows only in a
 * builder chat, for the turn's last successful call. A block closed before stays closed.
 */
export const NextStepsBlock = ({
    parts,
    chatId,
}: {
    parts: readonly unknown[] | undefined
    /** The builder chat: a closed block is remembered per chat and call. */
    chatId: string
}) => {
    const t = useT(builderPageCatalog)
    const actions = useNextStepsActions()
    const next = actions ? readNextSteps(parts) : null
    if (!actions || !next) return null
    if (isNextStepsClosed(chatId, next.callId)) return null
    const {agent, steps} = next
    const name = agent.name || t("builder.page.kindAgent")
    return (
        <nav
            aria-label={t("builder.page.nextSteps")}
            className="flex min-w-0 flex-col gap-0.5"
            data-testid="next-steps"
        >
            <Button
                variant="ghost"
                type="button"
                className={ROW}
                title={t("builder.page.testItLine", {agent: name})}
                data-testid="next-step-test"
                onClick={() => actions.testIt(agent)}
            >
                <Play aria-hidden className="size-3.5" />
                <span className="truncate">{t("builder.page.testIt")}</span>
            </Button>
            <Button
                variant="ghost"
                type="button"
                className={ROW}
                title={t("builder.page.openAgentLine")}
                data-testid="next-step-open-agent"
                onClick={() => actions.openAgent(agent)}
            >
                <ArrowSquareOut aria-hidden className="size-3.5" />
                <span className="truncate">{t("builder.page.openAgent")}</span>
            </Button>
            {steps.map((step, at) => (
                <Button
                    key={`${step.kind}-${at}`}
                    variant="ghost"
                    type="button"
                    className={ROW}
                    title={step.detail}
                    data-testid={`next-step-${step.kind}`}
                    onClick={() => actions.openStep(agent, step.kind)}
                >
                    {STEP_ICONS[step.kind]}
                    <span className="truncate">{t(STEP_TITLES[step.kind])}</span>
                </Button>
            ))}
        </nav>
    )
}
