/** Subagents: the agents this agent can call, saved as `{type: "reference"}` entries of `tools`. */
import type {WorkflowReferenceBridge} from "@agenta/editor/drill-in"
import {createT, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import subagentViewsCatalog from "@agenta/i18n/catalogs/entityUi.subagentViews"
import {EmptyRow, ListRow, type ListRowAction, type RowBadge} from "@agenta/ui/composed"
import type {ConfigItemRef} from "@agenta/ui/view-stack"
import {Robot, Trash} from "@phosphor-icons/react"

import {toolReferenceSlug} from "../itemDescriptors"
import {usePhoneSections} from "../phoneSections"
import {ResolvedSubagents} from "../ResolvedSubagents"
import {statusBadge, type ItemRowStatus} from "../statusBadge"
import {SubagentMark} from "../SubagentMark"
import {subagentItemRef} from "../subagentReference"
import {useSubagentRemoval} from "../useSubagentRemoval"

import type {SectionResult} from "./types"

const tNow = createT(commonCatalog, agentTemplateCatalog, subagentViewsCatalog)
const DOCS_HREF = "https://docs.agenta.ai/reference/agents/subagents"

/** A saved subagent and its index in `tools`. */
interface SubagentEntry {
    item: unknown
    index: number
}

export interface SubagentsSectionParams {
    hasTools: boolean
    disabled?: boolean
    /** Opens "Add subagents". Undefined when the host wires no workflow reference bridge. */
    openAddSubagents: (() => void) | undefined
    workflowReference: WorkflowReferenceBridge | undefined
    subagentTools: SubagentEntry[]
    /** Opens the subagent's view. */
    openSubagent: (item: ConfigItemRef) => void
    toolStatusFor: ((item: unknown, index: number) => ItemRowStatus | undefined) | undefined
}

export const subagentsSection = ({
    hasTools,
    disabled = false,
    openAddSubagents,
    workflowReference,
    subagentTools,
    openSubagent,
    toolStatusFor,
}: SubagentsSectionParams): SectionResult => {
    const empty = subagentTools.length === 0
    if (!hasTools || (!openAddSubagents && empty)) return false
    const items = subagentTools.map(({item}) => item)
    const keys = subagentKeys(subagentTools)
    return {
        key: "subagents",
        icon: <Robot />,
        title: tNow("entityUi.agentTemplate.subagents"),
        phoneSummary: empty ? (
            tNow("common.none")
        ) : (
            <ResolvedSubagents bridge={workflowReference} tools={items}>
                {(factsOf) => items.map((item) => factsOf(item).name).join(", ")}
            </ResolvedSubagents>
        ),
        add:
            !disabled && openAddSubagents
                ? {
                      kind: "action",
                      label: tNow("entityUi.agentTemplate.addSubagent"),
                      onSelect: openAddSubagents,
                  }
                : undefined,
        foldKey: "subagents",
        content: !empty
            ? subagentTools.map((entry, position) => (
                  <SubagentRow
                      key={keys[position]}
                      entry={entry}
                      tools={items}
                      workflowReference={workflowReference}
                      disabled={disabled}
                      openSubagent={openSubagent}
                      toolStatusFor={toolStatusFor}
                  />
              ))
            : disabled
              ? null
              : [
                    <EmptyRow key="empty" icon={<Robot />} docsHref={DOCS_HREF}>
                        {tNow("entityUi.subagentViews.empty")}
                    </EmptyRow>,
                ],
    }
}

/**
 * One key per entry: its slug, never its place. A hand-written list that repeats a slug (or leaves
 * it out) falls back to the index, under another prefix so the two cannot collide.
 */
const subagentKeys = (entries: SubagentEntry[]): string[] => {
    const seen = new Set<string>()
    return entries.map(({item, index}) => {
        const slug = toolReferenceSlug(item)
        if (!slug || seen.has(slug)) return `index-${index}`
        seen.add(slug)
        return `slug-${slug}`
    })
}

const SubagentRow = ({
    entry: {item, index},
    tools,
    workflowReference,
    disabled,
    openSubagent,
    toolStatusFor,
}: Pick<SubagentsSectionParams, "workflowReference" | "openSubagent" | "toolStatusFor"> & {
    entry: SubagentEntry
    /** Every subagent of the agent: the set the rows look up together. */
    tools: unknown[]
    disabled: boolean
}) => {
    const t = useT(configItemsCatalog, subagentViewsCatalog)
    const onPhone = usePhoneSections() !== null
    const removeSubagent = useSubagentRemoval("")
    const ref = subagentItemRef(item, tools)
    return (
        <ResolvedSubagents bridge={workflowReference} tools={tools}>
            {(factsOf) => {
                const {name, icon, notAnAgent} = factsOf(item)
                const badge: RowBadge | undefined = notAnAgent
                    ? {
                          kind: "status",
                          tone: "default",
                          label: t("entityUi.subagentViews.notAnAgent"),
                      }
                    : statusBadge(toolStatusFor?.(item, index))
                const remove: ListRowAction | undefined =
                    disabled || onPhone
                        ? undefined
                        : {
                              key: "remove",
                              label: t("entityUi.configItems.removeName", {name}),
                              icon: <Trash />,
                              onSelect: () => removeSubagent({kind: "entry", tool: item}, name),
                          }
                return (
                    <ListRow
                        mark={<SubagentMark icon={icon} />}
                        title={name}
                        end={badge ? {kind: "badge", badge, hoverAction: remove} : undefined}
                        actions={!badge && remove ? [remove] : undefined}
                        onOpen={ref ? () => openSubagent(ref) : undefined}
                    />
                )
            }}
        </ResolvedSubagents>
    )
}
