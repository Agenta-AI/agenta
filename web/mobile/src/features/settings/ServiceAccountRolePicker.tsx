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

/** A service account's role: a picker that applies at once, or its name for a reader. */
export const ServiceAccountRolePicker = ({
    account,
    roles,
    canChange,
    pending,
    onChange,
}: {
    account: ServiceAccount
    roles: string[]
    canChange: boolean
    pending: boolean
    onChange: (role: string) => void
}) => {
    const t = useT(commonCatalog, settingsMemberRolesCatalog)
    if (pending) return <SkeletonBlock active className="h-7 w-24 rounded-control-sm" />
    if (!canChange || roles.length === 0) {
        return <span className="font-medium">{memberRoleLabel(account.role, t)}</span>
    }
    const offered = roles.includes(account.role)
    return (
        <Select value={offered ? account.role : undefined} onValueChange={onChange}>
            <SelectTrigger
                size="sm"
                className="-ml-2 w-auto border-transparent bg-transparent font-medium shadow-none hover:bg-accent"
                aria-label={t("common.role")}
            >
                <SelectValue placeholder={memberRoleLabel(account.role, t)} />
            </SelectTrigger>
            <SelectContent>
                {roles.map((entry) => (
                    <SelectItem key={entry} value={entry}>
                        {memberRoleLabel(entry, t)}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}
