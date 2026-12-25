import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {FieldSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewTitle} from "@agenta/ui/view-stack"

/** "New secret" while its code loads: the help line and the fields. */
export const SecretFormLoading = () => {
    const t = useT(secretFormCatalog)
    useViewTitle(t("entityUi.secretForm.newSecret"))
    return (
        <PaneBody>
            <p className="m-0 text-meta text-muted-foreground">
                {t("entityUi.secretForm.availableToEveryAgent")}
            </p>
            <FieldSkeleton label={t("entityUi.secretForm.name")} />
            <FieldSkeleton label={t("entityUi.secretForm.value")} />
        </PaneBody>
    )
}
