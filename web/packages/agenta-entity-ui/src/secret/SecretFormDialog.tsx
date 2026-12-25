import {useRef, useState} from "react"

import {
    personalNamedSecretsAtom,
    useVaultSecret,
    type NamedSecretRow,
} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import secretFormSheetCatalog from "@agenta/i18n/catalogs/settings.secretFormSheet"
import {usePaneToast} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"

import {FormDialog} from "../shared/FormDialog"

import type {SecretOwner} from "./agentSecretRules"
import {SecretForm, useSecretForm} from "./SecretForm"
import {OwnerScopeField} from "../accounts/OwnerScopeField"

const TOAST_ID = "secret-form"

export interface SecretFormDialogProps {
    /** The secret to edit; absent creates one. */
    secretId?: string
    /** The owners a new secret may take, narrowest first; more than one asks who can use it. */
    owners?: readonly SecretOwner[]
    /** The dialog has closed: the host drops it. */
    onClosed: () => void
}

/** Create or edit a secret in a dialog, or a bottom sheet on a phone. */
export const SecretFormDialog = ({secretId, owners, onClosed}: SecretFormDialogProps) => {
    const t = useT(commonCatalog, secretFormSheetCatalog, secretFormCatalog)
    const toast = usePaneToast()
    const {namedSecrets} = useVaultSecret()
    const ownSecrets = useAtomValue(personalNamedSecretsAtom)
    const [open, setOpen] = useState(true)
    // Read once: a refetch while the form is open must not swap the row under the person.
    const [secret] = useState<NamedSecretRow | null>(
        () =>
            (secretId
                ? [...namedSecrets, ...ownSecrets].find((row) => row.id === secretId)
                : undefined) ?? null,
    )
    const [chosenOwner, setOwner] = useState<SecretOwner>(owners?.[0] ?? "project")
    // An edit keeps the row's owner; a new secret takes the chosen one.
    const owner = owners?.includes(chosenOwner) ? chosenOwner : (owners?.[0] ?? "project")
    const form = useSecretForm({
        open: true,
        initialSecret: secret,
        ownerKind: (secret ? secret.ownerKind : owner) === "user" ? "user" : undefined,
    })

    const close = () => {
        toast.dismiss(TOAST_ID)
        setOpen(false)
    }
    const save = async () => {
        toast.dismiss(TOAST_ID)
        const result = await form.submit()
        switch (result.kind) {
            case "saved":
                toast.show({kind: "success", text: t("entityUi.secretForm.saved")})
                setOpen(false)
                return
            case "failed":
                toast.show({
                    id: TOAST_ID,
                    kind: "error",
                    text: result.reason ?? t("entityUi.secretForm.saveFailed"),
                    pinned: true,
                    action: {label: t("common.retry"), onSelect: () => void saveRef.current()},
                })
                return
            case "slug-taken":
                return
        }
    }

    // Retry saves the form as it is now.
    const saveRef = useRef(save)
    saveRef.current = save

    return (
        <FormDialog
            open={open}
            title={
                secret
                    ? t("settings.secretFormSheet.editTitle")
                    : t("settings.secretFormSheet.createSecret")
            }
            saveLabel={secret ? t("common.save") : t("settings.secretFormSheet.createSecret")}
            saving={form.saving}
            canSave={form.canSave}
            onSave={() => void save()}
            onClose={close}
            onClosed={onClosed}
        >
            <div className="flex flex-col gap-4">
                <SecretForm
                    controller={form}
                    nameHelp={t("settings.secretFormSheet.description")}
                />
                {!secret && owners && owners.length > 1 ? (
                    <OwnerScopeField
                        owners={owners}
                        value={owner}
                        onChange={setOwner}
                        notes={{
                            me: t("settings.secretFormSheet.onlyMeNote"),
                            project: t("settings.secretFormSheet.everyoneNote"),
                        }}
                    />
                ) : null}
            </div>
        </FormDialog>
    )
}
