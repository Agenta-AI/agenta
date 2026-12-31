/**
 * Section marks: a container can mark config sections of the agent panel, for example the
 * builder page's "Changed by the builder" (task 41.2). "Mark" here is a container's note after a
 * section title; the panel's own section indicators (draft and agent changes) are separate. The
 * container provides the marked section keys, the mark's text and a callback for when the person
 * opens or uses a marked section (a completed click or Enter in it); the panel draws the mark after the
 * section title. A section that opens by itself (the first reveal, a list that fills) does not
 * count. Without a provider nothing is marked.
 */
import {createContext, useContext, type ReactNode} from "react"

import type {AgentTemplateSectionDescriptor} from "./agentTemplate/AgentTemplateSectionList"
import type {PanelSectionKey} from "./agentTemplate/sectionChanges"
import {SectionTitleBadge} from "./agentTemplate/SectionTitleBadge"

/**
 * The panel's section keys: its accordion keys and Secrets (`PanelSectionKey` leaves Secrets out,
 * because the change rollup has no Secrets section).
 */
export type MarkableSectionKey = PanelSectionKey | "secrets"

export interface SectionMarks {
    keys: ReadonlySet<MarkableSectionKey>
    label: string
    /** The person opened or used a marked section. */
    onOpened: (key: MarkableSectionKey) => void
}

export const SectionMarksContext = createContext<SectionMarks | null>(null)

// The same badge as "Needs setup", in the info tone.
const Mark = ({label}: {label: string}) => (
    <SectionTitleBadge label={label} tone="info" className="shrink-0" />
)

/** The mark at the row's right end, before its summary, where "Needs setup" shows. */
const withMark = (
    section: AgentTemplateSectionDescriptor,
    mark: ReactNode,
): AgentTemplateSectionDescriptor => {
    const before = (summary: ReactNode) => (
        <span className="inline-flex min-w-0 items-center justify-end gap-2 align-middle">
            {mark}
            {summary ? <span className="min-w-0 truncate">{summary}</span> : null}
        </span>
    )
    // An empty section draws no summary in the panel, so its mark stays after the title.
    if (section.empty && !section.panelCard) {
        return {
            ...section,
            titleBadge: (
                <span className="flex items-center gap-2">
                    {section.titleBadge}
                    {mark}
                </span>
            ),
        }
    }
    return {
        ...section,
        summary: before(section.summary),
        panelSummary: section.panelSummary ? before(section.panelSummary) : undefined,
        phoneSummary: section.phoneSummary ? before(section.phoneSummary) : undefined,
        panelCard: section.panelCard
            ? {...section.panelCard, summary: before(section.panelCard.summary)}
            : undefined,
    }
}

/**
 * The sections with the container's marks applied, and the handlers for the panel's root: a
 * completed click or Enter / Space inside a marked section reports it (each section carries its
 * key in `data-config-section`).
 */
export const useSectionMarks = (sections: AgentTemplateSectionDescriptor[]) => {
    const marks = useContext(SectionMarksContext)
    const report = (target: EventTarget | null) => {
        if (!marks || !(target instanceof Element)) return
        const key = target.closest<HTMLElement>("[data-config-section]")?.dataset.configSection
        if (key && marks.keys.has(key as MarkableSectionKey))
            marks.onOpened(key as MarkableSectionKey)
    }
    const handlers = {
        onClickCapture: (event: {target: EventTarget | null}) => report(event.target),
        onKeyDownCapture: (event: {key: string; target: EventTarget | null}) => {
            if (event.key === "Enter" || event.key === " ") report(event.target)
        },
    }
    if (!marks?.keys.size) return {sections, handlers}
    return {
        handlers,
        sections: sections.map((section) =>
            marks.keys.has(section.key as MarkableSectionKey)
                ? withMark(section, <Mark label={marks.label} />)
                : section,
        ),
    }
}
