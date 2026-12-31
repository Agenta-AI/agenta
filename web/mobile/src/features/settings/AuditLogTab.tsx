import {useProfile} from "@agenta/entities/profile"
import {AuditLogPage, useEntitlements} from "@agenta/settings-ui"
import {isBillingEnabled} from "@agenta/shared/api"

import {useBindWorkspaceMembers} from "../members/useBindWorkspaceMembers"

import {LockedEnterpriseFeatures} from "./LockedEnterpriseFeatures"
import {SeePlansButton} from "./SeePlansButton"
import type {SettingsTabProps} from "./settingsTabProps"
import {useSettingsOrg} from "./useSettingsOrg"

/** Settings > Audit Log, gated by the plan's audit entitlement and naming users from the roster. */
export const AuditLogTab = ({workspaceId, projectId}: SettingsTabProps) => {
    // Binds the actor resolver, which names a service-account actor once the members have loaded.
    useBindWorkspaceMembers()
    const {user} = useProfile()
    const {org} = useSettingsOrg(workspaceId)
    const entitlements = useEntitlements({projectId})
    return (
        <AuditLogPage
            hasAudit={entitlements.hasAudit}
            entitlementsLoading={entitlements.isLoading}
            upgradeNotice={
                // Self-hosted gets the Enterprise box; cloud keeps the plan notice.
                isBillingEnabled() ? undefined : (
                    <LockedEnterpriseFeatures features={["audit"]} screen="auditLog" />
                )
            }
            members={org.data?.default_workspace?.members}
            currentUserId={user?.id}
            upgradeAction={<SeePlansButton workspaceId={workspaceId} projectId={projectId} />}
        />
    )
}
