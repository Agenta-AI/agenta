import {useT} from "@agenta/i18n"
import drivePreviewCatalog from "@agenta/i18n/catalogs/entityUi.drivePreview"
import {LoadErrorBanner} from "@agenta/ui/composed"

/** A read that failed: a second try can work. */
export const PreviewLoadError = ({
    retry,
    retrying,
}: {
    retry: () => Promise<void>
    retrying: boolean
}) => {
    const t = useT(drivePreviewCatalog)
    return (
        <div className="px-4 pt-2">
            <LoadErrorBanner
                text={t("entityUi.drivePreview.couldNotLoad")}
                onRetry={() => void retry()}
                retrying={retrying}
            />
        </div>
    )
}
