import {
    createContext,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {isFreeEscape, leaveAfterContent} from "./escape"
import {PaneFooterSlotContext} from "./PaneFooter"
import {PaneViewHeader, type PaneViewHeaderProps} from "./PaneViewHeader"

type SetInnerHeader = (header: PaneViewHeaderProps | null) => void
const InnerViewContext = createContext<SetInnerHeader | null>(null)

export interface PaneRootProps {
    /** `PaneSegments`. An open `PaneInnerView` puts its header in their place. */
    segments?: ReactNode
    children: ReactNode
}

/** The root of a tab: its segments, its content, and the place where the content's footer draws. */
export function PaneRoot({segments, children}: PaneRootProps) {
    const [header, setHeader] = useState<PaneViewHeaderProps | null>(null)
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    return (
        <div className="flex h-full min-h-0 min-w-0 flex-col">
            {header ? (
                // Outside the view in the tree, so its Escape is handled here.
                <div
                    className="contents"
                    onKeyDown={(event) => {
                        if (header.onBack && isFreeEscape(event))
                            leaveAfterContent(event, header.onBack)
                    }}
                >
                    <PaneViewHeader {...header} />
                </div>
            ) : (
                segments
            )}
            <InnerViewContext.Provider value={setHeader}>
                <PaneFooterSlotContext.Provider value={slot}>
                    <div
                        tabIndex={-1}
                        data-view-body=""
                        className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
                    >
                        {children}
                    </div>
                </PaneFooterSlotContext.Provider>
            </InnerViewContext.Provider>
            <div ref={setSlot} className="contents" />
        </div>
    )
}

export interface PaneInnerViewProps extends PaneViewHeaderProps {
    onBack: () => void
    children: ReactNode
}

/** A view that a tab draws by itself (a channel, a session): the shared header and Escape. */
export function PaneInnerView({children, ...header}: PaneInnerViewProps) {
    const {onBack} = header
    const setHeader = useContext(InnerViewContext)
    const ref = useRef<HTMLDivElement>(null)
    // On every render: a crumb may be a node, so there is no cheap way to tell that it changed.
    useLayoutEffect(() => {
        setHeader?.(header)
    })
    useLayoutEffect(() => () => setHeader?.(null), [setHeader])
    // A new view takes the focus, so Escape works at once; a field that took it keeps it.
    useEffect(() => {
        const node = ref.current
        if (node && !node.contains(document.activeElement)) node.focus({preventScroll: true})
    }, [])
    return (
        <div
            ref={ref}
            tabIndex={-1}
            data-pane-view=""
            className="ag-view-enter flex min-h-0 min-w-0 flex-1 flex-col outline-none"
            onKeyDown={(event) => {
                if (isFreeEscape(event)) leaveAfterContent(event, onBack)
            }}
        >
            {setHeader ? null : <PaneViewHeader {...header} />}
            {children}
        </div>
    )
}
