import {useCallback, useEffect, useState} from "react"

import {richText, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import settingsMembersTabCatalog from "@agenta/i18n/catalogs/settings.membersTab"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {useServiceAccountKeys, useServiceAccounts, type ApiKeyRow} from "@agenta/settings"
import {ApiKeysPage, ServiceAccountDetail} from "@agenta/settings-ui"
import {LoadError} from "@agenta/ui/components/presentational"

import {useProjectPermission} from "../context/useProjectPermission"

import {apiErrorMessage} from "./apiErrorMessage"
import {DeleteServiceAccountDialog} from "./DeleteServiceAccountDialog"
import {KeyRevealDialog} from "./KeyRevealDialog"
import {memberRoleLabel} from "./MemberRoleCell"
import {RevokeKeyDialog} from "./RevokeKeyDialog"
import {ServiceAccountRolePicker} from "./ServiceAccountRolePicker"
import {useOpenServiceAccount} from "./serviceAccountRoute"
import {useServiceAccountRoles} from "./useServiceAccountRoles"

/** One service account: role, keys and delete. The header (name, back) is the page's. */
export const ServiceAccountDetailView = ({
    projectId,
    accountId,
}: {
    projectId: string
    accountId: string
}) => {
    const t = useT(
        commonCatalog,
        settingsApiKeysTabCatalog,
        settingsMemberRolesCatalog,
        settingsMembersTabCatalog,
        settingsServiceAccountsCatalog,
    )
    const canEdit = useProjectPermission(projectId, "edit_service_accounts")
    const accounts = useServiceAccounts()
    const open = useOpenServiceAccount()
    const account = accounts.accounts.find((item) => item.id === accountId)
    const roles = useServiceAccountRoles(projectId, canEdit)
    const [rolePending, setRolePending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [deleting, setDeleting] = useState(false)
    const [createdKey, setCreatedKey] = useState<string | null>(null)
    const [pendingRevoke, setPendingRevoke] = useState<{
        row: ApiKeyRow
        resolve: (ok: boolean) => void
    } | null>(null)

    const confirmDelete = useCallback(
        (row: ApiKeyRow) => new Promise<boolean>((resolve) => setPendingRevoke({row, resolve})),
        [],
    )
    const answerRevoke = (ok: boolean) => {
        pendingRevoke?.resolve(ok)
        setPendingRevoke(null)
    }

    const keys = useServiceAccountKeys({
        serviceAccountId: accountId,
        canEdit,
        confirmDelete,
        onCreated: (secret) => {
            setError(null)
            setCreatedKey(secret)
        },
        onError: (verb) =>
            setError(
                verb === "create"
                    ? t("settings.apiKeysTab.createError")
                    : t("settings.apiKeysTab.deleteError"),
            ),
    })

    // An account that is gone (deleted elsewhere, or a stale link) sends the reader to the list.
    const missing = accounts.loaded && !account
    useEffect(() => {
        if (missing) open("")
    }, [missing, open])

    if (accounts.failed) {
        return (
            <LoadError
                title={t("settings.serviceAccounts.loadError")}
                description=""
                onRetry={accounts.retry}
            />
        )
    }
    if (!account) return null

    return (
        <>
            {error ? (
                <p role="alert" className="text-destructive m-0 mb-2 text-meta">
                    {error}
                </p>
            ) : null}
            <ServiceAccountDetail
                account={account}
                canEdit={canEdit}
                onDelete={() => setDeleting(true)}
                role={
                    <ServiceAccountRolePicker
                        account={account}
                        roles={roles}
                        canChange={canEdit}
                        pending={rolePending}
                        onChange={async (role) => {
                            if (role === account.role) return
                            setError(null)
                            setRolePending(true)
                            try {
                                await accounts.setRole(account, role)
                            } catch (cause) {
                                setError(apiErrorMessage(cause, t("settings.membersTab.roleError")))
                            } finally {
                                setRolePending(false)
                            }
                        }}
                    />
                }
                keys={
                    <ApiKeysPage
                        variant="service"
                        rows={keys.keys}
                        listing={keys.listing}
                        failed={keys.failed}
                        onRetry={keys.retry}
                        creating={keys.creating}
                        canEdit={canEdit}
                        empty={{
                            title: t("settings.serviceAccounts.keysEmptyTitle"),
                            description: t("settings.serviceAccounts.keysEmptyDescription", {
                                name: account.name,
                            }),
                        }}
                        onCreate={() => {
                            setError(null)
                            void keys.create()
                        }}
                        onDelete={(row) => {
                            setError(null)
                            void keys.remove(row)
                        }}
                    />
                }
            />

            <RevokeKeyDialog
                body={
                    pendingRevoke
                        ? richText(
                              t("settings.serviceAccounts.revokeBody", {
                                  prefix: pendingRevoke.row.prefix,
                                  name: account.name,
                              }),
                              {code: (text) => <code className="text-code-sm">{text}</code>},
                          )
                        : null
                }
                busy={keys.deleting}
                onAnswer={answerRevoke}
            />

            <KeyRevealDialog
                secret={createdKey}
                title={t("settings.serviceAccounts.revealTitle", {name: account.name})}
                facts={[
                    t("settings.serviceAccounts.revealActsAs", {
                        name: account.name,
                        role: memberRoleLabel(account.role, t),
                    }),
                    t("settings.serviceAccounts.revealKeepsWorking"),
                ]}
                onClose={() => setCreatedKey(null)}
            />

            <DeleteServiceAccountDialog
                account={deleting ? account : null}
                onClose={() => setDeleting(false)}
                onDelete={async (target) => {
                    await accounts.remove(target)
                    setDeleting(false)
                    open("")
                }}
            />
        </>
    )
}
