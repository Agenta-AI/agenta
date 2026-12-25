import type {ReactNode} from "react"

import type {useT} from "@agenta/i18n"
import type agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import type {ListLines, RowBadge} from "@agenta/ui/composed"

import type {useModelHarness} from "../useModelHarness"

/** The `t` of the agent config panel (`entityUi.agentTemplate`). */
export type AgentTemplateT = ReturnType<typeof useT<[typeof agentTemplateCatalog]>>

/** What `useModelHarness` returns: the model, the policy and the gates of its sections. */
export type ModelHarness = ReturnType<typeof useModelHarness>

/** The sections of the Agent tab, in their one order. */
export const CONFIG_SECTION_KEYS = [
    "model-harness",
    "instructions",
    "tools",
    "mcp",
    "skills",
    "secrets",
    "subagents",
    "drives",
    "permissions",
    "advanced",
] as const

export type ConfigSectionKey = (typeof CONFIG_SECTION_KEYS)[number]

/** The "+" of a section: on the label, or the main button of the phone's section screen. */
export type SectionAdd = {label: string; disabledReason?: string} & (
    | {kind: "action"; onSelect: () => void}
    /** `children` are `DropdownMenuItem` rows. */
    | {kind: "menu"; children: ReactNode}
)

/**
 * One section of the Agent tab: data and rows. `AgentTemplateSectionList` draws the group, its
 * label and the phone's section screen around them.
 */
export interface AgentTemplateSectionDescriptor {
    key: ConfigSectionKey
    /** A bare icon; the list gives it its Mark. */
    icon: ReactNode
    title: string
    /** The second line of the phone's row: the current value, or the names. Never a count. */
    phoneSummary?: ReactNode
    /** The phone's row opens this view, not a section screen (Model, Advanced). */
    onOpen?: () => void
    /** Read only has none. */
    add?: SectionAdd
    lines?: ListLines
    /**
     * Rows that come or go fold while this stays the same (`ListGroup.foldKey`). `content` is then
     * an array of keyed rows, not one component.
     */
    foldKey?: string
    /** Over the group (a lock banner); on a phone, right over the main button. */
    notice?: ReactNode
    /** On the label. `AgentTemplateControl` sets it; a section leaves it out. */
    badge?: RowBadge
    /** `ListRow`, `ListRowSkeleton` or `EmptyRow`. Null draws the label only, with no box. */
    content: ReactNode
}

/** A section descriptor, or `false` when the schema or the host leaves the section out. */
export type SectionResult = AgentTemplateSectionDescriptor | false
