import {buildDriveTree, type DriveTreeNode} from "@agenta/entities/drive"
import type {
    AgentTemplateExportFileEntry,
    AgentTemplateExportMetadata,
    AgentTemplateExportPossibleSecret,
    AgentTemplateExportPreview,
    AgentTemplateExportSelection,
} from "@agenta/entities/workflow"

/** What the person picked in the export modal. Agent files hold leaf file paths only. */
export interface AgentExportChoices {
    metadata: AgentTemplateExportMetadata
    includeInstructions: boolean
    skills: ReadonlySet<string>
    connections: ReadonlySet<string>
    mcpServers: ReadonlySet<string>
    automations: ReadonlySet<string>
    files: ReadonlySet<string>
}

/** The parts the preview includes by default; no agent file is checked by default. */
export const initialChoices = (preview: AgentTemplateExportPreview): AgentExportChoices => {
    const {contents} = preview
    const picked = <T extends {is_included_by_default: boolean}>(
        items: T[],
        name: (item: T) => string,
    ) => new Set(items.filter((item) => item.is_included_by_default).map(name))
    return {
        metadata: {...preview.metadata},
        includeInstructions: contents.instructions.is_included_by_default,
        skills: picked(contents.skills, (skill) => skill.name),
        connections: picked(contents.connections, (connection) => connection.key),
        mcpServers: picked(contents.mcp_servers, (server) => server.name),
        automations: picked(contents.automations, (automation) => automation.key),
        files: new Set(),
    }
}

/** The MCP servers a connection's options name. */
export const connectionServers = (
    connection: AgentTemplateExportPreview["contents"]["connections"][number],
): string[] =>
    connection.options
        .map((option) => (option.kind === "mcp" ? option.server : null))
        .filter((server): server is string => Boolean(server))

/** The MCP servers a connection needs that are not checked. The server refuses such a connection. */
export const missingServers = (
    connection: AgentTemplateExportPreview["contents"]["connections"][number],
    mcpServers: ReadonlySet<string>,
): string[] => connectionServers(connection).filter((server) => !mcpServers.has(server))

/** The agent files tree, plus each listed entry by path. */
export interface ExportFileTree {
    nodes: DriveTreeNode[]
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>
}

export const buildExportFileTree = (entries: AgentTemplateExportFileEntry[]): ExportFileTree => ({
    nodes: buildDriveTree(entries),
    entries: new Map(entries.map((entry) => [entry.path, entry])),
})

/** Null when the row can be checked; the server's reason when it cannot. */
export const disabledReason = (
    node: DriveTreeNode,
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>,
): string | null => {
    const entry = entries.get(node.path)
    if (entry && !entry.is_selectable) return entry.reason ?? ""
    return null
}

/** Every checkable leaf file under a node (the node itself when it is a file). */
export const selectableLeaves = (
    node: DriveTreeNode,
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>,
): string[] => {
    if (disabledReason(node, entries) !== null) return []
    if (!node.isFolder) return entries.has(node.path) ? [node.path] : []
    return node.children.flatMap((child) => selectableLeaves(child, entries))
}

export type CheckState = boolean | "indeterminate"

/** A folder is checked when all its checkable files are, partial when some are. */
export const folderCheckState = (leaves: string[], checked: ReadonlySet<string>): CheckState => {
    if (leaves.length === 0) return false
    const count = leaves.filter((path) => checked.has(path)).length
    if (count === 0) return false
    return count === leaves.length ? true : "indeterminate"
}

/** A fully checked folder clears its files; any other folder checks all of them. */
export const toggleLeaves = (leaves: string[], checked: ReadonlySet<string>): Set<string> => {
    const next = new Set(checked)
    const all = leaves.length > 0 && leaves.every((path) => next.has(path))
    for (const path of leaves) {
        if (all) next.delete(path)
        else next.add(path)
    }
    return next
}

/** The listed size of the checked files. */
export const checkedSize = (
    checked: ReadonlySet<string>,
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>,
): number => {
    let total = 0
    for (const path of checked) total += entries.get(path)?.size ?? 0
    return total
}

/** Where each possible secret shows in the modal. */
export interface SecretPlacement {
    instructions: AgentTemplateExportPossibleSecret[]
    skills: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    /** Keyed by the agent file's own path, the `files/` prefix removed. */
    files: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    /** A path the modal has no row for; it shows in the notice at the top. */
    other: AgentTemplateExportPossibleSecret[]
}

