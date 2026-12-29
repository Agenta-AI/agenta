import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {EmptyBlock} from "@agenta/ui/composed"
import {TrashIcon as Trash} from "@agenta/ui/icons"
import {PaneBody} from "@agenta/ui/pane"
import {LockSimple} from "@phosphor-icons/react"

/** An agent tab with nothing to show: the agent was deleted, or the reader lost access to it. */
export const PaneNoAccess = ({reason}: {reason: "deleted" | "no-access"}) => {
    const t = useT(builderPageCatalog)
    return (
        <PaneBody>
            {reason === "deleted" ? (
                <EmptyBlock
                    icon={<Trash aria-hidden />}
                    title={t("builder.page.agentDeleted")}
                    description={t("builder.page.agentDeletedLine")}
                />
            ) : (
                <EmptyBlock
                    icon={<LockSimple aria-hidden />}
                    title={t("builder.page.noAccess")}
                    description={t("builder.page.noAccessLine")}
                />
            )}
        </PaneBody>
    )
}
