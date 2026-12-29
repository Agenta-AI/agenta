import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {CaretDownIcon as CaretDown} from "@agenta/ui/icons"

import {ActionChip, ActionChipRow} from "./ActionChipRow"
import {AgentPicker} from "./AgentPicker"
import type {PageKey} from "./ideas"
import type {AgentRef} from "./paneAgent"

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
        <ActionChipRow onMoreIdeas={onMoreIdeas} data-testid="builder-page-quick-actions">
            {READY.map((action) => (
                <ActionChip key={action.label} onClick={() => onFill(t(action.request))}>
                    {t(action.label)}
                </ActionChip>
            ))}
            <AgentPicker
                onPick={(agent) => {
                    onPickAgent(agent)
                    onFill(t("builder.page.readyOptimize", {agent: agent.name}))
                }}
                trigger={
                    <ActionChip>
                        {t("builder.page.quickOptimize")}
                        <CaretDown aria-hidden className="ag-caret size-3 text-muted-foreground" />
                    </ActionChip>
                }
            />
        </ActionChipRow>
    )
}
