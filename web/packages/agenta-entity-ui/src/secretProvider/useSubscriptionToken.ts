import {useCallback, useState} from "react"

import {
    type OrganizationSecretProjects,
    type SecretOwnerScope,
    createSubscriptionConnectionAtom,
    refreshVaultSecretsAtom,
    setSubscriptionTokenAtom,
    subscriptionIsReady,
    subscriptionProviderName,
    subscriptionTokenErrorText,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {invalidateAgentRequirements} from "@agenta/entities/workflow"
import {createT} from "@agenta/i18n"
import subscriptionSignInCatalog from "@agenta/i18n/catalogs/entityUi.subscriptionSignIn"
import {extractApiErrorMessage} from "@agenta/shared/utils"
import {useSetAtom} from "jotai"

import {organizationRefusal} from "./useOrganizationProjectsDraft"

const tNow = createT(subscriptionSignInCatalog)

/** Every `claude setup-token` value starts with this. */
const SETUP_TOKEN_PREFIX = "sk-ant-oat"

/**
 * The token in a pasted text, or null when it is not a setup token. A setup token never contains
 * whitespace. A terminal that wraps the long token can add spaces where the lines break, and the
 * password field hides them, so they are removed.
 */
export const setupTokenOf = (pasted: string): string | null => {
    const token = pasted.replace(/\s/g, "")
    return token.startsWith(SETUP_TOKEN_PREFIX) ? token : null
}

/** A pasted token: create the connection if needed, store the token, reuse the row on retry. */
export const useSubscriptionToken = ({
    provider,
    connection = null,
    scope = "project",
    projects,
    organizationName = "",
}: {
    provider: string
    connection?: ProviderConnection | null
    /** `organization` creates and stores an organization connection. */
    scope?: SecretOwnerScope
    /** Who may use a new organization connection; every project when absent. */
    projects?: OrganizationSecretProjects
    /** For the organization refusal messages. */
    organizationName?: string
}) => {
    const createSubscriptionConnection = useSetAtom(createSubscriptionConnectionAtom)
    const setSubscriptionToken = useSetAtom(setSubscriptionTokenAtom)
    const organization = scope === "organization"
    const refreshVault = useSetAtom(refreshVaultSecretsAtom)

    const [value, setValue] = useState("")
    const [checking, setChecking] = useState(false)
    const [error, setError] = useState<string | null>(null)
    // A connection this hook created, until a stored token makes the vault list it.
    const [createdId, setCreatedId] = useState<string | null>(null)
    const [replacing, setReplacing] = useState(false)

    const name = connection?.name || subscriptionProviderName(provider)
    // The old token works until a new one is stored.
    const ready = subscriptionIsReady(connection?.subscription)
    // A failed replacement keeps the steps open on its error.
    const connected = ready && !replacing
    const token = setupTokenOf(value)
    const canSubmit = !!token && !checking

    /** Resolves true when the token is stored. */
    const submit = useCallback(async (): Promise<boolean> => {
        if (!canSubmit || !token) return false
        setChecking(true)
        setError(null)
        let created = false
        try {
            let secretId = connection?.id ?? createdId
            if (!secretId) {
                secretId = await createSubscriptionConnection({provider, name, scope, projects})
                setCreatedId(secretId)
                created = true
            }
            // Resolves once the vault refetch reports the connection ready.
            await setSubscriptionToken({secretId, token, scope})
            // A new token can fix an agent without a new revision.
            void invalidateAgentRequirements()
            setCreatedId(null)
            setReplacing(false)
            setValue("")
            return true
        } catch (caught) {
            // So a refused token still leaves the row where the next surface finds it.
            if (created) void refreshVault()
            setError(
                (organization && organizationRefusal(caught, organizationName)) ||
                    subscriptionTokenErrorText(caught) ||
                    extractApiErrorMessage(caught) ||
                    tNow("entityUi.subscriptionSignIn.couldNotStoreToken"),
            )
            return false
        } finally {
            setChecking(false)
        }
    }, [
        canSubmit,
        connection?.id,
        createSubscriptionConnection,
        createdId,
        name,
        provider,
        refreshVault,
        setSubscriptionToken,
        token,
        scope,
        projects,
        organization,
        organizationName,
    ])

    const onChange = useCallback((next: string) => {
        setValue(next)
        setError(null)
    }, [])

    /** Open the steps on a connected connection. The old token stays until a new one is stored. */
    const replace = useCallback(() => {
        setValue("")
        setError(null)
        setReplacing(true)
    }, [])

    /** Close the steps without storing anything. */
    const reset = useCallback(() => {
        setValue("")
        setError(null)
        setReplacing(false)
    }, [])

    return {
        name,
        value,
        onChange,
        canSubmit,
        checking,
        error,
        ready,
        connected,
        replacing: ready && replacing,
        submit,
        replace,
        reset,
    }
}

export type SubscriptionTokenState = ReturnType<typeof useSubscriptionToken>
