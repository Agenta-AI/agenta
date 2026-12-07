import {useMemo, useState} from "react"

import type {DriveTreeNode} from "@agenta/entities/drive"
import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"

import {AgentExportFileTreeRows, type AgentExportTreeContext} from "./AgentExportFileTreeRows"
import {AgentExportSection} from "./AgentExportSection"
import {
    secretFolders,
    selectableLeaves,
    toggleLeaves,
    type ExportFileTree,
} from "./agentExportSelection"

/** Folders open on first show when the listing is this small; a larger one starts closed. */
const OPEN_ALL_UP_TO = 100

/** Every folder path of the tree, and the checkable leaf files under each node. */
const indexTree = (nodes: DriveTreeNode[], entries: ExportFileTree["entries"]) => {
    const leaves = new Map<string, string[]>()
    const folders: string[] = []
    const visit = (list: DriveTreeNode[]) => {
        for (const node of list) {
            if (node.isFolder) {
                folders.push(node.path)
                visit(node.children)
            }
            leaves.set(node.path, selectableLeaves(node, entries))
        }
    }
    visit(nodes)
    return {leaves, folders}
}

/**
 * The agent's files as a tree. Nothing is checked by default; a folder checks the files under it
 * that can be exported, and only leaf file paths are ever sent.
 */
export const AgentExportFileTree = ({
    tree,
    checked,
    onCheckedChange,
    secrets,
}: {
    tree: ExportFileTree
    checked: ReadonlySet<string>
    onCheckedChange: (next: Set<string>) => void
    secrets: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
}) => {
    const t = useT(agentsExport)
    const {leaves, folders} = useMemo(() => indexTree(tree.nodes, tree.entries), [tree])
    const [open, setOpen] = useState<Set<string>>(
        () => new Set(tree.entries.size <= OPEN_ALL_UP_TO ? folders : []),
    )
    const marked = useMemo(() => secretFolders(secrets), [secrets])

    const ctx: AgentExportTreeContext = {
        entries: tree.entries,
        leaves,
        checked,
        open,
        secrets,
        secretFolders: marked,
        toggleOpen: (path) =>
            setOpen((current) => {
                const next = new Set(current)
                if (next.has(path)) next.delete(path)
                else next.add(path)
                return next
            }),
        toggle: (node) => onCheckedChange(toggleLeaves(leaves.get(node.path) ?? [], checked)),
    }

    return (
        <AgentExportSection
            title={t("agents.export.agentFiles")}
            caption={t("agents.export.agentFilesHint")}
        >
            {tree.nodes.length ? (
                <div className="rounded-md bg-muted p-1.5">
                    <AgentExportFileTreeRows nodes={tree.nodes} ctx={ctx} />
                </div>
            ) : (
                <p className="m-0 text-meta text-muted-foreground">
                    {t("agents.export.noAgentFiles")}
                </p>
            )}
        </AgentExportSection>
    )
}
