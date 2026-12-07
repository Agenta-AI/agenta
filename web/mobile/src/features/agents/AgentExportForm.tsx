import {useMemo, useState} from "react"

import {humanSize} from "@agenta/entities/drive"
import type {
    AgentTemplateExportMetadata,
    AgentTemplateExportPreview,
    AgentTemplateExportSelection,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {Alert, Button} from "@agenta/ui/ui"
import {DownloadSimple} from "@phosphor-icons/react"

import {AgentExportExcludedList} from "./AgentExportExcludedList"
import {AgentExportFileTree} from "./AgentExportFileTree"
import {AgentExportInstructions} from "./AgentExportInstructions"
import {AgentExportMetadataFields} from "./AgentExportMetadataFields"
import {AgentExportNotices} from "./AgentExportNotices"
import {AgentExportPartRow} from "./AgentExportPartRow"
import {AgentExportSection} from "./AgentExportSection"
import {
    buildExportFileTree,
    cleanMetadata,
    exportSelection,
    initialChoices,
    metadataProblems,
    missingServers,
    placeSecrets,
    type AgentExportChoices,
} from "./agentExportSelection"

export interface AgentExportSubmit {
    metadata: AgentTemplateExportMetadata
    selection: Required<AgentTemplateExportSelection>
}

type SetKey = "skills" | "connections" | "mcpServers" | "automations"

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
    preview: AgentTemplateExportPreview
    /** The action in flight, if any. Both actions wait while one runs. */
    busy: "export" | "builder" | null
    /** The last refused action's sentence, shown above the actions. */
    error: string | null
    onExport: (submit: AgentExportSubmit) => void
    onPrepareWithBuilder: (submit: AgentExportSubmit) => void
}) => {
    const t = useT(agentsExport)
    const [choices, setChoices] = useState<AgentExportChoices>(() => initialChoices(preview))
    const [tried, setTried] = useState(false)
    const {contents} = preview
    const tree = useMemo(() => buildExportFileTree(contents.agent_files), [contents.agent_files])
    const secrets = useMemo(
        () => placeSecrets(preview.possible_secrets, preview.metadata.key),
        [preview.possible_secrets, preview.metadata.key],
    )
    const problems = metadataProblems(choices.metadata)
    const invalid = Object.keys(problems).length > 0

    const toggle = (key: SetKey, name: string, on: boolean) =>
        setChoices((current) => {
            const next = new Set(current[key])
            if (on) next.add(name)
            else next.delete(name)
            return {...current, [key]: next}
        })

    const submit = (action: (value: AgentExportSubmit) => void) => {
        setTried(true)
        if (invalid) return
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
                    unplaced={secrets.other}
                    scanIncomplete={preview.is_scan_incomplete || contents.is_agent_files_truncated}
                    note={preview.possible_secrets_note}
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
                {contents.skills.length ? (
                    <AgentExportSection title={t("agents.export.skills")}>
                        <ul className="m-0 list-none p-0">
                            {contents.skills.map((skill) => (
                                <AgentExportPartRow
                                    key={skill.name}
                                    title={skill.name}
                                    meta={t("agents.export.skillMeta", {
                                        count: skill.file_count,
                                        size: humanSize(skill.size),
                                    })}
                                    checked={choices.skills.has(skill.name)}
                                    onCheckedChange={(on) => toggle("skills", skill.name, on)}
                                    secrets={secrets.skills.get(skill.name)}
                                />
                            ))}
                        </ul>
                    </AgentExportSection>
                ) : null}
                {contents.mcp_servers.length ? (
                    <AgentExportSection title={t("agents.export.mcpServers")}>
                        <ul className="m-0 list-none p-0">
                            {contents.mcp_servers.map((server) => (
                                <AgentExportPartRow
                                    key={server.name}
                                    title={server.name}
                                    meta={server.url}
                                    checked={choices.mcpServers.has(server.name)}
                                    onCheckedChange={(on) => toggle("mcpServers", server.name, on)}
                                />
                            ))}
                        </ul>
                    </AgentExportSection>
                ) : null}
                {contents.connections.length ? (
                    <AgentExportSection title={t("agents.export.connections")}>
                        <ul className="m-0 list-none p-0">
                            {contents.connections.map((connection) => {
                                const missing = missingServers(connection, choices.mcpServers)
                                return (
                                    <AgentExportPartRow
                                        key={connection.key}
                                        title={connection.key}
                                        meta={connection.purpose}
                                        checked={choices.connections.has(connection.key)}
                                        onCheckedChange={(on) =>
                                            toggle("connections", connection.key, on)
                                        }
                                        disabledReason={
                                            missing.length
                                                ? t("agents.export.needsServer", {
                                                      name: missing.join(", "),
                                                  })
                                                : null
                                        }
                                    />
                                )
                            })}
                        </ul>
                    </AgentExportSection>
                ) : null}
                {contents.automations.length ? (
                    <AgentExportSection
                        title={t("agents.export.automations")}
                        caption={t("agents.export.automationsHint")}
                    >
                        <ul className="m-0 list-none p-0">
                            {contents.automations.map((automation) => (
                                <AgentExportPartRow
                                    key={automation.key}
                                    title={automation.name}
                                    meta={automation.summary}
                                    checked={choices.automations.has(automation.key)}
                                    onCheckedChange={(on) =>
                                        toggle("automations", automation.key, on)
                                    }
                                />
                            ))}
                        </ul>
                    </AgentExportSection>
                ) : null}
                <AgentExportFileTree
                    tree={tree}
                    checked={choices.files}
                    onCheckedChange={(files) => setChoices((current) => ({...current, files}))}
                    secrets={secrets.files}
                    truncated={contents.is_agent_files_truncated}
                    limits={preview.limits}
                />
                <AgentExportExcludedList items={preview.excluded} />
            </div>
            <div className="flex flex-col gap-3 px-4 pb-4 pt-2">
                {error ? (
                    <Alert
                        type="error"
                        showIcon
                        data-testid="export-action-error"
                        message={t("agents.export.exportFailed")}
                        description={error}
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
                        disabled={busy !== null}
                        onClick={() => submit(onPrepareWithBuilder)}
                    >
                        {t("agents.export.prepareWithBuilder")}
                    </Button>
                    <Button type="button" disabled={busy !== null} onClick={() => submit(onExport)}>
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
