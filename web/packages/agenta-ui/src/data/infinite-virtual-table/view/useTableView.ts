import {useCallback, useEffect, useState} from "react"

function readView<V>(storageKey: string, parse: (raw: unknown) => V, defaults: V): V {
    try {
        const raw = window.localStorage.getItem(storageKey)
        return raw ? parse(JSON.parse(raw)) : defaults
    } catch {
        return defaults
    }
}

function writeView<V>(storageKey: string, view: V) {
    try {
        window.localStorage.setItem(storageKey, JSON.stringify(view))
    } catch {
        // Without storage the view lasts until the page closes. Nothing else reads it.
    }
}

/**
 * A table view kept in this browser under `storageKey`. A change applies at once and is saved;
 * there is no save step. Another key reads its own view.
 */
export function useTableView<V>(storageKey: string, parse: (raw: unknown) => V, defaults: V) {
    const [state, setState] = useState(() => ({
        storageKey,
        view: readView(storageKey, parse, defaults),
    }))
    const view =
        state.storageKey === storageKey ? state.view : readView(storageKey, parse, defaults)
    if (state.storageKey !== storageKey) setState({storageKey, view})

    useEffect(() => {
        if (state.storageKey === storageKey && state.view !== defaults) {
            writeView(storageKey, state.view)
        }
    }, [storageKey, state, defaults])

    const update = useCallback(
        (change: (current: V) => V) =>
            setState((current) => ({storageKey: current.storageKey, view: change(current.view)})),
        [],
    )
    return [view, update] as const
}
