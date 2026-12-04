import {useEffect} from "react"

export const PWA_SW_URL = "/m/sw.js"
export const PWA_SW_SCOPE = "/m/"

const syncThemeColor = () => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (!meta) return
    const color = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim()
    if (color) meta.setAttribute("content", color)
}

/**
 * Null-rendering: registers the /m service worker for PWA installability and offline fallback,
 * and keeps `<meta name="theme-color">` aligned with the active light/dark `--muted` surface.
 */
export const PwaRegistrar = () => {
    useEffect(() => {
        if (typeof window === "undefined") return

        const sw = navigator.serviceWorker
        if (sw?.register) {
            void sw
                .register(PWA_SW_URL, {scope: PWA_SW_SCOPE, updateViaCache: "none"})
                .catch(() => {
                    // Registration is best-effort: restricted webviews or private modes may refuse it.
                })
        }

        syncThemeColor()
        const observer = new MutationObserver(syncThemeColor)
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class"],
        })
        return () => observer.disconnect()
    }, [])

    return null
}
