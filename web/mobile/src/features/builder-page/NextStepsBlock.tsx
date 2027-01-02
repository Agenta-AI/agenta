import type {ReactNode} from "react"

import {AnswerRow} from "@agenta/chat/transcript"
import {AgentGlyph} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {SimpleTooltip} from "@agenta/ui/composed"
import {RobotIcon as Robot} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {MenuGlide} from "@agenta/ui/ui"
import {Broadcast, Play, Plugs, UsersThree} from "@phosphor-icons/react"

import {readNextSteps, useNextStepsActions, type NextStepKind} from "./nextSteps"
import {useOpenAgent} from "./openAgent"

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

const Row = ({
    id,
    icon,
    title,
    hint,
    detail,
    onClick,
}: {
    id: string
    icon: ReactNode
    title: string
    hint: string
    detail?: string
    onClick: () => void
}) => (
    <SimpleTooltip title={hint}>
        <AnswerRow data-testid={`next-step-${id}`} onClick={onClick}>
            {icon}
            <span className={cn("shrink-0", LIFT.label)}>{title}</span>
            {/* A touch screen has no tooltip: the step's reason shows in the line. */}
            {detail ? (
                <span
                    className={cn(
                        "hidden min-w-0 truncate text-meta text-muted-foreground pointer-coarse:inline",
                        LIFT.meta,
                    )}
                >
                    {detail}
                </span>
            ) : null}
        </AnswerRow>
    </SimpleTooltip>
)

/**
 * The steps under the Builder's report: "Test it", "Open agent", then the steps of the turn's last
 * successful `suggest_next_steps` call. Only in a builder chat. `children` draws what follows and
 * gets the titles on screen, so that the suggested replies repeat none of them.
 */
export const NextStepsBlock = ({
    parts,
    children,
}: {
    parts: readonly unknown[]
    children?: (shown: readonly string[]) => ReactNode
}) => {
    const t = useT(builderPageCatalog)
    const actions = useNextStepsActions()
    const openAgent = useOpenAgent()
    const next = actions ? readNextSteps(parts) : null
    if (!actions || !next) return children?.([]) ?? null
    const {agent, steps} = next
    const titles = [
        t("builder.page.testIt"),
        t("builder.page.openAgent"),
        ...steps.map((step) => t(STEP_TITLES[step.kind])),
    ]
    return (
        <>
            <nav
                aria-label={t("builder.page.nextSteps")}
                // The fill hangs outside the answer's line by the row's padding (ALIGN-01).
                className="ag-turn-end relative -mx-2 flex min-w-0 flex-col"
                data-testid="next-steps"
            >
                <MenuGlide rest={false} hover />
                <Row
                    id="test"
                    icon={<Play aria-hidden />}
                    title={t("builder.page.testIt")}
                    hint={t("builder.page.testItLine", {
                        agent: agent.name || t("builder.page.kindAgent"),
                    })}
                    onClick={() => actions.testIt(agent)}
                />
                {openAgent ? (
                    <Row
                        id="open-agent"
                        icon={
                            <AgentGlyph
                                workflowId={agent.id}
                                size={16}
                                bare
                                fallback={<Robot aria-hidden />}
                                // The agent's glyph in the row's own ink, like the other rows.
                                className="shrink-0 [--agent-icon-fg:currentColor]! [--agent-icon-fg-dark:currentColor]!"
                            />
                        }
                        title={t("builder.page.openAgent")}
                        hint={t("builder.page.openAgentBeside")}
                        onClick={() => void openAgent(agent)}
                    />
                ) : null}
                {steps.map((step, at) => (
                    <Row
                        key={`${step.kind}-${at}`}
                        id={step.kind}
                        icon={STEP_ICONS[step.kind]}
                        title={t(STEP_TITLES[step.kind])}
                        hint={step.detail}
                        detail={step.detail}
                        onClick={() => actions.openStep(agent, step.kind)}
                    />
                ))}
            </nav>
            {children?.(titles)}
        </>
    )
}
