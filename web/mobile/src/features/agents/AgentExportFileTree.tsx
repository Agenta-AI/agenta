import {useMemo, useState} from "react"

import {humanSize, type DriveTreeNode} from "@agenta/entities/drive"
import type {
    AgentTemplateExportFileEntry,
    AgentTemplateExportPossibleSecret,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Button, Checkbox, CollapseCaret, cn} from "@agenta/ui/ui"
import {File, Folder, Warning} from "@phosphor-icons/react"

import {AgentExportSecretHint} from "./AgentExportSecretHint"
import {AgentExportSection} from "./AgentExportSection"
import {
    checkedSize,
    disabledReason,
    folderCheckState,
    secretFolders,
    selectableLeaves,
    toggleLeaves,
    type ExportFileTree,
} from "./agentExportSelection"

/** Folders open on first show when the listing is this small; a larger one starts closed. */
const OPEN_ALL_UP_TO = 100

interface TreeContext {
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>
    leaves: ReadonlyMap<string, string[]>
    checked: ReadonlySet<string>
    open: ReadonlySet<string>
    secrets: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    secretFolders: ReadonlySet<string>
    toggleOpen: (path: string) => void
    toggle: (node: DriveTreeNode) => void
    texts: {open: (name: string) => string; close: (name: string) => string; none: string}
}

const TreeRows = ({nodes, ctx}: {nodes: DriveTreeNode[]; ctx: TreeContext}) => (
    <ul className="m-0 flex list-none flex-col p-0">
        {nodes.map((node) => {
            const leaves = ctx.leaves.get(node.path) ?? []
            const reason = disabledReason(node, ctx.entries)
            const disabled = reason !== null || leaves.length === 0
            const state = node.isFolder
                ? folderCheckState(leaves, ctx.checked)
                : ctx.checked.has(node.path)
            const isOpen = ctx.open.has(node.path)
            const caption = reason || (node.isFolder && disabled ? ctx.texts.none : null)
            const marked = node.isFolder
                ? ctx.secretFolders.has(node.path)
                : ctx.secrets.has(node.path)
            return (
                <li key={node.path} className="flex min-w-0 flex-col">
                    <div className="flex min-h-control-sm min-w-0 items-center gap-1.5">
                        {node.isFolder && node.children.length > 0 ? (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={
                                    isOpen ? ctx.texts.close(node.name) : ctx.texts.open(node.name)
                                }
                                onClick={() => ctx.toggleOpen(node.path)}
                            >
                                <CollapseCaret open={isOpen} />
                            </Button>
                        ) : (
                            <span aria-hidden className="size-control-xs shrink-0" />
                        )}
                        <label
                            className={cn(
                                "flex min-w-0 flex-1 items-center gap-2",
                                disabled ? "cursor-not-allowed" : "cursor-pointer",
                            )}
                        >
                            <Checkbox
                                aria-label={node.path}
                                checked={disabled ? false : state}
                                disabled={disabled}
                                onCheckedChange={() => ctx.toggle(node)}
                            />
                            {node.isFolder ? (
                                <Folder
                                    size={16}
                                    aria-hidden
                                    className="shrink-0 text-muted-foreground"
                                />
                            ) : (
                                <File
                                    size={16}
                                    aria-hidden
                                    className="shrink-0 text-muted-foreground"
                                />
                            )}
                            <span
                                className={cn(
                                    "min-w-0 flex-1 truncate text-body",
                                    disabled ? "text-muted-foreground" : "text-foreground",
                                )}
                                title={node.path}
                            >
                                {node.name}
                            </span>
                            {marked ? (
                                <Warning size={14} aria-hidden className="shrink-0 text-warning" />
                            ) : null}
                            {node.isFolder ? null : (
                                <span className="shrink-0 text-meta tabular-nums text-muted-foreground">
                                    {humanSize(node.size ?? 0)}
                                </span>
                            )}
                        </label>
                    </div>
                    {caption || (!node.isFolder && marked) ? (
                        <div className="flex flex-col gap-0.5 pb-1 pl-12">
                            {caption ? (
                                <span className="text-meta text-muted-foreground">{caption}</span>
                            ) : null}
                            {node.isFolder ? null : (
                                <AgentExportSecretHint secrets={ctx.secrets.get(node.path)} />
                            )}
                        </div>
                    ) : null}
                    {node.isFolder && isOpen && node.children.length > 0 ? (
                        <div className="pl-5">
                            <TreeRows nodes={node.children} ctx={ctx} />
                        </div>
                    ) : null}
                </li>
            )
        })}
    </ul>
)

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
    truncated,
    limits,
}: {
    tree: ExportFileTree
    checked: ReadonlySet<string>
    onCheckedChange: (next: Set<string>) => void
    secrets: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    truncated: boolean
    limits: {max_files: number; max_total_bytes: number}
}) => {
    const t = useT(agentsExport)
    const {leaves, folders} = useMemo(() => indexTree(tree.nodes, tree.entries), [tree])
    const [open, setOpen] = useState<Set<string>>(
        () => new Set(tree.entries.size <= OPEN_ALL_UP_TO ? folders : []),
    )
    const marked = useMemo(() => secretFolders(secrets), [secrets])
    const size = checkedSize(checked, tree.entries)
    const over = size > limits.max_total_bytes || checked.size > limits.max_files

    const ctx: TreeContext = {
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
        texts: {
            open: (name) => t("agents.export.openFolder", {name}),
            close: (name) => t("agents.export.closeFolder", {name}),
            none: t("agents.export.nothingSelectable"),
        },
    }

    return (
        <AgentExportSection
            title={t("agents.export.agentFiles")}
            caption={t("agents.export.agentFilesHint")}
            end={
                tree.nodes.length ? (
                    <span
                        data-testid="export-files-total"
                        className={cn(
                            "shrink-0 text-meta tabular-nums",
                            over ? "text-warning" : "text-muted-foreground",
                        )}
                    >
                        {t("agents.export.filesSelected", {
                            count: checked.size,
                            size: humanSize(size),
                            limit: humanSize(limits.max_total_bytes),
                        })}
                    </span>
                ) : null
            }
        >
            {tree.nodes.length ? (
                <div className="rounded-md bg-muted p-1.5">
                    <TreeRows nodes={tree.nodes} ctx={ctx} />
                </div>
            ) : (
                <p className="m-0 text-meta text-muted-foreground">
                    {t("agents.export.noAgentFiles")}
                </p>
            )}
            {over ? (
                <p className="m-0 text-meta text-warning">
                    {t("agents.export.filesOverLimit", {
                        max: limits.max_files,
                        limit: humanSize(limits.max_total_bytes),
                    })}
                </p>
            ) : null}
            {truncated ? (
                <p className="m-0 text-meta text-muted-foreground">
                    {t("agents.export.filesTruncated")}
                </p>
            ) : null}
        </AgentExportSection>
    )
}
