import {useRef} from "react"

/**
 * A key that changes ONLY when one real drive is replaced by a DIFFERENT real drive. Everything the
 * explorer holds is of one mount (its place, the open folders, the files of each directory by
 * presented path, which collide across drives), so a swap remounts it. The first resolution of a
 * drive keeps the key: `useDriveLocation` adopts it, and a search typed meanwhile stays.
 */
export const useDriveGeneration = (mountId: string | null | undefined): string => {
    const seen = useRef<string | null>(null)
    const generation = useRef(0)
    if (mountId && seen.current !== mountId) {
        if (seen.current !== null) generation.current += 1
        seen.current = mountId
    }
    return `drive-${generation.current}`
}
