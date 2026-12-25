import {useState} from "react"

/** True once content that had to load is there: it fades in over its loading shape (`ag-pane-swap`). */
export const useSwapsIn = (loading: boolean): boolean => {
    // Data that was there on the first paint does not fade.
    const [waited, setWaited] = useState(loading)
    if (loading && !waited) setWaited(true)
    return waited && !loading
}