const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key)
    if (list) list.push(value)
    else map.set(key, [value])
}

/**
 * Places each match by its package-relative path. `key` is the key the preview used, not an edited
 * one: the paths were built with it.
 */
export const placeSecrets = (
    secrets: AgentTemplateExportPossibleSecret[],
    key: string,
): SecretPlacement => {
    const agentRoot = `ai.agenta/agents/${key}/`
    const instructionsPath = `${agentRoot}AGENTS.md`
    const filesRoot = `${agentRoot}files/`
    const instructions: AgentTemplateExportPossibleSecret[] = []
    const skills = new Map<string, AgentTemplateExportPossibleSecret[]>()
    const files = new Map<string, AgentTemplateExportPossibleSecret[]>()
    const other: AgentTemplateExportPossibleSecret[] = []
    for (const secret of secrets) {
        if (secret.path === instructionsPath) instructions.push(secret)
        else if (secret.path.startsWith(filesRoot))
            push(files, secret.path.slice(filesRoot.length), secret)
        else if (secret.path.startsWith("skills/") && secret.path.split("/").length > 2)
            push(skills, secret.path.split("/")[1], secret)
        else other.push(secret)
    }
    return {instructions, skills, files, other}
}

/** Paths of the agent files with a match, folders included, so a closed folder shows the mark. */
export const secretFolders = (files: ReadonlyMap<string, unknown>): Set<string> => {
    const folders = new Set<string>()
    for (const path of files.keys()) {
        for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
            folders.add(path.slice(0, slash))
        }
    }
    return folders
}

const sorted = (values: ReadonlySet<string>) => [...values].sort()

/** The explicit selection both the download and the Builder hand-off send. */
export const exportSelection = (
    choices: AgentExportChoices,
    preview: AgentTemplateExportPreview,
): Required<AgentTemplateExportSelection> => {
    const connections = preview.contents.connections.filter(
        (connection) =>
            choices.connections.has(connection.key) &&
            missingServers(connection, choices.mcpServers).length === 0,
    )
    return {
        include_instructions: choices.includeInstructions,
        include_skill_names: sorted(choices.skills),
        include_connection_keys: connections.map((connection) => connection.key).sort(),
        include_mcp_server_names: sorted(choices.mcpServers),
        include_automation_keys: sorted(choices.automations),
        include_agent_file_paths: sorted(choices.files),
    }
}

export const TEMPLATE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const TEMPLATE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/

export type MetadataProblem = "required" | "keyFormat" | "versionFormat"

/** The first problem of each metadata field, matching the server's rules. */
export const metadataProblems = (
    metadata: AgentTemplateExportMetadata,
): Partial<Record<keyof AgentTemplateExportMetadata, MetadataProblem>> => {
    const problems: Partial<Record<keyof AgentTemplateExportMetadata, MetadataProblem>> = {}
    for (const field of ["key", "name", "version", "description"] as const) {
        if (!metadata[field].trim()) problems[field] = "required"
    }
    if (!problems.key && !TEMPLATE_KEY_PATTERN.test(metadata.key)) problems.key = "keyFormat"
    if (!problems.version && !TEMPLATE_VERSION_PATTERN.test(metadata.version))
        problems.version = "versionFormat"
    return problems
}

/** The metadata as sent: names and descriptions trimmed. */
export const cleanMetadata = (
    metadata: AgentTemplateExportMetadata,
): AgentTemplateExportMetadata => ({
    key: metadata.key.trim(),
    name: metadata.name.trim(),
    version: metadata.version.trim(),
    description: metadata.description.trim(),
})

/**
 * The Builder's first message. English on purpose: the model reads it, and it names the exact
 * tool arguments.
 */
export const builderExportMessage = ({
    agent,
    metadata,
    selection,
}: {
    agent: {id: string; name: string}
    metadata: AgentTemplateExportMetadata
    selection: Required<AgentTemplateExportSelection>
}): {text: string; executionText: string} => ({
    text: `Prepare "${agent.name}" as a shareable template.`,
    executionText: [
        `Prepare the agent "${agent.name}" (id ${agent.id}) as a shareable template.`,
        "Call export_agent_package with these arguments, then follow the create-template skill on the files it writes:",
        JSON.stringify({agent: agent.id, metadata, selection}, null, 2),
    ].join("\n\n"),
})
