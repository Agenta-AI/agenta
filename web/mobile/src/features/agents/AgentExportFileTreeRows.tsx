import type {DriveTreeNode} from "@agenta/entities/drive"
import type {
    AgentTemplateExportFileEntry,
    AgentTemplateExportPossibleSecret,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Button, Checkbox, CollapseCaret, cn} from "@agenta/ui/ui"
import {File, Folder, Warning} from "@phosphor-icons/react"

import {AgentExportSecretHint} from "./AgentExportSecretHint"
import {disabledReason, folderCheckState} from "./agentExportSelection"
import {formatExportSize} from "./agentExportSize"

/** What every row of the tree reads; built once by `AgentExportFileTree`. */
export interface AgentExportTreeContext {
    entries: ReadonlyMap<string, AgentTemplateExportFileEntry>
    leaves: ReadonlyMap<string, string[]>
    checked: ReadonlySet<string>
    open: ReadonlySet<string>
    secrets: ReadonlyMap<string, AgentTemplateExportPossibleSecret[]>
    secretFolders: ReadonlySet<string>
    toggleOpen: (path: string) => void
    toggle: (node: DriveTreeNode) => void
}

/** The rows of one tree level; an open folder draws its own level under it. */
export const AgentExportFileTreeRows = ({
    nodes,
    ctx,
}: {
    nodes: DriveTreeNode[]
    ctx: AgentExportTreeContext
}) => {
    const t = useT(agentsExport)
    return (
        <ul className="m-0 flex list-none flex-col p-0">
            {nodes.map((node) => {
                const leaves = ctx.leaves.get(node.path) ?? []
                const reason = disabledReason(node, ctx.entries)
                const disabled = reason !== null || leaves.length === 0
                const state = node.isFolder
                    ? folderCheckState(leaves, ctx.checked)
                    : ctx.checked.has(node.path)
                const isOpen = ctx.open.has(node.path)
                const caption =
                    reason ||
                    (node.isFolder && disabled ? t("agents.export.nothingSelectable") : null)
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
                                        isOpen
                                            ? t("agents.export.closeFolder", {name: node.name})
                                            : t("agents.export.openFolder", {name: node.name})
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
                                    <Warning
                                        size={14}
                                        aria-hidden
                                        className="shrink-0 text-warning"
                                    />
                                ) : null}
                                {node.isFolder ? null : (
                                    <span className="shrink-0 text-meta tabular-nums text-muted-foreground">
                                        {formatExportSize(node.size ?? 0)}
                                    </span>
                                )}
                            </label>
                        </div>
                        {caption || (!node.isFolder && marked) ? (
                            <div className="flex flex-col gap-0.5 pb-1 pl-12">
                                {caption ? (
                                    <span className="text-meta text-muted-foreground">
                                        {caption}
                                    </span>
                                ) : null}
                                {node.isFolder ? null : (
                                    <AgentExportSecretHint secrets={ctx.secrets.get(node.path)} />
                                )}
                            </div>
                        ) : null}
                        {node.isFolder && isOpen && node.children.length > 0 ? (
                            <div className="pl-5">
                                <AgentExportFileTreeRows nodes={node.children} ctx={ctx} />
                            </div>
                        ) : null}
                    </li>
                )
            })}
        </ul>
    )
}
