import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import skillsEditorCatalog from "@agenta/i18n/catalogs/skills.editor"
import {ListGroup, ListRow} from "@agenta/ui/composed"
import {Popover, PopoverContent, PopoverTrigger} from "@agenta/ui/ui"

import type {SkillUsageRef} from "./types"

/** "Used by 2 agents"; the names are in a popover. */
export function SkillUsedBy({agents}: {agents: SkillUsageRef[]}) {
    const t = useT(skillsEditorCatalog)
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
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
            >
                <ListGroup variant="flat" aria-label={t("skills.editor.agentsUsing")}>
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
