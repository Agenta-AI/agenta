import {lazy, Suspense} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"

import {ContentRail} from "@/components/ContentRail"

import {BUILDER_COMPOSER_INSET} from "../../chat/composerInset"

import {ContextChipLoading} from "./ContextChipLoading"

/** The composer's empty box with room for the chip, so nothing moves when the composer arrives. */
const ComposerBox = () => (
    <div aria-hidden className={BUILDER_COMPOSER_INSET}>
        <ContentRail>
            <div className="ag-composer-shell h-28.5 rounded-lg bg-background" />
        </ContentRail>
    </div>
)

const Composer = lazy(() =>
    import("./BuilderComposerLoading").then(
        (m) => ({default: m.BuilderComposerLoading}),
        // A failed load keeps the box: the panel around it reports its own failure.
        () => ({default: ComposerBox}),
    ),
)

/** The composer in a chunk of its own: it shows before the larger code of the chat is there. */
export const LazyBuilderComposer = () => {
    const t = useT(builderPanelCatalog)
    return (
        <Suspense fallback={<ComposerBox />}>
            <Composer
                placeholder={t("builder.panel.placeholder")}
                header={<ContextChipLoading />}
            />
        </Suspense>
    )
}
