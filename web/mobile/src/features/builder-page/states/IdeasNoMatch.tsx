import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

/** "More ideas" when no idea matches the search in the picked category. */
export const IdeasNoMatch = () => {
    const t = useT(builderPageCatalog)
    return (
        <p className="m-0 px-1 py-1 text-body text-muted-foreground">
            {t("builder.page.noIdeaMatches")}
        </p>
    )
}
