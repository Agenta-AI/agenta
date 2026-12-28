import {buildDriveTree, compareFoldersFirstByName, type DriveTreeNode} from "@agenta/entities/drive"
import type {
    AgentTemplateExportFileEntry,
    AgentTemplateExportMetadata,
    AgentTemplateExportPin,
    AgentTemplateExportPossibleSecret,
    AgentTemplateExportPreviewResult,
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
export const initialChoices = (preview: AgentTemplateExportPreviewResult): AgentExportChoices => {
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

/** The choices that still exist in a newer preview of the same agent. Parts that are new in it
 * stay unchecked, so nothing enters the package without a click. */
export const keepChoices = (
    choices: AgentExportChoices,
    {contents}: AgentTemplateExportPreviewResult,
): AgentExportChoices => {
    const kept = (chosen: ReadonlySet<string>, names: string[]) =>
        new Set(names.filter((name) => chosen.has(name)))
    return {
        ...choices,
        skills: kept(
            choices.skills,
            contents.skills.map((skill) => skill.name),
        ),
        connections: kept(
            choices.connections,
            contents.connections.map((connection) => connection.key),
        ),
        mcpServers: kept(
            choices.mcpServers,
            contents.mcp_servers.map((server) => server.name),
        ),
        automations: kept(
            choices.automations,
            contents.automations.map((automation) => automation.key),
        ),
        files: kept(
            choices.files,
            contents.agent_files
                .filter((file) => !file.is_folder && file.is_selectable)
                .map((file) => file.path),
        ),
    }
}

/** The MCP servers a connection's options name. */
const connectionServers = (
    connection: AgentTemplateExportPreviewResult["contents"]["connections"][number],
): string[] =>
    connection.options
        .map((option) => (option.kind === "mcp" ? option.server : null))
        .filter((server): server is string => Boolean(server))

/** The MCP servers a connection needs that are not checked. The server refuses such a connection. */
export const missingServers = (
    connection: AgentTemplateExportPreviewResult["contents"]["connections"][number],
    mcpServers: ReadonlySet<string>,
): string[] => connectionServers(connection).filter((server) => !mcpServers.has(server))

/** The agent files tree, plus each listed entry by path. */
export interface ExportFileTree {
    nodes: DriveTreeNode[]
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>
}

/**
 * The drive tree guesses that an empty file with no extension (`LICENSE`) is a folder. The server
 * knows: an entry it lists as a file stays a file.
 */
const keepServerFiles = (
    nodes: DriveTreeNode[],
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>,
): DriveTreeNode[] =>
    nodes
        .map((node) => {
            const entry = entries.get(node.path)
            if (node.isFolder && entry && !entry.is_folder && node.children.length === 0) {
                return {...node, isFolder: false, size: entry.size, itemCount: undefined}
            }
            return node.isFolder
                ? {...node, children: keepServerFiles(node.children, entries)}
                : node
        })
        .sort(compareFoldersFirstByName)

export const buildExportFileTree = (entries: AgentTemplateExportFileEntry[]): ExportFileTree => {
    const byPath = new Map(entries.map((entry) => [entry.path, entry]))
    return {nodes: keepServerFiles(buildDriveTree(entries), byPath), entries: byPath}
}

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

/** The files and bytes of the package that the choices already fix, against the preview limits. */
export interface PackageBudget {
    files: number
    bytes: number
    /** The checked instructions alone pass the per-file limit. */
    instructionsTooLarge: boolean
    over: boolean
}

/** plugin.json, ai.agenta/agents.json and the instructions file (empty when not included). */
const ALWAYS_WRITTEN_FILES = 3

/** The least that plugin.json and agents.json take of the total; the real files are larger. */
const MIN_MANIFEST_BYTES = 512

const utf8 = new TextEncoder()

/**
 * Counts what the server writes: the three files every package has, mcp.json when an MCP server
 * is checked, the checked skills' files and the checked agent files. Bytes are the instructions
 * (UTF-8, when included), the skills and the agent files; the server stays the final check.
 */
export const packageBudget = (
    choices: AgentExportChoices,
    preview: AgentTemplateExportPreviewResult,
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>,
): PackageBudget => {
    const {limits} = preview
    let files = ALWAYS_WRITTEN_FILES + (choices.mcpServers.size > 0 ? 1 : 0)
    let bytes = 0
    let instructionsTooLarge = false
    if (choices.includeInstructions) {
        const size = utf8.encode(preview.contents.instructions.content).length
        bytes += size
        instructionsTooLarge = size > limits.max_file_bytes
    }
    for (const skill of preview.contents.skills) {
        if (!choices.skills.has(skill.name)) continue
        files += skill.file_count
        bytes += skill.size
    }
    for (const path of choices.files) {
        files += 1
        bytes += entries.get(path)?.size ?? 0
    }
    return {
        files,
        bytes,
        instructionsTooLarge,
        over:
            instructionsTooLarge ||
            files > limits.max_files ||
            bytes + MIN_MANIFEST_BYTES > limits.max_total_bytes,
    }
}

/** Where each possible secret shows in the modal. */
export interface SecretPlacement {
    instructions: AgentTemplateExportPossibleSecret[]
    skills: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    /** Keyed by the agent file's own path, the `files/` prefix removed. */
    files: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    /** A path the modal has no row for; it shows in the notice at the top. */
    unplaced: AgentTemplateExportPossibleSecret[]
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
    const unplaced: AgentTemplateExportPossibleSecret[] = []
    for (const secret of secrets) {
        if (secret.path === instructionsPath) instructions.push(secret)
        else if (secret.path.startsWith(filesRoot))
            push(files, secret.path.slice(filesRoot.length), secret)
        else if (secret.path.startsWith("skills/") && secret.path.split("/").length > 2)
            push(skills, secret.path.split("/")[1], secret)
        else unplaced.push(secret)
    }
    return {instructions, skills, files, unplaced}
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
    preview: AgentTemplateExportPreviewResult,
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

/** What the preview scanned, for the selected files: the server refuses to export anything else. */
export const exportPin = (
    preview: AgentTemplateExportPreviewResult,
    filePaths: readonly string[],
): Required<AgentTemplateExportPin> => {
    const selected = new Set(filePaths)
    return {
        content_digest: preview.content_digest,
        agent_file_digests: Object.fromEntries(
            preview.contents.agent_files.flatMap((file) =>
                file.digest && selected.has(file.path) ? [[file.path, file.digest]] : [],
            ),
        ),
    }
}
