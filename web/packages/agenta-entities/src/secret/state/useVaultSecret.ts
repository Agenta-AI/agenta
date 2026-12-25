/**
 * useVaultSecret — React hook over the secret molecule's atoms.
 *
 * Hook name is preserved (NOT renamed to useSecretController) so that the
 * 9 OSS consumer files migrate by changing only the import path. Same
 * identifier, same return shape, same call signature — keeps the big-bang
 * PR a mechanical refactor.
 *
 * Return shape (unchanged from OSS):
 *   - loading: boolean
 *   - secrets: LlmProvider[]                  (standard provider configs)
 *   - customRowSecrets: LlmProvider[]         (custom provider configs)
 *   - mutate: () => Promise                   (manual cache refetch; resolves when fresh)
 *   - handleModifyVaultSecret(provider)       (create/update standard)
 *   - handleDeleteVaultSecret(provider)       (delete)
 *   - handleModifyCustomVaultSecret(provider) (create/update custom)
 */

import {useCallback, useEffect, useMemo} from "react"

import {userAtom} from "@agenta/shared/state"
import type {LlmProvider} from "@agenta/shared/types"
import {firstReadFailed} from "@agenta/shared/utils"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

import type {NamedSecretRow} from "../core/types"

import {
    createCustomNamedSecretAtom,
    createCustomSecretAtom,
    createStandardSecretAtom,
    customNamedSecretsAtom,
    customSecretsAtom,
    deleteSecretAtom,
    migrateVaultKeysAtom,
    providerKeySetupDoneAtom,
    standardSecretsAtom,
    vaultMigrationAtom,
    vaultSecretsQueryAtom,
} from "./atoms"

/**
 * Hook for managing vault secrets and LLM provider keys.
 *
 * Behaviors preserved verbatim from the OSS implementation:
 *
 *   - Triggers `migrateKeys()` once when the user is authenticated and
 *     migration has not been attempted (`user && !migrating && !migrated`).
 *   - Resets the migration status to `{migrating: false, migrated: false}`
 *     on logout so a subsequent sign-in in the same session re-arms the
 *     migration.
 *   - Refetches the secrets query after each mutation succeeds.
 *   - `loading` is the union of query pending state + migration in flight
 *     + migration not yet completed.
 */
export const useVaultSecret = () => {
    const user = useAtomValue(userAtom)

    const [migrationStatus, setMigrationStatus] = useAtom(vaultMigrationAtom)
    const vaultQuery = useAtomValue(vaultSecretsQueryAtom)
    const standardSecrets = useAtomValue(standardSecretsAtom)
    const customSecrets = useAtomValue(customSecretsAtom)
    const namedSecrets = useAtomValue(customNamedSecretsAtom)

    const createStandardSecret = useSetAtom(createStandardSecretAtom)
    const createCustomSecret = useSetAtom(createCustomSecretAtom)
    const createCustomNamedSecret = useSetAtom(createCustomNamedSecretAtom)
    const deleteSecret = useSetAtom(deleteSecretAtom)
    const migrateKeys = useSetAtom(migrateVaultKeysAtom)
    const setProviderKeySetupDone = useSetAtom(providerKeySetupDoneAtom)

    useEffect(() => {
        if (user && !migrationStatus.migrating && !migrationStatus.migrated) {
            migrateKeys()
        } else if (!user && (migrationStatus.migrated || migrationStatus.migrating)) {
            // Reset migration status when user logs out so the next sign-in
            // can re-attempt migration if needed.
            setMigrationStatus({migrating: false, migrated: false})
        }
    }, [user, migrationStatus.migrating, migrationStatus.migrated, migrateKeys, setMigrationStatus])

    const handleModifyVaultSecret = useCallback(
        async (provider: LlmProvider) => {
            await createStandardSecret(provider)
            // A successful save means setup is done at least once — never re-show the connect gate.
            setProviderKeySetupDone(true)
            vaultQuery.refetch()
        },
        [createStandardSecret, vaultQuery, setProviderKeySetupDone],
    )

    const handleModifyCustomVaultSecret = useCallback(
        async (provider: LlmProvider) => {
            await createCustomSecret(provider)
            vaultQuery.refetch()
        },
        [createCustomSecret, vaultQuery],
    )

    const handleModifyNamedSecret = useCallback(
        async (secret: NamedSecretRow) => {
            const id = await createCustomNamedSecret(secret)
            vaultQuery.refetch()
            return id
        },
        [createCustomNamedSecret, vaultQuery],
    )

    const handleDeleteVaultSecret = useCallback(
        async (provider: LlmProvider) => {
            await deleteSecret(provider)
            vaultQuery.refetch()
        },
        [deleteSecret, vaultQuery],
    )

    const mutate = useCallback(() => vaultQuery.refetch(), [vaultQuery])

    const loadFailed = firstReadFailed(vaultQuery)

    // "Not migrated yet" is not a loading state: the migration only moves legacy localStorage
    // keys into the vault, and a failed or never-run migration must not hold every secret
    // picker on "Loading" (#6733 follow-up). The server list is the source of truth.
    const loading = useMemo(() => {
        return (vaultQuery.isPending && !loadFailed) || migrationStatus.migrating
    }, [vaultQuery.isPending, loadFailed, migrationStatus.migrating])

    return {
        loading,
        /** The list read failed and there is nothing cached to show. */
        loadFailed,
        fetching: vaultQuery.isFetching,
        secrets: standardSecrets,
        customRowSecrets: customSecrets,
        namedSecrets,
        mutate,
        handleModifyVaultSecret,
        handleDeleteVaultSecret,
        handleModifyCustomVaultSecret,
        handleModifyNamedSecret,
    }
}
