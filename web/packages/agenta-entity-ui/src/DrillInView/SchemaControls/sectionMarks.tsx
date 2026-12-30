/**
 * Section marks: a container's note on sections of the Agent tab ("Changed by the builder"), until
 * the person opens or uses the section. Without a provider nothing is marked.
 */
import {createContext, useContext} from "react"

import type {RowBadge} from "@agenta/ui/composed"

import type {ConfigSectionKey} from "./agentTemplate/sections/types"

export type MarkableSectionKey = ConfigSectionKey

export interface SectionMarks {
    keys: ReadonlySet<MarkableSectionKey>
    label: string
    /** The person opened or used a marked section. */
    onOpened: (key: MarkableSectionKey) => void
}

export const SectionMarksContext = createContext<SectionMarks | null>(null)

/**
 * The badge of a marked section, and the handlers for the root of the sections: a click, or Enter
 * or Space, inside a marked section reports it (a section carries its key in `data-config-section`).
 */
export const useSectionMarks = () => {
    const marks = useContext(SectionMarksContext)
    const report = (target: EventTarget | null) => {
        if (!marks || !(target instanceof Element)) return
        const section = target.closest<HTMLElement>("[data-config-section]")?.dataset.configSection
        const key = [...marks.keys].find((marked) => marked === section)
        if (key) marks.onOpened(key)
    }
    return {
        badgeOf: (key: MarkableSectionKey): RowBadge | undefined =>
            marks?.keys.has(key) ? {kind: "status", tone: "info", label: marks.label} : undefined,
        handlers: {
            onClickCapture: (event: {target: EventTarget | null}) => report(event.target),
            onKeyDownCapture: (event: {key: string; target: EventTarget | null}) => {
                if (event.key === "Enter" || event.key === " ") report(event.target)
            },
        },
    }
}
