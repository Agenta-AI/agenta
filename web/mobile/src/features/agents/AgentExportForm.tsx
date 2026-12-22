import {useMemo, useState} from "react"

import type {
    AgentTemplateExportMetadata,
    AgentTemplateExportPreviewResult,
    AgentTemplateExportSelection,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Alert, Button, cn} from "@agenta/ui/ui"
import {DownloadSimple} from "@phosphor-icons/react"

import {AgentExportExcludedList} from "./AgentExportExcludedList"
import {AgentExportFileTree} from "./AgentExportFileTree"
import {AgentExportInstructions} from "./AgentExportInstructions"
import {cleanMetadata, metadataProblems} from "./agentExportMetadata"
import {AgentExportMetadataFields} from "./AgentExportMetadataFields"
import {AgentExportNotices} from "./AgentExportNotices"
import {AgentExportPartList} from "./AgentExportPartList"
import {AgentExportSection} from "./AgentExportSection"
import {
    buildExportFileTree,
    exportSelection,
    initialChoices,
    keepChoices,
    missingServers,
    packageBudget,
    placeSecrets,
    type AgentExportChoices,
} from "./agentExportSelection"
import {formatExportSize} from "./agentExportSize"

export interface AgentExportSubmit {
    metadata: AgentTemplateExportMetadata
    selection: Required<AgentTemplateExportSelection>
}

/** The failed action's sentence: a title, and the reason when there is one. */
export interface AgentExportActionError {
    title: string
    detail?: string
}

type PartKey = "skills" | "connections" | "mcpServers" | "automations"

/**
 * The body and the actions of the Export agent modal, for one loaded preview. It owns the
 * choices; the modal owns the requests.
 */
