// Parts shared by result lines, receipts and approval cards.
import type {ReactNode} from "react"

import {workflowQueryAtomFamily} from "@agenta/entities/workflow"
import {useAgentIconChrome} from "@agenta/entity-ui/agent"
import {IconTile} from "@agenta/ui/composed"
import {Robot} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

/** One change row: a 28 px line, an optional mark-sm Mark, the label and a few words. */
export const CHANGE_ROW = "flex min-h-row-dense min-w-0 items-center gap-2"

/** A row's label and its short summary. */
export const ChangeRowText = ({label, summary}: {label: string; summary?: string}) => (
    <>
        <span className="min-w-0 truncate text-label text-foreground" title={label}>
            {label}
        </span>
        {summary ? (
            <span
                className="min-w-0 flex-1 truncate text-meta text-muted-foreground"
                title={summary}
            >
                {summary}
            </span>
        ) : null}
    </>
)

export const ChangeRow = ({
    as: Tag = "div",
    icon,
    label,
    summary,
    trailing,
    className = "",
}: {
    as?: "div" | "li"
    icon?: ReactNode
    label: string
    summary?: string
    trailing?: ReactNode
    className?: string
}) => (
    <Tag className={`${CHANGE_ROW} ${className}`}>
        {icon}
        <ChangeRowText label={label} summary={summary} />
        {trailing}
    </Tag>
)

/** The mark-sm Mark that leads a row. */
export const RowMark = ({
    tone = "plain",
    children,
}: {
    tone?: "plain" | "danger"
    children: ReactNode
}) => (
    <IconTile size={20} aria-hidden className={tone === "danger" ? "text-destructive" : undefined}>
        {children}
    </IconTile>
)

/** Under a row: a guide line from the Mark's center; content starts at the row's text. */
export const ChangeRowGuide = ({
    className = "",
    children,
}: {
    className?: string
    children: ReactNode
}) => (
    <div
        className={`relative min-w-0 pl-7 before:absolute before:inset-y-0 before:left-2.5 before:w-px before:bg-border-muted before:content-[''] ${className}`}
    >
        {children}
    </div>
)

/** The footer of a card or a receipt: a note on the left, the actions on the right. */
export const CARD_FOOTER = "flex flex-wrap items-center gap-2 px-3 pb-3 pt-2"
export const CARD_ACTIONS = "ml-auto flex flex-wrap items-center justify-end gap-1.5"

/** The agent the base revision belongs to; undefined until it loads. */
export const useBaseWorkflowId = (base: {revisionId?: string} | undefined): string | undefined => {
    const revision = useAtomValue(workflowQueryAtomFamily(base?.revisionId ?? "")).data
    return (revision as {workflow_id?: string | null} | null | undefined)?.workflow_id ?? undefined
}

/** The agent's own Mark: its icon and colours, or the robot for an agent with none. */
export const AgentMark = ({workflowId, size = 24}: {workflowId?: string; size?: 20 | 24}) => {
    const glyph = size === 24 ? 14 : 12
    const chrome = useAgentIconChrome(workflowId, {
        size: glyph,
        fallbackGlyph: <Robot size={glyph} />,
    })
    return (
        <IconTile size={size} aria-hidden className={chrome.className} style={chrome.style}>
            {chrome.glyph}
        </IconTile>
    )
}

/** Stands in for a name in a translated sentence, so the name can be drawn as an element. */
export const NAME_SLOT = "⁣name⁣"

/** The sentence with `node` drawn where `NAME_SLOT` was. */
export const withName = (sentence: string, node: ReactNode): ReactNode => {
    const at = sentence.indexOf(NAME_SLOT)
    if (at < 0) return sentence
    return (
        <>
            {sentence.slice(0, at)}
            {node}
            {sentence.slice(at + NAME_SLOT.length)}
        </>
    )
}
