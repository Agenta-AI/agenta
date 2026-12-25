import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentActionsCatalog from "@agenta/i18n/catalogs/entityUi.agentActions"
import {PaneConfirmDialog, PaneLayoutProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Field, Input} from "@agenta/ui/ui"
import {atom, useAtom} from "jotai"

import {FormDialog} from "../shared/FormDialog"

/** `run` writes and shows its own failure, with Retry; the dialog closes once it settles. */
export type AgentActionRequest =
    | {kind: "rename"; name: string; run: (name: string) => Promise<unknown>}
    | {kind: "archive"; name: string; run: () => Promise<unknown>}

/** The agent action that waits for an answer. It stays while its dialog leaves the screen. */
export const agentActionRequestAtom = atom<{open: boolean; request: AgentActionRequest} | null>(
    null,
)

/** The rename and archive dialogs of every agent menu. Mounted once, beside the providers. */
export const AgentActionHost = () => {
    const t = useT(agentActionsCatalog)
    const phone = useIsPhone()
    const [shown, setShown] = useAtom(agentActionRequestAtom)
    if (!shown) return null
    const {open, request} = shown
    const close = () => setShown((last) => last && {...last, open: false})
    switch (request.kind) {
        case "rename":
            return (
                <RenameAgentDialog
                    open={open}
                    request={request}
                    onClose={close}
                    onClosed={() => setShown(null)}
                />
            )
        case "archive":
            return (
                // Outside every pane: the window decides between a dialog and a sheet.
                <PaneLayoutProvider layout={{kind: phone ? "phone" : "page"}}>
                    <PaneConfirmDialog
                        open={open}
                        onOpenChange={close}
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
