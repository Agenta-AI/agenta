import type {ReactNode} from "react"

import {AgentGlyph} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {Broadcast, Play, Plugs, Robot, UsersThree} from "@phosphor-icons/react"

import {readNextSteps, useNextStepsActions, type NextStepKind} from "./nextSteps"

const STEP_TITLES = {
    connect_channel: "builder.page.stepConnectChannel",
    share_access: "builder.page.stepShareAccess",
    connect_app: "builder.page.stepConnectApp",
} as const satisfies Record<NextStepKind, string>

const STEP_ICONS: Record<NextStepKind, ReactNode> = {
    connect_channel: <Broadcast aria-hidden />,
    share_access: <UsersThree aria-hidden />,
    connect_app: <Plugs aria-hidden />,
}

// One quiet line per step (R2): the kit's small ghost button, muted until hovered. Its hover fill
// hangs out of the text line by the button's own padding (ALIGN-01).
const ROW = "-ml-2.5 min-w-0 max-w-full self-start text-muted-foreground hover:text-foreground"

/**
 * The steps under the builder's report (design D7, drawn as R2): "Test it", "Open agent" (in
 * the pane), then the builder's steps from `suggest_next_steps`, each one quiet line. Shows only in a
 * builder chat, for the turn's last successful call.
 */
export const NextStepsBlock = ({parts}: {parts: readonly unknown[] | undefined}) => {
    const t = useT(builderPageCatalog)
    const actions = useNextStepsActions()
    const next = actions ? readNextSteps(parts) : null
    if (!actions || !next) return null
    const {agent, steps} = next
    const name = agent.name || t("builder.page.kindAgent")
    return (
        <nav
            aria-label={t("builder.page.nextSteps")}
            className="flex min-w-0 flex-col gap-0.5"
            data-testid="next-steps"
        >
            <SimpleTooltip title={t("builder.page.testItLine", {agent: name})}>
                <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className={ROW}
                    data-testid="next-step-test"
                    onClick={() => actions.testIt(agent)}
                >
                    <Play aria-hidden />
                    <span className="truncate">{t("builder.page.testIt")}</span>
                </Button>
            </SimpleTooltip>
            <SimpleTooltip title={t("builder.page.openAgentBeside")}>
                <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className={ROW}
                    data-testid="next-step-open-agent"
                    onClick={() => void actions.openAgent(agent)}
                >
                    <AgentGlyph
                        workflowId={agent.id}
                        size={14}
                        bare
                        fallback={<Robot aria-hidden />}
                        // The agent's glyph in the row's own ink, like the other next steps.
                        className="shrink-0 [--agent-icon-fg:currentColor]! [--agent-icon-fg-dark:currentColor]!"
                    />
                    <span className="truncate">{t("builder.page.openAgent")}</span>
                </Button>
            </SimpleTooltip>
            {steps.map((step, at) => (
                <SimpleTooltip key={`${step.kind}-${at}`} title={step.detail}>
                    <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        className={ROW}
                        data-testid={`next-step-${step.kind}`}
                        onClick={() => actions.openStep(agent, step.kind)}
                    >
                        {STEP_ICONS[step.kind]}
                        <span className="truncate">{t(STEP_TITLES[step.kind])}</span>
                        {/* A touch screen has no tooltip: the step's reason shows in the line. */}
                        {step.detail ? (
                            <span className="hidden min-w-0 truncate text-meta pointer-coarse:inline">
                                {step.detail}
                            </span>
                        ) : null}
                    </Button>
                </SimpleTooltip>
            ))}
        </nav>
    )
}
