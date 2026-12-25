import {useEffect, useRef} from "react"

import {atom, useSetAtom} from "jotai"

/** One item a list page offers in the context chip's picker. */
export interface PickOption {
    id: string
    name: string
}

/** The items of the list page on screen; null while no page offers any. */
export const pickOptionsAtom = atom<{
    options: PickOption[]
    loading: boolean
    failed: boolean
    retrying: boolean
    /** Reads the page's list again. */
    retry: () => void
} | null>(null)

/** Offers the page's items to the context chip while the calling page is mounted. */
export const usePublishPickOptions = (
    options: readonly PickOption[],
    loading: boolean,
    failed: boolean,
    retrying: boolean,
    retry: () => void,
) => {
    const retryRef = useRef(retry)
    useEffect(() => {
        retryRef.current = retry
    })
    const setOptions = useSetAtom(pickOptionsAtom)
    // Keyed by the value: a page rebuilds the array on every render.
    const key = JSON.stringify([
        loading,
        failed,
        retrying,
        options.map((option) => [option.id, option.name]),
    ])
    useEffect(() => {
        const [nextLoading, nextFailed, nextRetrying, pairs] = JSON.parse(key) as [
            boolean,
            boolean,
            boolean,
            [string, string][],
        ]
        const value = {
            options: pairs.map(([id, name]) => ({id, name})),
            loading: nextLoading,
            failed: nextFailed,
            retrying: nextRetrying,
            retry: () => retryRef.current(),
        }
        setOptions(value)
        return () => setOptions((current) => (current === value ? null : current))
    }, [key, setOptions])
}
