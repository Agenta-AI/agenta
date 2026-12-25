import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {Banner} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"

/** A pane tab whose content did not load: one line with Retry. */
export const PaneLoadFailed = ({
    text,
    onRetry,
    retrying,
}: {
    text: string
    onRetry: () => void
    retrying?: boolean
}) => {
    const t = useT(builderPageCatalog)
    return (
        <PaneBody>
            <Banner
                tone="destructive"
                actions={[{label: t("builder.page.retry"), onSelect: onRetry, busy: retrying}]}
            >
                {text}
            </Banner>
        </PaneBody>
    )
}
