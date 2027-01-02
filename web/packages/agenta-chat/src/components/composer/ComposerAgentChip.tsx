import {useMemo, useRef, useState, type ReactNode, type RefObject} from "react"

import {PalettePanel, type PaletteItem, type PaletteSection} from "@agenta/editor/palette"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import entityUiAgentPickerCatalog from "@agenta/i18n/catalogs/entityUi.agentPicker"

import {ComposerChip} from "./ComposerChip"
import {ComposerPopover} from "./ComposerPopover"
import {useListMenu} from "./useListMenu"

export interface ComposerAgentOption {
    id: string
    name: string
    /** The agent's own description: the row's second line. */
    description?: string
}

/** The Builder's agent: who the message is about, picked from the chip or from `/`. */
export interface ComposerAgent {
    agents: ComposerAgentOption[]
    currentId: string | null
    onChange: (id: string) => void
    onRemove: () => void
    /** The agent's own tile (icon and color) at 16px on the chip and 24px in the list. */
    renderMark: (id: string, size: 16 | 24) => ReactNode
}

/** Agent rows for a list: the chip's picker and the Builder's `/`. Every row has the 24px tile and
 *  two lines; an agent with no description says so, so a default name ("New agent") does not read
 *  as an action. */
export const agentPaletteItems = (agent: ComposerAgent, noDescription: string): PaletteItem[] =>
    agent.agents.map((option) => ({
        key: `agent:${option.id}`,
        label: option.name,
        description: option.description || noDescription,
        mark: agent.renderMark(option.id, 24),
        current: option.id === agent.currentId,
        kind: "action" as const,
        onSelect: () => agent.onChange(option.id),
    }))

/** The chosen agent over the field: its name opens the agent list, its tile removes it. */
export function ComposerAgentChip({
    agent,
    anchorRef,
    phone,
    touch,
    onOpenChange,
}: {
    agent: ComposerAgent
    anchorRef: RefObject<HTMLElement | null>
    phone: boolean
    touch: boolean
    onOpenChange?: (open: boolean) => void
}) {
    const t = useT(chatChatComposerCatalog, entityUiAgentPickerCatalog)
    const [open, setOpenState] = useState(false)
    const setOpen = (next: boolean) => {
        setOpenState(next)
        onOpenChange?.(next)
    }
    const triggerRef = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const current = agent.agents.find((option) => option.id === agent.currentId) ?? null

    const agentsTitle = t("chat.chatComposer.agents")
    const noDescription = t("entityUi.agentPicker.noDescription")
    const sections = useMemo<PaletteSection[]>(
        () => [{key: "agents", title: agentsTitle, items: agentPaletteItems(agent, noDescription)}],
        [agent, agentsTitle, noDescription],
    )
    const pick = (item: PaletteItem) => {
        setOpen(false)
        item.onSelect?.()
    }
    const list = useListMenu({sections, open, onPick: pick})

    // No chip until an agent is chosen; the `/` list picks one.
    if (!current) return null

    // The composer's top row places it.
    return (
        <>
            <ComposerChip
                ref={triggerRef}
                mark={agent.renderMark(current.id, 16)}
                name={current.name}
                touch={touch || phone}
                menu={{
                    label: t("chat.chatComposer.changeAgent", {name: current.name}),
                    expanded: open,
                    onClick: () => setOpen(!open),
                }}
                remove={{
                    label: t("chat.chatComposer.removeAgent"),
                    tip: t("chat.chatComposer.removeAgentTip"),
                    tipKeys: ["⌫"],
                    onRemove: agent.onRemove,
                }}
            />
            <ComposerPopover
                open={open}
                onOpenChange={setOpen}
                anchorRef={anchorRef}
                triggerRef={triggerRef}
                phone={phone}
                title={t("chat.chatComposer.agents")}
                focusList={() => listRef.current?.focus()}
            >
                <PalettePanel
                    bare
                    touch={touch || phone}
                    hints={!touch && !phone}
                    sheet={phone}
                    listId={list.listId}
                    label={t("chat.chatComposer.agents")}
                    query={list.query}
                    sections={list.visible}
                    activeIndex={list.activeIndex}
                    optionId={list.optionId}
                    onHover={list.setActiveIndex}
                    onSelect={pick}
                    pickVerb={t("chat.chatComposer.verbSwitch")}
                    listRef={listRef}
                    onListKeyDown={list.onKeyDown}
                />
            </ComposerPopover>
        </>
    )
}
