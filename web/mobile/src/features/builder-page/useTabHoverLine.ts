import {agentSharingQueryAtomFamily} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {useAtomValue} from "jotai"

/**
 * The tab's hover line: its name, and "Only you can see and use it in Agenta." for a private
 * agent. The tab shows its name alone (ICON-02, KIT-02), so the lock moved here.
 */
export const useTabHoverLine = (agentId: string | null, label: string) => {
    const t = useT(builderPageCatalog)
    const isPrivate =
        useAtomValue(agentSharingQueryAtomFamily(agentId ?? "")).data?.sharing.policy.visibility ===
        "private"
    return agentId && isPrivate ? `${label} · ${t("builder.page.privateAgent")}` : label
}
