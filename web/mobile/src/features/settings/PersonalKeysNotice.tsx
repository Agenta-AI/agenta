import {serviceAccountsQueryAtom} from "@agenta/entities/serviceAccount"
import {richText, useT} from "@agenta/i18n"
import settingsApiKeysTabCatalog from "@agenta/i18n/catalogs/settings.apiKeysTab"
import {Alert} from "@agenta/ui/ui"
import {useAtom, useAtomValue} from "jotai"
import Link from "next/link"
import {useRouter} from "next/router"

import {useProjectPermission} from "../context/useProjectPermission"

import {ownConvertedAccount, personalKeysNoticeClosedAtom} from "./serviceIdentityNotices"

/**
 * Tells a person whose old keys the update moved where they went, until they close it. A
 * manager is sent to Service accounts; anyone else is told the account's name.
 */
export const PersonalKeysNotice = ({
    projectId,
    me,
}: {
    projectId: string
    me: {id?: string | null; email?: string | null} | null
}) => {
    const t = useT(settingsApiKeysTabCatalog)
    const router = useRouter()
    const [closed, setClosed] = useAtom(personalKeysNoticeClosedAtom)
    const canManage = useProjectPermission(projectId, "edit_service_accounts")
    const accounts = useAtomValue(serviceAccountsQueryAtom).data ?? []
    const account = closed ? undefined : ownConvertedAccount(accounts, me)
    if (!account) return null

    const description = canManage
        ? richText(t("settings.apiKeysTab.movedBody"), {
              link: (text) => (
                  <Link
                      href={{
                          pathname: router.pathname,
                          query: {...router.query, tab: "serviceAccounts"},
                      }}
                      shallow
                  >
                      {text}
                  </Link>
              ),
          })
        : t("settings.apiKeysTab.stillWorkBody", {name: account.name})

    return (
        <Alert
            type="info"
            showIcon
            closable
            onClose={() => setClosed(true)}
            message={
                canManage
                    ? t("settings.apiKeysTab.movedTitle")
                    : t("settings.apiKeysTab.stillWorkTitle")
            }
            description={description}
        />
    )
}
