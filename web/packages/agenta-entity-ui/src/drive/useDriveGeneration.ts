import {useRef} from "react"

/** A key that changes only when one drive replaces another, so nothing of the old one stays. */
export const useDriveGeneration = (mountId: string | null | undefined): string => {
    const seen = useRef<string | null>(null)
    const generation = useRef(0)
    if (mountId && seen.current !== mountId) {
        if (seen.current !== null) generation.current += 1
        seen.current = mountId
    }
    return `drive-${generation.current}`
}
