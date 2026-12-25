import {useT} from "@agenta/i18n"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import {Banner} from "@agenta/ui/composed"

import {useItemWorkflowId, type ItemAccountContext} from "../../../../accounts/useItemAccount"

import {useRunsWithoutPerson} from "./useRunsWithoutPerson"

/** Each person's own account does not work for a run with no person: a channel, an API-key automation. */
export function NoPersonBanner({context}: {context: ItemAccountContext}) {
    const t = useT(accountsCatalog)
    if (!useRunsWithoutPerson(useItemWorkflowId(context))) return null
    return <Banner tone="warning">{t("entityUi.accounts.runsWithoutPerson")}</Banner>
}
