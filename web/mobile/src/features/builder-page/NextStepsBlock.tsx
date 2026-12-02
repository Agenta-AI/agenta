import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {IconTile, SimpleTooltip} from "@agenta/ui/composed"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {
    ArrowSquareOut,
    CaretDown,
    CaretRight,
    ChatsCircle,
    Check,
    Play,
    Plugs,
    UsersThree,
    X,
} from "@phosphor-icons/react"

import {cn} from "@/lib/utils"

import {
    closeNextSteps,
    isNextStepsClosed,
    readNextSteps,
    useNextStepsActions,
    type NextStepKind,
} from "./nextSteps"

const STEP_TITLES = {
    connect_channel: "builder.page.stepConnectChannel",
    share_access: "builder.page.stepShareAccess",
    connect_app: "builder.page.stepConnectApp",
} as const satisfies Record<NextStepKind, string>

const STEP_ICONS: Record<NextStepKind, ReactNode> = {
    connect_channel: <ChatsCircle />,
    share_access: <UsersThree />,
    connect_app: <Plugs />,
}

// The pane home's menu rows (ROW-02), with a 24 px mark and a muted second line.
const ROW =
    "focus-ring flex h-auto w-full min-w-0 items-center justify-start gap-3 rounded-md border-0 bg-transparent px-2 py-1.5 text-left font-normal text-foreground hover:bg-accent"

const RowText = ({title, line}: {title: string; line: string}) => (
    <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label font-medium">{title}</span>
        <span className="truncate text-meta text-muted-foreground" title={line}>
            {line}
        </span>
    </span>
)

/**
 * The rows under the builder's report (design D7): "Test it" (the primary row), "Open agent" with
 * its caret, then the builder's steps from `suggest_next_steps`. Shows only in a builder chat, for
 * the turn's last successful call. The close button hides it for that call in this chat, and the
 * browser remembers it.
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
    const tCommon = useT(commonCatalog)
    const actions = useNextStepsActions()
    const next = actions ? readNextSteps(parts) : null
    // The call closed on this page; a call closed before is read from storage on render.
    const [closed, setClosed] = useState<string | null>(null)
    if (!actions || !next) return null
    if (closed === next.callId || isNextStepsClosed(chatId, next.callId)) return null
    const {agent, steps} = next
    const name = agent.name || t("builder.page.kindAgent")
    return (
        <section
            aria-label={t("builder.page.nextSteps")}
            className="flex min-w-0 flex-col gap-1"
            data-testid="next-steps"
        >
            <div className="flex min-w-0 items-center justify-between gap-2">
                <h3 className="m-0 px-2 text-meta font-normal text-muted-foreground">
                    {t("builder.page.nextSteps")}
                </h3>
                <SimpleTooltip title={tCommon("common.close")}>
                    <Button
                        variant="ghost"
                        size="icon-compact"
                        type="button"
                        className="shrink-0"
                        aria-label={tCommon("common.close")}
                        data-testid="next-steps-close"
                        onClick={() => {
                            closeNextSteps(chatId, next.callId)
                            setClosed(next.callId)
                        }}
                    >
                        <X aria-hidden />
                    </Button>
                </SimpleTooltip>
            </div>
            <Button
                variant="ghost"
                type="button"
                className={cn(ROW, "bg-accent")}
                data-testid="next-step-test"
                onClick={() => actions.testIt(agent)}
            >
                <IconTile size={24} aria-hidden className="bg-foreground text-background">
                    <Play weight="fill" />
                </IconTile>
                <RowText
                    title={t("builder.page.testIt")}
                    line={t("builder.page.testItLine", {agent: name})}
                />
                <CaretRight aria-hidden size={12} className="shrink-0 text-muted-foreground" />
            </Button>
            <div className="flex min-w-0 items-center rounded-md hover:bg-accent">
                <Button
                    variant="ghost"
                    type="button"
                    className={cn(ROW, "flex-1 hover:bg-transparent")}
                    data-testid="next-step-open-agent"
                    onClick={() => actions.openAgent(agent)}
                >
                    <IconTile size={24} aria-hidden>
                        <ArrowSquareOut />
                    </IconTile>
                    <RowText
                        title={t("builder.page.openAgent")}
                        line={t("builder.page.openAgentLine")}
                    />
                </Button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            className="mr-1 shrink-0"
                            aria-label={t("builder.page.openAgentLine")}
                            data-testid="next-step-open-agent-menu"
                        >
                            <CaretDown aria-hidden size={12} />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-48">
                        <DropdownMenuItem onSelect={() => actions.openAgent(agent)}>
                            <span className="min-w-0 flex-1 truncate">
                                {t("builder.page.swapWithChat")}
                            </span>
                            {/* The default: a click on the row does this. */}
                            <Check aria-hidden size={14} className="shrink-0" />
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => actions.openAgentInNewTab(agent)}>
                            {t("builder.page.openInNewTab")}
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {steps.map((step, at) => (
                <Button
                    key={`${step.kind}-${at}`}
                    variant="ghost"
                    type="button"
                    className={ROW}
                    data-testid={`next-step-${step.kind}`}
                    onClick={() => actions.openStep(agent, step.kind)}
                >
                    <IconTile size={24} aria-hidden>
                        {STEP_ICONS[step.kind]}
                    </IconTile>
                    <RowText title={t(STEP_TITLES[step.kind])} line={step.detail} />
                </Button>
            ))}
        </section>
    )
}
