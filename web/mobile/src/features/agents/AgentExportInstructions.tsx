import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Checkbox} from "@agenta/ui/ui"

import {AgentExportSecretHint} from "./AgentExportSecretHint"
import {AgentExportSection} from "./AgentExportSection"

/** The agent's instructions, read only, with the choice to include them. */
export const AgentExportInstructions = ({
    content,
    included,
    onIncludedChange,
    secrets,
}: {
    content: string
    included: boolean
    onIncludedChange: (included: boolean) => void
    secrets: readonly AgentTemplateExportPossibleSecret[]
}) => {
    const t = useT(agentsExport)
    const empty = !content.trim()
    return (
        <AgentExportSection title={t("agents.export.instructions")}>
            <label className="flex cursor-pointer items-center gap-2 text-body text-foreground">
                <Checkbox
                    checked={included}
                    onCheckedChange={(next) => onIncludedChange(next === true)}
                />
                {t("agents.export.includeInstructions")}
            </label>
            {empty ? (
                <p className="m-0 text-meta text-muted-foreground">
                    {t("agents.export.noInstructions")}
                </p>
            ) : (
                <pre
                    data-testid="export-instructions"
                    className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-meta text-muted-foreground"
                >
                    {content}
                </pre>
            )}
            <AgentExportSecretHint secrets={secrets} />
        </AgentExportSection>
    )
}
