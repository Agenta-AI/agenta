import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {formatDate, useT} from "@agenta/i18n"
import settingsServiceAccountsCatalog from "@agenta/i18n/catalogs/settings.serviceAccounts"
import {Alert} from "@agenta/ui/ui"
import {useAtom} from "jotai"

import {conversionDate, serviceAccountsNoticeClosedAtom} from "./serviceIdentityNotices"

/** On Service accounts, where the update put the old keys, until the reader closes it. */
export const ServiceAccountsNotice = ({accounts}: {accounts: ServiceAccount[]}) => {
    const t = useT(settingsServiceAccountsCatalog)
    const [closed, setClosed] = useAtom(serviceAccountsNoticeClosedAtom)
    const date = closed ? undefined : conversionDate(accounts)
    if (!date) return null
    return (
        <Alert
            type="info"
            showIcon
            closable
            onClose={() => setClosed(true)}
            message={t("settings.serviceAccounts.movedTitle")}
            description={t("settings.serviceAccounts.movedBody", {
                date: formatDate(Date.parse(date), {dateStyle: "medium"}),
            })}
        />
    )
}
