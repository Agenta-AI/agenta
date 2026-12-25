import {createT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import type {PaneToast} from "@agenta/ui/pane"

const tNow = createT(connectFormCatalog)

/** The browser blocked the sign-in window, so the sign-in goes on in this tab. */
export const showPopupBlocked = (toast: PaneToast) =>
    toast.show({kind: "warning", text: tNow("entityUi.connectForm.popupBlocked")})
