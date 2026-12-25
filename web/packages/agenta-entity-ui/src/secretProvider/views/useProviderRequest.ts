import {useEffect, useRef} from "react"

/** What asked for a provider (a chat card), told once how it ended. */
export interface ProviderRequest {
    onSaved: () => void
    /** The person left without a saved connection. */
    onLeft: () => void
}

/** Answers the request of the view that shows: saved, or left when the view goes without a save. */
export const useProviderRequest = (request: ProviderRequest | undefined) => {
    const latest = useRef(request)
    latest.current = request
    const settled = useRef(false)
    const mounted = useRef(false)
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
            // React replays a mount in development: a view that is back by then did not leave.
            window.setTimeout(() => {
                if (mounted.current || settled.current) return
                settled.current = true
                latest.current?.onLeft()
            }, 0)
        }
    }, [])
    return {
        saved: () => {
            if (settled.current) return
            settled.current = true
            latest.current?.onSaved()
        },
        /** The view that takes this one's place answers. */
        handOver: () => {
            settled.current = true
        },
        takeBack: () => {
            settled.current = false
        },
    }
}
