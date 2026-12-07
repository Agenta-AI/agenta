import {useState} from "react"

import {exportAgentTemplate, toAgentTemplateExportError} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentsExport from "@agenta/i18n/catalogs/agents.export"
import {projectIdAtom} from "@agenta/shared/state"
import {downloadBlob} from "@agenta/shared/utils"
import {message} from "@agenta/ui/app-message"
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"

import {newBuilderSessionId} from "../builder/newBuilderSession"
import {useOpenBuilderWithMessage} from "../builder/openBuilderWithMessage"
import {agentPageContext, withContextLine} from "../builder/pageContext"

import {AgentExportForm, type AgentExportSubmit} from "./AgentExportForm"
import {builderExportMessage} from "./agentExportSelection"
import {agentExportPreviewQueryAtomFamily, type AgentExportRequest} from "./agentExportState"
import {AgentExportError} from "./states/AgentExportError"
import {AgentExportSkeleton} from "./states/AgentExportSkeleton"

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
    const [error, setError] = useState<string | null>(null)

    const exportZip = async ({metadata, selection}: AgentExportSubmit) => {
        if (!projectId || busy) return
        setBusy("export")
        setError(null)
        try {
            const archive = await exportAgentTemplate(projectId, {
                agent_id: request.agentId,
                metadata,
                selection,
            })
            downloadBlob([archive.blob], archive.filename, "application/zip")
            message.success(t("agents.export.downloaded", {filename: archive.filename}))
            onClose()
        } catch (caught) {
            // The modal stays open with the choices, so the person can fix what the server named.
            setError((await toAgentTemplateExportError(caught)).message)
            setBusy(null)
        }
    }

    const prepareWithBuilder = async ({metadata, selection}: AgentExportSubmit) => {
        if (busy) return
        setBusy("builder")
        setError(null)
        const agent = {id: request.agentId, name: request.name}
        const {text, executionText} = builderExportMessage({agent, metadata, selection})
        const navigated = await openBuilder({
            chatId: newBuilderSessionId(),
            text,
            executionText: withContextLine(agentPageContext(agent, false), executionText),
            agent: {id: agent.id},
        })
        if (navigated) {
            onClose()
            return
        }
        setError(t("agents.export.builderOpenFailed"))
        setBusy(null)
    }

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent
                data-testid="agent-export-modal"
                // Focus the dialog, not the Name field: a keystroke must not replace the selected name.
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    ;(event.currentTarget as HTMLElement | null)?.focus()
                }}
                className="max-h-[calc(100dvh-32px)] max-w-content-sm gap-0 overflow-hidden p-0"
            >
                <DialogHeader className="gap-1 px-4 pb-3 pt-4 pr-12">
                    <DialogTitle>{t("agents.export.title", {name: request.name})}</DialogTitle>
                    <DialogDescription>{t("agents.export.subtitle")}</DialogDescription>
                </DialogHeader>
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
                                message={preview.error.message}
                                onRetry={() => void preview.refetch()}
                            />
                        ) : (
                            <AgentExportSkeleton />
                        )}
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}
