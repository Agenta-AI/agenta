/** Runs a hook in a mounted component under a Jotai store (the package has no `.tsx` transform). */
import {act, createElement} from "react"

import {type createStore, Provider} from "jotai"
import {createRoot} from "react-dom/client"
import {vi} from "vitest"

export function hostHook<Props, Result>(
    store: ReturnType<typeof createStore>,
    useHook: (props: Props) => Result,
    props: Props,
) {
    const hosted = {} as {current: Result}
    const Host = ({value}: {value: Props}) => {
        hosted.current = useHook(value)
        return null
    }
    const root = createRoot(document.createElement("div"))
    const render = (value: Props) =>
        act(() => root.render(createElement(Provider, {store}, createElement(Host, {value}))))
    render(props)
    return {hosted, rerender: render, unmount: () => act(() => root.unmount())}
}

const inAct = (on: boolean) => Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: on})
inAct(true)

/** Waits for a state that a request brings, outside `act` as Testing Library does. */
export const until = async (check: () => void) => {
    inAct(false)
    await vi.waitFor(check).finally(() => inAct(true))
}
