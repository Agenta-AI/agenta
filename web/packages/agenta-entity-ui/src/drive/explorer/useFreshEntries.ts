import {useCallback, useState} from "react"

const NONE: ReadonlySet<string> = new Set()

/** What was just made or uploaded: held at the top of the list until the folder or the sort changes. */
export function useFreshEntries(scope: string) {
    const [state, setState] = useState({scope, paths: NONE})
    if (state.scope !== scope) setState({scope, paths: NONE})
    const add = useCallback(
        (path: string) =>
            setState((prev) => ({scope: prev.scope, paths: new Set([...prev.paths, path])})),
        [],
    )
    return {fresh: state.scope === scope ? state.paths : NONE, add}
}
