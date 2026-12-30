import {useT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import scopeCatalog from "@agenta/i18n/catalogs/ui.scope"
import {FieldSkeleton} from "@agenta/ui/composed"
import {SkeletonBlock} from "@agenta/ui/ui"

/** The connect form's outline: its own labels, and the same blocks at the same heights. */
export const ConnectFormSkeleton = ({askOwner}: {askOwner: boolean}) => {
    const t = useT(connectFormCatalog, scopeCatalog)
    return (
        <>
            <div aria-hidden className="flex items-center gap-3">
                <SkeletonBlock shape="mark" className="size-10" />
                <SkeletonBlock className="h-3.5 w-32" />
            </div>
            {/* The line under Name is the place of its error. */}
            <div className="pb-5">
                <FieldSkeleton label={t("entityUi.connectForm.name")} />
            </div>
            {askOwner ? <FieldSkeleton control="scope" label={t("ui.scope.label")} /> : null}
            <FieldSkeleton label={t("entityUi.connectForm.authMethod")} />
        </>
    )
}
