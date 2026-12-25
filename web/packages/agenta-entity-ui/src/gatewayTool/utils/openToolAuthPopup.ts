import {createT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import {getAgentaApiUrl, getAgentaWebUrl} from "@agenta/shared/api"
import type {PaneToast} from "@agenta/ui/pane"

import {consentPopupFeatures} from "../../shared/consentPopupFeatures"

const tNow = createT(connectFormCatalog)

const trustedOrigins = () => {
    const origins = new Set<string>([window.location.origin])
    for (const url of [getAgentaApiUrl(), getAgentaWebUrl()]) {
        if (!url) continue
        try {
            origins.add(new URL(url).origin)
        } catch {
            // An invalid env URL adds no origin.
        }
    }
    return origins
}

/** Open a provider's auth popup; `onDone` fires once. `null` means blocked, so the tab redirected. */
export const openToolAuthPopup = (redirectUrl: string, onDone: () => void, toast: PaneToast) => {
    const popup = window.open(redirectUrl, "tools_oauth", consentPopupFeatures(window))
    if (!popup) {
        toast.show({kind: "info", text: tNow("entityUi.connectForm.popupBlocked")})
        window.location.assign(redirectUrl)
        return null
    }
    const origins = trustedOrigins()
    const cleanup = () => {
        window.removeEventListener("message", handler)
        clearInterval(pollTimer)
    }
    const done = () => {
        cleanup()
        window.focus()
        onDone()
    }
    const handler = (event: MessageEvent) => {
        if (event.data?.type === "tools:oauth:complete" && origins.has(event.origin)) done()
    }
    window.addEventListener("message", handler)
    const pollTimer = setInterval(() => {
        if (popup.closed) done()
    }, 1000)
    return cleanup
}
