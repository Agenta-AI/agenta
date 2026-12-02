import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsMemberRolesCatalog from "@agenta/i18n/catalogs/settings.memberRoles"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    SkeletonBlock,
} from "@agenta/ui/ui"

import {memberRoleLabel} from "./MemberRoleCell"
import {RolesLoadFailed} from "./RolesLoadFailed"
import type {useOfferedRoles} from "./useOfferedRoles"

/** A service account's role: a picker that applies at once, or its name for a reader. */
export const ServiceAccountRolePicker = ({
    account,
    offered,
    canChange,
    pending,
    onChange,
}: {
    account: ServiceAccount
    /** The plan's roles, without the owner role. */
    offered: ReturnType<typeof useOfferedRoles>
    canChange: boolean
    pending: boolean
    onChange: (role: string) => void
}) => {
    const t = useT(commonCatalog, settingsMemberRolesCatalog)
    const label = <span className="font-medium">{memberRoleLabel(account.role, t)}</span>
    if (!canChange) return label
    if (pending || offered.loading) {
        return <SkeletonBlock active className="h-7 w-24 rounded-control-sm" />
    }
    if (offered.failed) {
        return (
            <span className="flex flex-wrap items-center gap-3">
                {label}
                <RolesLoadFailed onRetry={offered.retry} />
            </span>
        )
    }
    if (offered.roles.length === 0) return label
    // A stored role the plan no longer offers matches no item; it shows as the placeholder.
    const known = offered.roles.includes(account.role)
    return (
        <Select value={known ? account.role : undefined} onValueChange={onChange}>
            <SelectTrigger
                size="sm"
                className="-ml-2 w-auto border-transparent bg-transparent font-medium shadow-none hover:bg-accent"
                aria-label={t("common.role")}
            >
                <SelectValue placeholder={memberRoleLabel(account.role, t)} />
            </SelectTrigger>
            <SelectContent>
                {offered.roles.map((entry) => (
                    <SelectItem key={entry} value={entry}>
                        {memberRoleLabel(entry, t)}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}
