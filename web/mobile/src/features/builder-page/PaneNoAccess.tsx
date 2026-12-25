import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {EmptyBlock} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {LockSimple} from "@phosphor-icons/react"

/** A tab whose item was deleted, or is not the person's to see. */
export const PaneNoAccess = () => {
    const t = useT(builderPageCatalog)
    return (
        <PaneBody>
            <EmptyBlock
                icon={<LockSimple aria-hidden />}
                title={t("builder.page.noAccess")}
                description={t("builder.page.noAccessLine")}
            />
        </PaneBody>
    )
}
