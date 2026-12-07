import type {AgentTemplateExportExcludedItem} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"

import {AgentExportSection} from "./AgentExportSection"

/** What the package leaves out, each with the server's plain reason. */
export const AgentExportExcludedList = ({items}: {items: AgentTemplateExportExcludedItem[]}) => {
    const t = useT(agentsExport)
    if (!items.length) return null
    return (
        <AgentExportSection title={t("agents.export.notIncluded")}>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="export-excluded">
                {items.map((item, index) => (
                    <li
                        key={`${item.kind}:${item.name}:${index}`}
                        className="flex min-w-0 flex-col"
                    >
                        <span className="truncate text-body text-foreground">{item.name}</span>
                        <span className="text-meta text-muted-foreground">{item.reason}</span>
                    </li>
                ))}
            </ul>
        </AgentExportSection>
    )
}
