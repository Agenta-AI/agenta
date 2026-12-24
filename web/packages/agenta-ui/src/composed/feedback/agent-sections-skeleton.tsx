import {cn} from "../../foundation/utils/cn"
import {SkeletonBlock} from "../../primitives/skeleton"
import {PART} from "../layout/part-metrics"

import {ListGroupSkeleton, type ListGroupSkeletonProps} from "./row-skeletons"

export type AgentSectionKey =
    | "model"
    | "instructions"
    | "integrations"
    | "mcp"
    | "skills"
    | "secrets"
    | "subagents"
    | "volumes"
    | "permissions"
    | "advanced"

const SHAPE: Record<AgentSectionKey, ListGroupSkeletonProps> = {
    model: {rows: 1, label: true},
    instructions: {rows: 1, label: true, preview: true},
    integrations: {rows: 2, label: "add", end: true},
    mcp: {rows: 1, label: "add", end: true},
    skills: {rows: 2, label: "add"},
    secrets: {rows: 1, label: "add"},
    subagents: {rows: 1, label: "add"},
    volumes: {rows: 1, label: "add"},
    permissions: {rows: 1, label: true, end: true},
    advanced: {rows: 1},
}

/** Every section, in the one order of the Agent tab. */
export const AGENT_SECTION_ORDER: readonly AgentSectionKey[] = [
    "model",
    "instructions",
    "integrations",
    "mcp",
    "skills",
    "secrets",
    "subagents",
    "volumes",
    "permissions",
    "advanced",
]

export interface AgentSectionsSkeletonProps {
    sections?: readonly AgentSectionKey[]
    /** "groups": the pane's labels and groups. "rows": the phone's one row per section. */
    layout?: "groups" | "rows"
}

/** The loading shape of the Agent tab. */
export function AgentSectionsSkeleton({
    sections = AGENT_SECTION_ORDER,
    layout = "groups",
}: AgentSectionsSkeletonProps) {
    if (layout === "rows")
        return (
            <div aria-hidden className="flex flex-col">
                {sections.map((section) => (
                    <div key={section} className={cn("flex items-center gap-3 px-2", PART.row[2])}>
                        <SkeletonBlock shape="mark" className="size-8 shrink-0" />
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="flex h-5 items-center">
                                <SkeletonBlock className="h-3.5 w-20" />
                            </span>
                            <span className="flex h-4 items-center">
                                <SkeletonBlock className="h-3 w-28" />
                            </span>
                        </div>
                    </div>
                ))}
            </div>
        )
    return (
        <div aria-hidden className="flex flex-col gap-4">
            {sections.map((section) => (
                <ListGroupSkeleton key={section} {...SHAPE[section]} />
            ))}
        </div>
    )
}
