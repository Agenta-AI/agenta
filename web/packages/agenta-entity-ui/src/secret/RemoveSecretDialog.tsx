import {useState} from "react"

import type {AgentSecretBinding} from "@agenta/entities/secret"
import {commitAgentCredentialsAtom, workflowMolecule} from "@agenta/entities/workflow"
import {richText, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {PaneConfirmDialog} from "@agenta/ui/pane"
import {useSetAtom, useStore} from "jotai"

import {credentialsErrorText} from "./credentialsErrorText"

/** Asks before a secret attachment leaves the agent; a failure keeps the dialog open. */
export const RemoveSecretDialog = ({
    open,
    onOpenChange,
    envVar,
    revisionId,
    bindings,
    onRemoved,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    envVar: string
    revisionId: string
    bindings: AgentSecretBinding[]
    /** The new revision; absent when the attachment was already gone. */
    onRemoved: (revisionId?: string) => void
}) => {
    const t = useT(agentSecretsCatalog, commonCatalog, integrationViewsCatalog)
    const store = useStore()
    const commit = useSetAtom(commitAgentCredentialsAtom)
    const [reason, setReason] = useState<string>()

    const fail = (text: string) => {
        setReason(text)
        return false
    }
    const remove = async () => {
        const left = bindings.filter((binding) => binding.binding.name !== envVar)
        if (left.length === bindings.length) {
            onRemoved()
            return true
        }
        // The agent can change while the dialog is open (a builder edit).
        if (store.get(workflowMolecule.selectors.isDirty(revisionId)))
            return fail(t("entityUi.agentSecrets.saveOrDiscardFirst"))
        try {
            const result = await commit({revisionId, bindings: left})
            onRemoved(result.revisionId)
            return true
        } catch (cause) {
            return fail(credentialsErrorText(cause) ?? t("entityUi.agentSecrets.unableToRemove"))
        }
    }

    return (
        <PaneConfirmDialog
            open={open}
            onOpenChange={onOpenChange}
            title={richText(
                t("entityUi.integrationViews.removeTitle", {name: `<name>${envVar}</name>`}),
                {name: (text) => <span className="break-all font-mono text-label">{text}</span>},
            )}
            description={t("entityUi.agentSecrets.removeBody")}
            confirmLabel={t("common.remove")}
            tone="destructive"
            onConfirm={remove}
            errorText={reason}
        />
    )
}
