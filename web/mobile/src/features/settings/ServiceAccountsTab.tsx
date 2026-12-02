import {useBindWorkspaceMembers} from "../members/useBindWorkspaceMembers"

import {ServiceAccountDetailView} from "./ServiceAccountDetailView"
import {useOpenServiceAccountId} from "./serviceAccountRoute"
import {ServiceAccountsListView} from "./ServiceAccountsListView"
import type {SettingsTabProps} from "./settingsTabProps"

/** Service accounts of the project: the list, or one account when `?account=` names it. */
export const ServiceAccountsTab = ({projectId}: SettingsTabProps) => {
    // "Created by" names members; the list of them loads here.
    useBindWorkspaceMembers()
    const accountId = useOpenServiceAccountId()
    return accountId ? (
        <ServiceAccountDetailView projectId={projectId} accountId={accountId} />
    ) : (
        <ServiceAccountsListView projectId={projectId} />
    )
}
