import {useEffect, useState} from "react"

/** `duration-fast`. */
const GLIDE_MS = 120
const NONE: ReadonlySet<string> = new Set()

interface Glide {
    /** What came; each fades in. */
    added: ReadonlySet<string>
}

/** Null when `next` is another list (another folder, a sort), not the same one with a few entries more or less. */
const compare = (last: readonly string[], next: readonly string[]): Glide | null => {
    const before = new Set(last)
    const after = new Set(next)
    const stayed = last.filter((key) => after.has(key))
    if (!stayed.length || (stayed.length === last.length && stayed.length === next.length))
        return null
    const kept = next.filter((key) => before.has(key))
    if (kept.some((key, index) => key !== stayed[index])) return null
    return {added: new Set(next.filter((key) => !before.has(key)))}
}

/** For one glide after entries came or went: the others move to their new places. */
export const useEntryGlide = (keys: readonly string[], off: boolean) => {
    const [last, setLast] = useState(keys)
    const [glide, setGlide] = useState<Glide | null>(null)
    if (last !== keys) {
        setLast(keys)
        const next = off ? null : compare(last, keys)
        if (next || off) setGlide(next)
    }
    useEffect(() => {
        if (!glide) return
        const timer = setTimeout(() => setGlide(null), GLIDE_MS)
        return () => clearTimeout(timer)
    }, [glide])
    return {gliding: glide !== null, added: glide?.added ?? NONE}
}

/** The classes of an entry's box while the entries move. */
export const ENTRY_GLIDE =
    "transition-[left,top] duration-[var(--duration-fast)] ease-[var(--ease-out)] motion-reduce:transition-none"
