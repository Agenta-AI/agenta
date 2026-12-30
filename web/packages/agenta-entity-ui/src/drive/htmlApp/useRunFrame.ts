/** Hands the bridge to the app's first document, and stops the app when another one loads. */
import {useCallback, useEffect, useRef, useState} from "react"

import {isFrameNavigated, type HtmlAppHost} from "@agenta/entities/drive"

export function useRunFrame(host: HtmlAppHost) {
    const frameRef = useRef<HTMLIFrameElement>(null)
    const attachedRef = useRef<HTMLIFrameElement | null>(null)
    const [stopped, setStopped] = useState(false)

    const stop = useCallback(() => {
        host.detach()
        setStopped(true)
    }, [host])
    const resume = useCallback(() => setStopped(false), [])

    useEffect(() => () => host.detach(), [host])

    // The hello goes to "*" (the frame is an opaque origin), so a later load means someone else's
    // document would get the bridge port. Each page we assemble gets a new iframe, so a second
    // load on the same element is never ours.
    const onLoad = useCallback(() => {
        const frame = frameRef.current
        if (!frame) return
        if (attachedRef.current === frame) {
            stop()
            return
        }
        attachedRef.current = frame
        host.attach(frame)
    }, [host, stop])

    // The wrapper reports the app's own frame loading a second document (see `buildRunFrame`).
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const wrapper = frameRef.current?.contentWindow
            if (!wrapper || event.source !== wrapper || !isFrameNavigated(event.data)) return
            stop()
        }
        window.addEventListener("message", onMessage)
        return () => window.removeEventListener("message", onMessage)
    }, [stop])

    return {frameRef, onLoad, stopped, resume}
}
