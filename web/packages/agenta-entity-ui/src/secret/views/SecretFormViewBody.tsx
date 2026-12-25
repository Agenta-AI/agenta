import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import secretViewsCatalog from "@agenta/i18n/catalogs/entityUi.secretViews"
import {PaneBody, usePaneToast} from "@agenta/ui/pane"
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {SecretForm, useSecretForm, type SavedSecret} from "../SecretForm"

import type {SecretFormViewParams} from "./secretFormView"

const SecretFormViewBody = ({params, nav}: ViewProps<SecretFormViewParams, SavedSecret>) => {
    const t = useT(secretViewsCatalog, secretFormCatalog)
    const toast = usePaneToast()
    const form = useSecretForm({open: true, initialName: params.name, initialValue: params.value})
    useViewTitle(t("entityUi.secretForm.newSecret"))
    useViewForm({
        dirty: form.dirty,
        blocked: form.blocked,
        // The names and values the caller filled in are enough to save.
        saveWhenClean: true,
        save: async () => {
            const result = await form.submit()
            switch (result.kind) {
                case "saved":
                    toast.show({kind: "success", text: t("entityUi.secretForm.saved")})
                    nav.finish(result.secret)
                    return true
                case "slug-taken":
                    return "stay"
                case "failed":
                    return false
            }
        },
        leaveDescription: t("entityUi.secretViews.formLeaveDescription"),
        saveErrorText: t("entityUi.secretForm.saveFailed"),
    })

    return (
        <PaneBody>
            <p className="m-0 text-meta text-muted-foreground">
                {t("entityUi.secretForm.availableToEveryAgent")}
            </p>
            <SecretForm controller={form} />
        </PaneBody>
    )
}

export default SecretFormViewBody
