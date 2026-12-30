import {useEffect, useRef, useState} from "react"

import {richText, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import settingsMembersTabCatalog from "@agenta/i18n/catalogs/settings.membersTab"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {useServiceAccountKeys, useServiceAccounts, type ApiKeyRow} from "@agenta/settings"
import {ApiKeysPage, ServiceAccountDetail} from "@agenta/settings-ui"
import {serverErrorMessage} from "@agenta/shared/utils"
import {LoadError} from "@agenta/ui/components/presentational"
import {Button} from "@agenta/ui/ui"

import {useProjectPermission} from "../context/useProjectPermission"

import {DeleteServiceAccountDialog} from "./DeleteServiceAccountDialog"
import {KeyRevealDialog} from "./KeyRevealDialog"
import {memberRoleLabel} from "./MemberRoleCell"
import {RevokeKeyDialog} from "./RevokeKeyDialog"
import {ServiceAccountRolePicker} from "./ServiceAccountRolePicker"
import {useOpenServiceAccount} from "./serviceAccountRoute"
import {SettingsTabSkeleton} from "./states/SettingsTabSkeleton"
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
    const offered = useServiceAccountRoles(projectId, canEdit)
    const [rolePending, setRolePending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [deleting, setDeleting] = useState(false)
    // A new key belongs to the account it was made for; it never shows under another one.
    const [createdKey, setCreatedKey] = useState<{accountId: string; secret: string} | null>(null)
    const [revoking, setRevoking] = useState<ApiKeyRow | null>(null)

    const keys = useServiceAccountKeys({
        serviceAccountId: accountId,
        canEdit,
        onCreated: (secret) => {
            setError(null)
            setCreatedKey({accountId, secret})
        },
        onError: (verb) =>
            setError(
                verb === "create"
                    ? t("settings.apiKeysTab.createError")
                    : t("settings.apiKeysTab.revokeError"),
            ),
    })

    // The list may be from the cache (it is shared, and stays fresh for a minute), so a miss in it
    // proves nothing: the list is asked again once. A miss in a list answered after this page
    // opened means the account is gone (deleted, or a stale link): the list replaces the page.
    const listAtOpen = useRef(accounts.updatedAt)
    const askedAgain = useRef(false)
    const {failed, settled, updatedAt, retry} = accounts
    useEffect(() => {
        if (account || failed || !settled) return
        if (updatedAt > listAtOpen.current) open("", {replace: true})
        else if (!askedAgain.current) {
            askedAgain.current = true
            retry()
        }
    }, [account, failed, open, retry, settled, updatedAt])

    // Only a failed list with no account to show replaces the page; with the account cached (a
    // refresh after a key create, say) the page and its dialogs stay, with the error above.
    if (!account) {
        return accounts.failed ? (
            <LoadError
                title={t("settings.serviceAccounts.loadError")}
                description=""
                onRetry={accounts.retry}
            />
        ) : (
            <SettingsTabSkeleton />
        )
    }

    return (
        <>
            {accounts.failed ? (
                <p
                    role="alert"
                    className="m-0 mb-2 flex items-center gap-2 text-meta text-destructive"
                >
                    {t("settings.serviceAccounts.loadError")}
                    <Button variant="outline" size="sm" onClick={accounts.retry}>
                        {t("common.tryAgain")}
                    </Button>
                </p>
            ) : null}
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
                        offered={offered}
                        canChange={canEdit}
                        pending={rolePending}
                        onChange={async (role) => {
                            if (role === account.role) return
                            setError(null)
                            setRolePending(true)
                            try {
                                await accounts.setRole(account, role)
                            } catch (cause) {
                                setError(
                                    serverErrorMessage(cause) ?? t("settings.membersTab.roleError"),
                                )
                            } finally {
                                setRolePending(false)
                            }
                        }}
                    />
                }
                keys={
                    <ApiKeysPage
                        serviceAccountName={account.name}
                        rows={keys.keys}
                        listing={keys.listing}
                        failed={keys.failed}
                        onRetry={keys.retry}
                        creating={keys.creating}
                        canEdit={canEdit}
                        onCreate={() => {
                            setError(null)
                            void keys.create()
                        }}
                        onDelete={(row) => {
                            setError(null)
                            setRevoking(row)
                        }}
                    />
                }
            />

            <RevokeKeyDialog
                body={
                    revoking
                        ? richText(
                              t("settings.serviceAccounts.revokeBody", {
                                  prefix: revoking.prefix,
                                  name: account.name,
                              }),
                              {code: (text) => <code className="text-code-sm">{text}</code>},
                          )
                        : null
                }
                busy={keys.deleting}
                onCancel={() => setRevoking(null)}
                onConfirm={async () => {
                    if (revoking) await keys.remove(revoking)
                    setRevoking(null)
                }}
            />

            <KeyRevealDialog
                secret={createdKey?.accountId === accountId ? createdKey.secret : null}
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
                    // The fresh list no longer holds it, so the effect above replaces the page.
                    await accounts.remove(target)
                    setDeleting(false)
                }}
            />
        </>
    )
}
