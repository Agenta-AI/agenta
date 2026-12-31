import type {ReactNode} from "react"

import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"

import {AgentExportPartRow} from "./AgentExportPartRow"
import {AgentExportSection} from "./AgentExportSection"

export interface AgentExportPartItem {
    key: string
    title: string
    meta?: ReactNode
    checked: boolean
    disabledReason?: string | null
    secrets?: readonly AgentTemplateExportPossibleSecret[]
}

/** One section of checkable parts (skills, MCP servers, connections, automations); none when empty. */
export const AgentExportPartList = ({
    title,
    caption,
    items,
    onCheckedChange,
}: {
    title: ReactNode
    caption?: ReactNode
    items: AgentExportPartItem[]
    onCheckedChange: (key: string, checked: boolean) => void
}) =>
    items.length ? (
        <AgentExportSection title={title} caption={caption}>
            <ul className="m-0 list-none p-0">
                {items.map((item) => (
                    <AgentExportPartRow
                        key={item.key}
                        title={item.title}
                        meta={item.meta}
                        checked={item.checked}
                        disabledReason={item.disabledReason}
                        secrets={item.secrets}
                        onCheckedChange={(on) => onCheckedChange(item.key, on)}
                    />
                ))}
            </ul>
        </AgentExportSection>
    ) : null