export const AgentExportForm = ({
    preview,
    busy,
    error,
    onExport,
    onPrepareWithBuilder,
}: {
    preview: AgentTemplateExportPreviewResult
    /** The action in flight, if any. Both actions wait while one runs. */
    busy: "export" | "builder" | null
    /** The last failed action, shown above the actions. */
    error: AgentExportActionError | null
    onExport: (submit: AgentExportSubmit) => void
    onPrepareWithBuilder: (submit: AgentExportSubmit) => void
}) => {
    const t = useT(agentsExport)
    const [choices, setChoices] = useState<AgentExportChoices>(() => initialChoices(preview))
    const [tried, setTried] = useState(false)
    // The modal reads the preview again when the agent changed; the choices carry over.
    const [shownPreview, setShownPreview] = useState(preview)
    if (preview !== shownPreview) {
        setShownPreview(preview)
        setChoices(keepChoices(choices, preview))
    }
    const {contents, limits} = preview
    const tree = useMemo(() => buildExportFileTree(contents.agent_files), [contents.agent_files])
    const secrets = useMemo(
        () => placeSecrets(preview.possible_secrets, preview.metadata.key),
        [preview.possible_secrets, preview.metadata.key],
    )
    const problems = metadataProblems(choices.metadata)
    const invalid = Object.keys(problems).length > 0
    const budget = packageBudget(choices, preview, tree.entries)

    const toggle = (key: PartKey) => (name: string, on: boolean) =>
        setChoices((current) => {
            const next = new Set(current[key])
            if (on) next.add(name)
            else next.delete(name)
            return {...current, [key]: next}
        })

    const submit = (action: (value: AgentExportSubmit) => void) => {
        setTried(true)
        // The server checks the limits again; this only stops a request it would refuse.
        if (invalid || budget.over) return
        action({
            metadata: cleanMetadata(choices.metadata),
            selection: exportSelection(choices, preview),
        })
    }

    return (
        <>
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-2">
                <AgentExportNotices
                    secretCount={preview.possible_secrets.length}
                    unplaced={secrets.unplaced}
                    note={preview.is_scan_incomplete ? preview.possible_secrets_note : null}
                />
                <AgentExportSection title={t("agents.export.details")}>
                    <AgentExportMetadataFields
                        metadata={choices.metadata}
                        problems={problems}
                        showProblems={tried}
                        onChange={(metadata) => setChoices((current) => ({...current, metadata}))}
                    />
                </AgentExportSection>
                <AgentExportInstructions
                    content={contents.instructions.content}
                    included={choices.includeInstructions}
                    onIncludedChange={(includeInstructions) =>
                        setChoices((current) => ({...current, includeInstructions}))
                    }
                    secrets={secrets.instructions}
                />
                <AgentExportPartList
                    title={t("agents.export.skills")}
                    items={contents.skills.map((skill) => ({
                        key: skill.name,
                        title: skill.name,
                        meta: t("agents.export.skillMeta", {
                            count: skill.file_count,
                            size: formatExportSize(skill.size),
                        }),
                        checked: choices.skills.has(skill.name),
                        secrets: secrets.skills.get(skill.name),
                    }))}
                    onCheckedChange={toggle("skills")}
                />
                <AgentExportPartList
                    title={t("agents.export.mcpServers")}
                    items={contents.mcp_servers.map((server) => ({
                        key: server.name,
                        title: server.name,
                        meta: server.url,
                        checked: choices.mcpServers.has(server.name),
                    }))}
                    onCheckedChange={toggle("mcpServers")}
                />
                <AgentExportPartList
                    title={t("agents.export.connections")}
                    items={contents.connections.map((connection) => {
                        const missing = missingServers(connection, choices.mcpServers)
                        return {
                            key: connection.key,
                            title: connection.key,
                            meta: connection.purpose,
                            checked: choices.connections.has(connection.key),
                            disabledReason: missing.length
                                ? t("agents.export.needsServer", {name: missing.join(", ")})
                                : null,
                        }
                    })}
                    onCheckedChange={toggle("connections")}
                />
                <AgentExportPartList
                    title={t("agents.export.automations")}
                    caption={t("agents.export.automationsHint")}
                    items={contents.automations.map((automation) => ({
                        key: automation.key,
                        title: automation.name,
                        meta: automation.summary,
                        checked: choices.automations.has(automation.key),
                    }))}
                    onCheckedChange={toggle("automations")}
                />
                <AgentExportFileTree
                    tree={tree}
                    checked={choices.files}
                    onCheckedChange={(files) => setChoices((current) => ({...current, files}))}
                    secrets={secrets.files}
                />
                <AgentExportExcludedList items={preview.excluded} />
            </div>
            <div className="flex flex-col gap-3 px-4 pb-4 pt-2">
                <div className="flex flex-col gap-0.5">
                    <span
                        data-testid="export-package-size"
                        className={cn(
                            "text-meta tabular-nums",
                            budget.over ? "text-warning" : "text-muted-foreground",
                        )}
                    >
                        {t("agents.export.packageSize", {
                            count: budget.files,
                            size: formatExportSize(budget.bytes),
                            limit: formatExportSize(limits.max_total_bytes),
                        })}
                    </span>
                    {budget.instructionsTooLarge ? (
                        <span
                            data-testid="export-instructions-too-large"
                            className="text-meta text-warning"
                        >
                            {t("agents.export.instructionsTooLarge", {
                                limit: formatExportSize(limits.max_file_bytes),
                            })}
                        </span>
                    ) : null}
                    {budget.over && !budget.instructionsTooLarge ? (
                        <span data-testid="export-over-limit" className="text-meta text-warning">
                            {t("agents.export.overLimit", {
                                max: limits.max_files,
                                limit: formatExportSize(limits.max_total_bytes),
                            })}
                        </span>
                    ) : null}
                </div>
                {error ? (
                    <Alert
                        type="error"
                        showIcon
                        data-testid="export-action-error"
                        message={error.title}
                        description={error.detail}
                    />
                ) : tried && invalid ? (
                    <p className="m-0 text-meta text-destructive">
                        {t("agents.export.fixDetails")}
                    </p>
                ) : null}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy !== null || budget.over}
                        onClick={() => submit(onPrepareWithBuilder)}
                    >
                        {t("agents.export.prepareWithBuilder")}
                    </Button>
                    <Button
                        type="button"
                        disabled={busy !== null || budget.over}
                        onClick={() => submit(onExport)}
                    >
                        <DownloadSimple aria-hidden />
                        {busy === "export"
                            ? t("agents.export.exporting")
                            : t("agents.export.exportZip")}
                    </Button>
                </div>
            </div>
        </>
    )
}
