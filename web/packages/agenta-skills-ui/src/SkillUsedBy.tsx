import {useEffect, useRef, useState, type PointerEvent} from "react"

import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ListGroup, ListRow} from "@agenta/ui/composed"
import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"

import type {SkillUsageRef} from "./types"

/** Time to go from the text to the popover. */
const LEAVE_MS = 120

/** "Used by 2 agents"; the names are in a popover, on hover or on a click, which keeps it open. */
export function SkillUsedBy({agents}: {agents: SkillUsageRef[]}) {
    const t = useT(skillsEditorCatalog)
    const [open, setOpen] = useState<"hover" | "click" | null>(null)
    // A hover must not take the focus from the field the person types in, nor give it back.
    const byHover = useRef(false)
    const leaving = useRef<number | undefined>(undefined)
    useEffect(() => () => window.clearTimeout(leaving.current), [])
    const hover = {
        onPointerEnter: (event: PointerEvent) => {
            if (event.pointerType !== "mouse") return
            window.clearTimeout(leaving.current)
            if (open === null) byHover.current = true
            setOpen((now) => now ?? "hover")
        },
        onPointerLeave: () => {
            window.clearTimeout(leaving.current)
            leaving.current = window.setTimeout(
                () => setOpen((now) => (now === "hover" ? null : now)),
                LEAVE_MS,
            )
        },
    }
    return (
        <Popover open={open !== null} onOpenChange={(next) => setOpen(next ? "click" : null)}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    {...hover}
                    onClick={(event) => {
                        // Radix would close what the hover opened.
                        event.preventDefault()
                        byHover.current = false
                        setOpen((now) => (now === "click" ? null : "click"))
                    }}
                    className="cursor-pointer rounded-sm border-0 bg-transparent p-0 font-[inherit] text-meta text-muted-foreground transition-colors duration-[var(--duration-fast)] hover:text-foreground focus-ring motion-reduce:transition-none"
                >
                    {t("skills.editor.usedBy", {count: agents.length})}
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                sideOffset={6}
                aria-label={t("skills.editor.agentsUsing")}
                className="max-h-80 w-60 overflow-y-auto p-1"
                {...hover}
                onOpenAutoFocus={(event) => byHover.current && event.preventDefault()}
                onCloseAutoFocus={(event) => byHover.current && event.preventDefault()}
            >
                <ListGroup variant="flat" label={{children: t("skills.editor.agentsUsing")}}>
                    {agents.map((agent) => (
                        <ListRow
                            key={agent.id}
                            mark={<AgentChip workflowId={agent.id} size={24} />}
                            title={agent.name || t("skills.editor.unknownAgent")}
                        />
                    ))}
                </ListGroup>
            </PopoverContent>
        </Popover>
    )
}
