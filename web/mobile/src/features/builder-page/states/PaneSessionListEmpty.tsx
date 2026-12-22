import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

/** The Sessions pane tab's list when the agent has no sessions; "New session" sits above it. */
export const PaneSessionListEmpty = () => {
    const t = useT(builderPageCatalog)
    return (
        <p className="m-0 px-2 py-2 text-body text-muted-foreground">
            {t("builder.page.noSessions")}
        </p>
    )
}
