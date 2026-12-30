import {
    createContext,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

import type {PaneAction, PaneMenuItem} from "@agenta/ui/pane"

/** A level inside a view ("Connect Slack › Name"), which the view draws by itself. */
export interface ChannelViewStep {
    title: string
    /** One step back. */
    onBack: () => void
    /** The crumb of the view: back to its first step. */
    onExit: () => void
}

/** What an open view puts in the header around it. */
export interface ChannelViewChrome {
    /** The view's own name, once it is known (an embed). `null`: it loads. */
    title?: string | null
    step?: ChannelViewStep
    actions?: readonly PaneAction[]
    menu?: readonly PaneMenuItem[]
    /** Holds every way out of the view while it has edits: it calls `leave` when the user agrees. */
    guard?: (leave: () => void) => void
}

type SetChrome = (chrome: ChannelViewChrome | null) => void
const ChromeContext = createContext<SetChrome | null>(null)

/** Called by a view on every render: its header parts follow its state. */
export const useChannelViewChrome = (chrome: ChannelViewChrome): void => {
    const setChrome = useContext(ChromeContext)
    // On every render: the parts hold callbacks, so there is no cheap way to tell that one changed.
    // The setter renders only the frame; `children` of the host keep their identity.
    useLayoutEffect(() => {
        setChrome?.(chrome)
    })
    useLayoutEffect(() => () => setChrome?.(null), [setChrome])
}

export interface ChannelViewChromeHostProps {
    children: ReactNode
    /** Draws the frame. `leave` runs a way out of the view, after its guard. */
    render: (
        chrome: ChannelViewChrome,
        leave: (go: () => void) => void,
        children: ReactNode,
    ) => ReactNode
}

const NO_CHROME: ChannelViewChrome = {}

/** Holds the header parts of the open view for the frame that draws them. */
export const ChannelViewChromeHost = ({children, render}: ChannelViewChromeHostProps) => {
    const [chrome, setChrome] = useState<ChannelViewChrome | null>(null)
    const latest = useRef(chrome)
    latest.current = chrome
    const leave = useMemo(
        () => (go: () => void) => {
            const guard = latest.current?.guard
            if (guard) guard(go)
            else go()
        },
        [],
    )
    return (
        <ChromeContext.Provider value={setChrome}>
            {render(chrome ?? NO_CHROME, leave, children)}
        </ChromeContext.Provider>
    )
}
