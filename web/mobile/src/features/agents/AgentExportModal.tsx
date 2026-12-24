import {useState} from "react"

import {exportAgentTemplate, toAgentTemplateExportError} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {projectIdAtom} from "@agenta/shared/state"
import {downloadBlob} from "@agenta/shared/utils"
import {message} from "@agenta/ui/app-message"
import {useAtomValue} from "jotai"

import {newBuilderSessionId} from "../builder/newBuilderSession"
import {useOpenBuilderWithMessage} from "../builder/openBuilderWithMessage"
import {agentPageContext, withContextLine} from "../builder/pageContext"

import {builderExportMessage} from "./agentExportBuilderMessage"
import {AgentExportDialog} from "./AgentExportDialog"
import {exportErrorText} from "./agentExportErrors"
import {
    AgentExportForm,
    type AgentExportActionError,
    type AgentExportSubmit,
} from "./AgentExportForm"
import {exportPin} from "./agentExportSelection"
import {agentExportPreviewQueryAtomFamily, type AgentExportRequest} from "./agentExportState"
import {AgentExportError} from "./states/AgentExportError"
import {AgentExportSkeleton} from "./states/AgentExportSkeleton"

/** What the Builder's page context calls the agent; English on purpose, the model reads it. */
const BUILDER_AGENT_LABEL = "Selected agent"

/**
 * Export agent: a preview of the package, the parts and files to put in it, then a `.zip` download
 * or a hand-off to the Builder, which prepares a shareable template from the same choices.
 */
export const AgentExportModal = ({
    request,
    onClose,
}: {
    request: AgentExportRequest
    onClose: () => void
}) => {
    const t = useT(agentsExport)
    const projectId = useAtomValue(projectIdAtom)
    const preview = useAtomValue(agentExportPreviewQueryAtomFamily(request.agentId))
    const openBuilder = useOpenBuilderWithMessage(request.base)
    const [busy, setBusy] = useState<"export" | "builder" | null>(null)
    const [error, setError] = useState<AgentExportActionError | null>(null)

    /** A sentence safe to show for a failed request: never the raw body of an unknown response. */
    const errorSentence = (caught: unknown): string => {
        const text = exportErrorText(caught)
        if (text.kind === "server") return text.message
        if (text.kind === "changed") return t("agents.export.errorChanged")
        if (text.kind === "notFound") return t("agents.export.errorNotFound")
        if (text.kind === "forbidden") return t("agents.export.errorForbidden")
        if (text.kind === "invalidRequest") return t("agents.export.errorInvalidRequest")
        return t("agents.export.errorUnexpected")
    }

    const exportZip = async ({metadata, selection}: AgentExportSubmit) => {
        if (!projectId || busy || !preview.data) return
        setBusy("export")
        setError(null)
        try {
            const archive = await exportAgentTemplate(projectId, {
                agent_id: request.agentId,
                metadata,
                selection,
                pin: exportPin(preview.data, selection.include_agent_file_paths),
            })
            downloadBlob([archive.blob], archive.filename, "application/zip")
            message.success(t("agents.export.downloaded", {filename: archive.filename}))
            onClose()
        } catch (caught) {
            // The modal stays open with the choices, so the person can fix what the server named.
            const failure = await toAgentTemplateExportError(caught)
            // A failed read keeps the old preview, whose digests the server refuses again.
            const refreshed =
                exportErrorText(failure).kind === "changed" && (await preview.refetch()).isSuccess
            setError(
                refreshed
                    ? {
                          title: t("agents.export.changedTitle"),
                          detail: t("agents.export.changedBody"),
                      }
                    : {title: t("agents.export.exportFailed"), detail: errorSentence(failure)},
            )
            setBusy(null)
        }
    }

    const prepareWithBuilder = async ({metadata, selection}: AgentExportSubmit) => {
        if (busy) return
        setBusy("builder")
        setError(null)
        const {text, executionText} = builderExportMessage({
            agentId: request.agentId,
            metadata,
            selection,
        })
        const navigated = await openBuilder({
            chatId: newBuilderSessionId(),
            text,
            executionText: withContextLine(
                // A fixed label: the agent's name is editable, so it stays out of the model text.
                agentPageContext({id: request.agentId, name: BUILDER_AGENT_LABEL}, false),
                executionText,
            ),
            agent: {id: request.agentId},
        })
        if (navigated) {
            onClose()
            return
        }
        setError({title: t("agents.export.builderOpenFailed")})
        setBusy(null)
    }

    return (
        <AgentExportDialog name={request.name} onClose={onClose}>
            {preview.data ? (
                <AgentExportForm
                    preview={preview.data}
                    busy={busy}
                    error={error}
                    onExport={(submit) => void exportZip(submit)}
                    onPrepareWithBuilder={(submit) => void prepareWithBuilder(submit)}
                />
            ) : (
                <div className="px-4 pb-4">
                    {preview.isError ? (
                        <AgentExportError
                            message={errorSentence(preview.error)}
                            onRetry={() => void preview.refetch()}
                        />
                    ) : (
                        <AgentExportSkeleton />
                    )}
                </div>
            )}
        </AgentExportDialog>
    )
}
