import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Button} from "@agenta/ui/ui"
import {CaretDown, Lightbulb, Robot, Sparkle} from "@phosphor-icons/react"

import {AgentPicker} from "./AgentPicker"
import type {PageKey} from "./ideas"
import type {AgentRef} from "./paneAgent"

// The kit's small outline button: foreground text with a 14px muted icon.
const buttonClass = "shrink-0 [&_svg]:text-muted-foreground"

/** The quick actions that put a ready request in the composer, with no agent to pick. */
const READY: {label: PageKey; request: PageKey}[] = [
    {label: "builder.page.quickSuggest", request: "builder.page.readySuggest"},
    {label: "builder.page.quickCheck", request: "builder.page.readyCheck"},
]

/**
 * The quick actions of a new builder chat: "Suggest improvements", "Check for problems",
 * "Optimize an agent" and "More ideas". None sends: a ready request goes into the composer,
 * "Optimize an agent" first asks which agent, then names it in the request and adds its chip,
 * "More ideas" opens the ideas.
 */
export const PageQuickActions = ({
    onFill,
    onPickAgent,
    onMoreIdeas,
}: {
    onFill: (text: string) => void
    onPickAgent: (agent: AgentRef) => void
    onMoreIdeas: () => void
}) => {
    const t = useT(builderPageCatalog)
    return (
        <div
            // A narrow chat column shows one row that scrolls sideways.
            className="flex flex-wrap justify-center gap-2 @max-content-sm/builder-chat:flex-nowrap @max-content-sm/builder-chat:justify-start @max-content-sm/builder-chat:overflow-x-auto @max-content-sm/builder-chat:[scrollbar-width:none]"
            data-testid="builder-page-quick-actions"
        >
            {READY.map((action) => (
                <Button
                    key={action.label}
                    variant="outline"
                    size="sm"
                    className={buttonClass}
                    onClick={() => onFill(t(action.request))}
                >
                    <Sparkle size={14} aria-hidden />
                    {t(action.label)}
                </Button>
            ))}
            <AgentPicker
                onPick={(agent) => {
                    onPickAgent(agent)
                    onFill(t("builder.page.readyOptimize", {agent: agent.name}))
                }}
                trigger={
                    <Button variant="outline" size="sm" className={buttonClass}>
                        <Robot size={14} aria-hidden />
                        {t("builder.page.quickOptimize")}
                        <CaretDown size={12} aria-hidden />
                    </Button>
                }
            />
            <Button variant="outline" size="sm" className={buttonClass} onClick={onMoreIdeas}>
                <Lightbulb size={14} aria-hidden />
                {t("builder.page.moreIdeas")}
            </Button>
        </div>
    )
}
