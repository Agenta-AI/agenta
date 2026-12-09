import {useMemo, useRef, useState, type ReactNode, type RefObject} from "react"

import {PalettePanel, type PaletteItem, type PaletteSection} from "@agenta/editor/palette"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {
    cn,
    Kbd,
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@agenta/ui/ui"
import {CaretDown, Robot, X} from "@phosphor-icons/react"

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

/** Agent rows for a list: the chip's picker and the Builder's `/`. */
export const agentPaletteItems = (agent: ComposerAgent): PaletteItem[] =>
    agent.agents.map((option) => ({
        key: `agent:${option.id}`,
        label: option.name,
        description: option.description || undefined,
        mark: agent.renderMark(option.id, 24),
        current: option.id === agent.currentId,
        kind: "action" as const,
        onSelect: () => agent.onChange(option.id),
    }))

/**
 * The agent chip over the field. Empty: a dashed "Choose an agent". Chosen: the agent's tile (a
 * remove button whose icon turns into × on hover or focus), its name and a caret that open the
 * picker. On touch the tile is not a button: the name opens the picker and a trailing × removes.
 */
export function ComposerAgentChip({
    agent,
    anchorRef,
    compact,
    touch,
    onOpenChange,
}: {
    agent: ComposerAgent
    anchorRef: RefObject<HTMLElement | null>
    compact: boolean
    touch: boolean
    onOpenChange?: (open: boolean) => void
}) {
    const t = useT(chatChatComposerCatalog)
    const [open, setOpenState] = useState(false)
    const setOpen = (next: boolean) => {
        setOpenState(next)
        onOpenChange?.(next)
    }
    const triggerRef = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const current = agent.agents.find((option) => option.id === agent.currentId) ?? null

    const agentsTitle = t("chat.chatComposer.agents")
    const sections = useMemo<PaletteSection[]>(
        () => [{key: "agents", title: agentsTitle, items: agentPaletteItems(agent)}],
        [agent, agentsTitle],
    )
    const pick = (item: PaletteItem) => {
        setOpen(false)
        item.onSelect?.()
    }
    const list = useListMenu({sections, open, onPick: pick})

    const chipBase =
        "inline-flex h-6 min-w-0 items-center rounded-sm text-meta text-foreground"
    const name = current ? (
        <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen(!open)}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={t("chat.chatComposer.changeAgent", {name: current.name})}
            className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent pl-1.5 pr-1.5 font-medium text-inherit focus-ring"
        >
            <span className="truncate">{current.name}</span>
            {touch ? null : <CaretDown aria-hidden className="ag-caret size-3 shrink-0" />}
        </button>
    ) : (
        <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen(!open)}
            aria-haspopup="listbox"
            aria-expanded={open}
            className={cn(
                chipBase,
                "cursor-pointer gap-1 border border-dashed border-border bg-transparent px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-ring",
            )}
        >
            <Robot className="size-3" aria-hidden />
            {t("chat.chatComposer.chooseAgent")}
        </button>
    )

    return (
        <div className="flex px-2 pt-2">
            {current ? (
                <span className={cn(chipBase, "max-w-full bg-secondary pl-1")}>
                    {touch ? (
                        <span className="flex size-4 shrink-0">{agent.renderMark(current.id, 16)}</span>
                    ) : (
                        <RemoveTile
                            mark={agent.renderMark(current.id, 16)}
                            label={t("chat.chatComposer.removeAgent")}
                            tip={t("chat.chatComposer.removeAgentTip")}
                            onRemove={agent.onRemove}
                        />
                    )}
                    {name}
                    {touch ? (
                        <button
                            type="button"
                            onClick={agent.onRemove}
                            aria-label={t("chat.chatComposer.removeAgent")}
                            className="relative mr-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground after:absolute after:-inset-2.5 after:content-['']"
                        >
                            <X size={12} aria-hidden />
                        </button>
                    ) : null}
                </span>
            ) : (
                name
            )}
            <ComposerPopover
                open={open}
                onOpenChange={setOpen}
                anchorRef={anchorRef}
                triggerRef={triggerRef}
                compact={compact}
                instant
                title={t("chat.chatComposer.agents")}
                focusList={() => listRef.current?.focus()}
            >
                <PalettePanel
                    bare
                    touch={touch}
                    sheet={compact}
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
        </div>
    )
}

/** The chosen agent's tile: hover or focus turns its icon into × and a press removes the agent. */
function RemoveTile({
    mark,
    label,
    tip,
    onRemove,
}: {
    mark: ReactNode
    label: string
    tip: string
    onRemove: () => void
}) {
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        onClick={onRemove}
                        aria-label={label}
                        className="group/tile relative flex size-4 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-sm border-0 bg-transparent p-0 focus-ring"
                    >
                        <span className="flex size-4 transition-[opacity,transform] duration-fast group-hover/tile:scale-60 group-hover/tile:opacity-0 group-focus-visible/tile:scale-60 group-focus-visible/tile:opacity-0 motion-reduce:transition-none">
                            {mark}
                        </span>
                        <span
                            aria-hidden
                            className="absolute inset-0 flex scale-60 items-center justify-center rounded-sm bg-foreground/10 text-foreground opacity-0 transition-[opacity,transform] duration-fast group-hover/tile:scale-100 group-hover/tile:opacity-100 group-focus-visible/tile:scale-100 group-focus-visible/tile:opacity-100 motion-reduce:transition-none"
                        >
                            <X size={10} />
                        </span>
                    </button>
                </TooltipTrigger>
                <TooltipContent>
                    <span className="flex items-center gap-1.5">
                        {tip}
                        <Kbd>⌫</Kbd>
                    </span>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
