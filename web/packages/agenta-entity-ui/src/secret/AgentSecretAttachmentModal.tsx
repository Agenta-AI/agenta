/**
 * "Attach a secret" in a dialog, for the chat's secret dock. The Agent tab opens the same form as a
 * view ({@link secretAttachView}); both read {@link useSecretAttachForm}.
 */
import type {AgentSecretBinding} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {Banner} from "@agenta/ui/composed"

import {FormDialog} from "../shared/FormDialog"

import type {AgentSecretRequestSeed, SecretOwner} from "./agentSecretRules"
import {SecretAttachFields} from "./attach/SecretAttachFields"
import {useSecretAttachForm, type SecretAttachFormOptions} from "./attach/useSecretAttachForm"
import {DIRTY_NOTICE_DELAY_MS, useHeldTrue} from "./useHeldTrue"

export interface AgentSecretAttachmentModalProps {
    open: boolean
    onClose: () => void
    /** The agent that gets the secret; the title names it. */
    agentName: string
    request?: AgentSecretRequestSeed
    bindings: AgentSecretBinding[]
    baseRevisionId: string
    editingBinding?: {index: number; value: AgentSecretBinding}
    /** Who owns a new secret until the person picks. */
    defaultOwner: SecretOwner
    /** "Create new secret" leaves the dialog for the right pane's form. */
    onCreateNew?: () => void
    dirty?: boolean
    disabled?: boolean
    canCreateSecret?: boolean
    commitBinding: SecretAttachFormOptions["commitBinding"]
    onAttached?: SecretAttachFormOptions["onAttached"]
}

const noop = () => undefined

export function AgentSecretAttachmentModal({
    open,
    onClose,
    agentName,
    request,
    bindings,
    baseRevisionId,
    editingBinding,
    defaultOwner,
    onCreateNew,
    dirty = false,
    disabled = false,
    canCreateSecret,
    commitBinding,
    onAttached,
}: AgentSecretAttachmentModalProps) {
    const t = useT(secretAttachmentCatalog, secretFormCatalog, agentSecretsCatalog)
    const form = useSecretAttachForm({
        open,
        revisionId: baseRevisionId,
        request,
        bindings,
        editingBinding,
        defaultOwner,
        dirty,
        disabled,
        canCreateSecret,
        commitBinding,
        onAttached,
    })
    const showDirtyNotice = useHeldTrue(dirty, DIRTY_NOTICE_DELAY_MS)
    const {failure} = form
    const failureText =
        failure === null
            ? null
            : failure.kind === "create"
              ? t("entityUi.secretForm.saveFailed")
              : failure.saved
                ? t("entityUi.secretAttachment.savedNotAttached", {reason: failure.reason})
                : failure.reason
    const title = editingBinding
        ? t("entityUi.secretAttachment.editTitle")
        : t("entityUi.secretAttachment.attachTitle")

    return (
        <FormDialog
            open={open}
            title={`${title} · ${agentName}`}
            saveLabel={form.submitLabel}
            saving={form.submitting}
            canSave={form.canSubmit}
            failure={failureText}
            onSave={() =>
                void form.submit().then((outcome) => {
                    if (outcome === "attached") onClose()
                })
            }
            onClose={onClose}
            onClosed={noop}
        >
            <div className="flex flex-col gap-4">
                {showDirtyNotice ? (
                    <Banner tone="warning">{t("entityUi.agentSecrets.saveOrDiscardFirst")}</Banner>
                ) : null}
                <SecretAttachFields form={form} request={request} onCreateNew={onCreateNew} />
            </div>
        </FormDialog>
    )
}
