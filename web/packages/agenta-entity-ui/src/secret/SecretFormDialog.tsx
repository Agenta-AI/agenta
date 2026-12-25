import {useState} from "react"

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

import {OwnerScopeField} from "../accounts/OwnerScopeField"
import {FormDialog} from "../shared/FormDialog"

import type {SecretOwner} from "./agentSecretRules"
import {SecretForm, useSecretForm} from "./SecretForm"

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
    const [failure, setFailure] = useState<string | null>(null)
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

    const save = async () => {
        const result = await form.submit()
        switch (result.kind) {
            case "saved":
                toast.show({kind: "success", text: t("entityUi.secretForm.saved")})
                setOpen(false)
                return
            case "failed":
                setFailure(result.reason ?? t("entityUi.secretForm.saveFailed"))
                return
            case "slug-taken":
                setFailure(null)
                return
        }
    }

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
            failure={failure}
            onSave={() => void save()}
            onClose={() => setOpen(false)}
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
