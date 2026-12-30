import {useCallback, useMemo, useState} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {commitAgentCredentialsAtom, workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentSecretsCatalog from "@agenta/i18n/catalogs/entityUi.agentSecrets"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import paneCatalog from "@agenta/i18n/catalogs/ui.pane"
import {Banner} from "@agenta/ui/composed"
import {PaneBody, PaneFooter, useIsPanePhone, usePaneToast} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {
    useViewForm,
    useViewHeader,
    useViewTitle,
    ViewFooterStart,
    type ViewProps,
    type ViewSaveResult,
} from "@agenta/ui/view-stack"
import {Trash, Vault} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

import {useAgentConfigWriter} from "../../DrillInView/SchemaControls/agentTemplate/useAgentConfigWriter"
import {FooterReason} from "../../DrillInView/SchemaControls/agentTemplate/views/FooterReason"
import {RemovedItemState} from "../../DrillInView/SchemaControls/agentTemplate/views/RemovedItemState"
import {SecretAttachFields} from "../attach/SecretAttachFields"
import {
    useSecretAttachForm,
    type SecretAttachFormOptions,
    type SecretAttachOutcome,
} from "../attach/useSecretAttachForm"
import {RemoveSecretDialog} from "../RemoveSecretDialog"
import {findSecretBinding, readSecretBindings} from "../secretBindings"
import {DIRTY_NOTICE_DELAY_MS, useHeldTrue} from "../useHeldTrue"

import type {SecretAttachViewParams} from "./secretAttachView"

const SAVE_RESULT: Record<SecretAttachOutcome, ViewSaveResult> = {
    attached: true,
    failed: false,
    "field-error": "stay",
}

const SecretAttachViewBody = ({params, target, nav}: ViewProps<SecretAttachViewParams>) => {
    const t = useT(
        secretAttachmentCatalog,
        secretViewsCatalog,
        secretFormCatalog,
        agentSecretsCatalog,
        integrationViewsCatalog,
        commonCatalog,
        paneCatalog,
    )
    const toast = usePaneToast()
    const phone = useIsPanePhone()
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {permissions, onWorkflowRevisionCommitted} = useDrillInUI()
    const canEditSecrets = permissions?.canEditSecrets ?? false
    const commit = useSetAtom(commitAgentCredentialsAtom)
    const agentDirty = useAtomValue(workflowMolecule.selectors.isDirty(writer.revisionId))
    const showDirtyHint = useHeldTrue(agentDirty, DIRTY_NOTICE_DELAY_MS)
    const bindings = useMemo(() => readSecretBindings(writer.agent), [writer.agent])
    // Found by its variable in the list as it is now, so a builder save under the open view never
    // puts another attachment here.
    const editing = params.envVar ? findSecretBinding(bindings, params.envVar) : undefined
    const removed = Boolean(params.envVar) && !editing
    const committed = !writer.revisionId.startsWith("local-")
    const locked = writer.readOnly || !canEditSecrets
    const [removing, setRemoving] = useState(false)

    const commitBinding = useCallback<SecretAttachFormOptions["commitBinding"]>(
        async ({baseRevisionId, credential, editIndex}) => {
            const next = [...bindings]
            if (editIndex === undefined) next.push(credential)
            else next[editIndex] = credential
            const result = await commit({revisionId: baseRevisionId, bindings: next})
            onWorkflowRevisionCommitted?.(result.revisionId)
            return result
        },
        [bindings, commit, onWorkflowRevisionCommitted],
    )

    const form = useSecretAttachForm({
        open: true,
        revisionId: writer.revisionId,
        request: params.request,
        bindings,
        editingBinding: editing,
        initialMode: params.initialMode,
        defaultOwner: params.owner ?? "user",
        dirty: agentDirty,
        disabled: locked,
        canCreateSecret: canEditSecrets,
        commitBinding,
    })
    const creating = form.choice.kind === "new"

    useViewTitle(params.envVar ?? t("entityUi.secretAttachment.attachTitle"), {
        mono: params.envVar !== undefined,
    })
    useViewHeader({
        menu:
            editing && committed && !locked
                ? [
                      {
                          key: "remove",
                          label: t("entityUi.integrationViews.removeFromAgent"),
                          icon: <Trash />,
                          tone: "destructive",
                          onSelect: () => setRemoving(true),
                      },
                  ]
                : undefined,
    })
    const blockedReason = (): string | null => {
        if (!committed) return t("entityUi.agentSecrets.saveAgentFirst")
        if (!agentDirty) return form.missing
        // Most of the time an auto-save is about to end this; the person acts only when it does not.
        return showDirtyHint ? t("entityUi.agentSecrets.saveOrDiscardFirst") : t("ui.pane.saving")
    }
    useViewForm({
        // Leaving asks only after the person picked a secret or changed the variable.
        dirty: form.dirty && !locked && !removed,
        // A new attachment can open filled in (what the agent asked for), and so can one that
        // needs setup (a match for the missing secret).
        saveWhenClean: params.envVar && !form.setup ? undefined : true,
        leaveDescription: t("entityUi.secretViews.attachLeaveDescription"),
        blocked: blockedReason(),
        save: async () => {
            const outcome = await form.submit()
            if (outcome === "attached" && creating)
                toast.show({kind: "success", text: t("entityUi.secretForm.saved")})
            return SAVE_RESULT[outcome]
        },
        saveLabel: form.submitLabel,
        actionRow: locked || removed ? false : undefined,
    })

    const back = () => void nav.back()
    if (removed)
        return (
            <RemovedItemState
                icon={<Vault />}
                message={t("entityUi.secretViews.removedState")}
                onBack={back}
            />
        )
    if (locked)
        return (
            <PaneBody>
                <Banner tone="neutral">
                    {canEditSecrets
                        ? t("entityUi.agentSecrets.agentReadOnly")
                        : t("entityUi.agentSecrets.cannotEdit")}
                </Banner>
                <PaneFooter>
                    <Button variant="outline" onClick={back}>
                        {t("common.back")}
                    </Button>
                </PaneFooter>
            </PaneBody>
        )
    return (
        <PaneBody>
            <SecretAttachFields form={form} request={params.request} />
            {showDirtyHint && !phone ? (
                <ViewFooterStart>
                    <FooterReason>{t("entityUi.agentSecrets.saveOrDiscardFirst")}</FooterReason>
                </ViewFooterStart>
            ) : null}
            <RemoveSecretDialog
                open={removing}
                onOpenChange={setRemoving}
                envVar={params.envVar ?? ""}
                revisionId={writer.revisionId}
                bindings={bindings}
                onRemoved={(revisionId) => {
                    if (revisionId) onWorkflowRevisionCommitted?.(revisionId)
                    nav.cancel()
                }}
            />
        </PaneBody>
    )
}

export default SecretAttachViewBody
