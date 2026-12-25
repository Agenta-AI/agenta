import type {doneState} from "@agenta/entities/secret"
import {createT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"

const t = createT(providerConnectionCatalog)

/** Why the connection form cannot save now, or null when it can. */
export const saveBlocked = ({
    done,
    credentialFilled,
    keyOnly,
    checking,
    name,
    models,
    savedChoiceKept,
}: {
    done: ReturnType<typeof doneState>
    credentialFilled: boolean
    /** One key is the whole credential. */
    keyOnly: boolean
    /** A key check runs for an edited credential. */
    checking: boolean
    name: string
    models: {total: number; checked: number}
    /** An edit that leaves a saved model choice as it was keeps it, even with none checked. */
    savedChoiceKept: boolean
}): string | null => {
    if (!name.trim()) return t("entityUi.providerConnection.gateName")
    if (!credentialFilled)
        return keyOnly
            ? t("entityUi.providerConnection.gateCredential")
            : t("entityUi.providerConnection.gateFields")
    if (checking) return t("entityUi.providerConnection.gateChecking")
    if (!done.enabled)
        return done.note === "testFirst" && keyOnly
            ? t("entityUi.providerConnection.gateNotChecked")
            : t("entityUi.providerConnection.gateKeyMustWork")
    // An endpoint that lists no models saves with none.
    if (models.total > 0 && models.checked === 0 && !savedChoiceKept)
        return t("entityUi.providerConnection.gateModel")
    return null
}
