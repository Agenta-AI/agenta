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
    integrations: {rows: 2, label: true, end: true},
    mcp: {rows: 1, label: true, end: true},
    skills: {rows: 2, label: true},
    secrets: {rows: 1, label: true},
    subagents: {rows: 1, label: true},
    volumes: {rows: 1, label: true},
    permissions: {rows: 1, label: true, end: true, mark: false},
    advanced: {rows: 1, label: true},
}

/** Every section, in the one order of the Agent tab. */
const AGENT_SECTION_ORDER: readonly AgentSectionKey[] = [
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
    if (layout === "rows") return <ListGroupSkeleton rows={sections.length} lines={2} />
    return (
        <div aria-hidden className="flex flex-col gap-4">
            {sections.map((section) => (
                <ListGroupSkeleton key={section} {...SHAPE[section]} />
            ))}
        </div>
    )
}
