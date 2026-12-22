import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

/** The pane home's "Open in this chat" before the chat opened anything. */
export const HomeNothingOpen = () => {
    const t = useT(builderPageCatalog)
    return (
        <p className="m-0 rounded-md bg-secondary px-3 py-2.5 text-meta text-muted-foreground">
            {t("builder.page.homeNothingOpen")}
        </p>
    )
}
