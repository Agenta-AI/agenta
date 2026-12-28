import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentActionsCatalog from "@agenta/i18n/catalogs/entityUi.agentActions"
import {PaneConfirmDialog, PaneLayoutProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Field, Input} from "@agenta/ui/ui"

import {FormDialog} from "../shared/FormDialog"

import type {AgentActionRequest} from "./AgentActionHost"

/** The dialog that a waiting agent action asks for. */
export const AgentActionDialog = ({
    open,
    request,
    onClose,
    onClosed,
}: {
    open: boolean
    request: AgentActionRequest
    onClose: () => void
    onClosed: () => void
}) => {
    const t = useT(agentActionsCatalog)
    const phone = useIsPhone()
    switch (request.kind) {
        case "rename":
            return (
                <RenameAgentDialog
                    open={open}
                    request={request}
                    onClose={onClose}
                    onClosed={onClosed}
                />
            )
        case "archive":
            return (
                // Outside every pane: the window decides between a dialog and a sheet.
                <PaneLayoutProvider layout={{kind: phone ? "phone" : "page"}}>
                    <PaneConfirmDialog
                        open={open}
                        onOpenChange={onClose}
                        title={
                            request.name
                                ? t("entityUi.agentActions.archiveTitle", {name: request.name})
                                : t("entityUi.agentActions.archiveTitleUnnamed")
                        }
                        description={t("entityUi.agentActions.archiveConfirm")}
                        confirmLabel={t("entityUi.agentActions.archive")}
                        tone="destructive"
                        onConfirm={async () => {
                            await request.run()
                        }}
                    />
                </PaneLayoutProvider>
            )
    }
}

const RenameAgentDialog = ({
    open,
    request,
    onClose,
    onClosed,
}: {
    open: boolean
    request: Extract<AgentActionRequest, {kind: "rename"}>
    onClose: () => void
    onClosed: () => void
}) => {
    const t = useT(agentActionsCatalog, commonCatalog)
    const [name, setName] = useState(request.name)
    const [saving, setSaving] = useState(false)
    const save = async () => {
        if (saving) return
        const next = name.trim()
        // A blank or unchanged name closes with no save.
        if (next && next !== request.name) {
            setSaving(true)
            await request.run(next)
            setSaving(false)
        }
        onClose()
    }
    return (
        <FormDialog
            open={open}
            title={t("entityUi.agentActions.renameAgent")}
            saveLabel={t("entityUi.agentActions.rename")}
            saving={saving}
            canSave
            onSave={() => void save()}
            onClose={onClose}
            onClosed={onClosed}
        >
            <form
                onSubmit={(event) => {
                    event.preventDefault()
                    void save()
                }}
            >
                <Field label={t("common.name")}>
                    <Input
                        autoFocus
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                    />
                </Field>
            </form>
        </FormDialog>
    )
}
