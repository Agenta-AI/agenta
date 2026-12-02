import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {Button} from "@agenta/ui/ui"
import {WarningCircle} from "@phosphor-icons/react"

/** The offered roles did not load: say so where the role is picked, with Try again. */
export const RolesLoadFailed = ({onRetry}: {onRetry: () => void}) => {
    const t = useT(commonCatalog, settingsServiceAccountsCatalog)
    return (
        <span role="alert" className="flex flex-wrap items-center gap-2 text-meta">
            <span className="flex items-center gap-1.5 text-muted-foreground">
                <WarningCircle size={14} className="text-destructive" />
                {t("settings.serviceAccounts.rolesLoadError")}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                {t("common.tryAgain")}
            </Button>
        </span>
    )
}
