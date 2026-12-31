import {useState} from "react"

import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import {useServiceAccounts} from "@agenta/settings"
import {ServiceAccountsPage} from "@agenta/settings-ui"

import {useProjectPermission} from "../context/useProjectPermission"

import {CreateServiceAccountDialog} from "./CreateServiceAccountDialog"
import {DeleteServiceAccountDialog} from "./DeleteServiceAccountDialog"
import {memberRoleLabel} from "./MemberRoleCell"
import {useOpenServiceAccount} from "./serviceAccountRoute"
import {ServiceAccountsNotice} from "./ServiceAccountsNotice"

/** The list of the project's service accounts. Read only without `edit_service_accounts`. */
export const ServiceAccountsListView = ({projectId}: {projectId: string}) => {
    const t = useT(settingsMemberRolesCatalog)
    const canEdit = useProjectPermission(projectId, "edit_service_accounts")
    const accounts = useServiceAccounts()
    const open = useOpenServiceAccount()
    const [creating, setCreating] = useState(false)
    const [deleting, setDeleting] = useState<ServiceAccount | null>(null)

    return (
        <>
            <ServiceAccountsPage
                accounts={accounts.accounts}
                loading={accounts.loading}
                failed={accounts.failed}
                onRetry={accounts.retry}
                canEdit={canEdit}
                onCreate={() => setCreating(true)}
                onOpen={(account) => open(account.id)}
                onDelete={setDeleting}
                roleLabel={(role) => memberRoleLabel(role, t)}
                notice={<ServiceAccountsNotice accounts={accounts.accounts} />}
            />
            <CreateServiceAccountDialog
                open={creating}
                projectId={projectId}
                onClose={() => setCreating(false)}
                onCreate={async (input) => {
                    const created = await accounts.create(input)
                    setCreating(false)
                    open(created.id)
                }}
            />
            <DeleteServiceAccountDialog
                account={deleting}
                onClose={() => setDeleting(null)}
                onDelete={async (account) => {
                    await accounts.remove(account)
                    setDeleting(null)
                }}
            />
        </>
    )
}
