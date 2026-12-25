import {
    createContext,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

import {CircleNotchIcon} from "@phosphor-icons/react"
import {toast} from "sonner"

import {buttonVariants} from "../../primitives/button"
import {Toaster} from "../../primitives/toast"

export interface PaneToastPlace {
    id: string
    setNode: (node: HTMLElement | null) => void
    /** The foot the toasts stay above (a footer, a composer); 0 once it is gone or hidden. */
    reportFoot: (foot: HTMLElement, height: number) => void
}

/** Null outside a pane and beside a closed one: toasts go to the app's stack. */
export const PaneToastContext = createContext<PaneToastPlace | null>(null)

/** One toaster of a pane or a page, for the frame that also gives it to the header beside it. */
export const usePaneToastPlace = (): PaneToastPlace => {
    const id = useId()
    const node = useRef<HTMLElement | null>(null)
    const feet = useRef(new Map<HTMLElement, number>())
    return useMemo(() => {
        // Written to the style, not to state: only the toasts' place depends on it.
        const place = () =>
            node.current?.style.setProperty(
                "--ag-pane-foot",
                `${Math.max(0, ...feet.current.values())}px`,
            )
        return {
            id,
            setNode: (next) => {
                node.current = next
                place()
            },
            reportFoot: (foot, height) => {
                if (height > 0) feet.current.set(foot, height)
                else feet.current.delete(foot)
                place()
            },
        }
    }, [id])
}

/** Gives a page of the pane's content the pane's toasts. The page draws one `PaneToaster`. */
export function PaneToastProvider({children}: {children: ReactNode}) {
    return (
        <PaneToastContext.Provider value={usePaneToastPlace()}>
            {children}
        </PaneToastContext.Provider>
    )
}

/** The ref of what is fixed at the foot of a pane, so its toasts never cover it. */
export const usePaneFoot = () => {
    const report = useContext(PaneToastContext)?.reportFoot
    const [foot, setFoot] = useState<HTMLElement | null>(null)
    useEffect(() => {
        if (!foot || !report || typeof ResizeObserver === "undefined") return
        const observer = new ResizeObserver(() => report(foot, foot.offsetHeight))
        observer.observe(foot)
        return () => {
            observer.disconnect()
            report(foot, 0)
        }
    }, [foot, report])
    return setFoot
}

const TOAST_MS = 5000
const ACTION = `${buttonVariants({variant: "ghost", size: "sm"})} shrink-0`

export interface PaneToastInput {
    /** The same id replaces the toast in place. */
    id?: string
    kind: "success" | "error" | "info" | "warning"
    text: string
    /** Undo or Retry. */
    action?: {label: string; onSelect: () => void}
    /** It stays until it is dismissed or replaced (a save that did not work). */
    pinned?: boolean
    /** The action runs: a spinner takes the icon's place, and the action is off. */
    busy?: boolean
}

export interface PaneToast {
    show: (input: PaneToastInput) => string
    dismiss: (id: string) => void
    /** False once it left, also when the person closed it. */
    isShown: (id: string) => boolean
}

let lastToast = 0

// Sonner drops a toast that takes the id of one it still removes: each showing has its own id.
const onScreen = new Map<string, string>()
const forget = (id: string, shown: string) => {
    if (onScreen.get(id) === shown) onScreen.delete(id)
}
const hide = (id: string) => {
    const shown = onScreen.get(id)
    if (!shown) return
    forget(id, shown)
    toast.dismiss(shown)
}

/** Toasts at the foot of the pane. A pinned one leaves with its `subject`, so Retry stays safe. */
export const usePaneToast = (subject?: string): PaneToast => {
    const toasterId = useContext(PaneToastContext)?.id
    const owner = useMemo(
        () => (subject === undefined ? null : {subject, gone: false, pinned: new Set<string>()}),
        [subject],
    )
    useEffect(() => {
        if (!owner) return
        owner.gone = false
        return () => {
            owner.gone = true
            owner.pinned.forEach(hide)
            owner.pinned.clear()
        }
    }, [owner])
    return useMemo<PaneToast>(
        () => ({
            show: ({id = `pane-toast-${++lastToast}`, kind, text, busy, ...input}) => {
                const pinned = input.pinned && !owner?.gone
                const action = owner?.gone ? undefined : input.action
                if (pinned) owner?.pinned.add(id)
                const shown = onScreen.get(id) ?? `${id}-${++lastToast}`
                onScreen.set(id, shown)
                toast[kind](text, {
                    id: shown,
                    onDismiss: () => forget(id, shown),
                    onAutoClose: () => forget(id, shown),
                    toasterId,
                    duration: pinned ? Infinity : TOAST_MS,
                    // Sonner keeps what a later call leaves out, so both states name these. Its own
                    // "loading" toast has no close button.
                    icon: busy ? <CircleNotchIcon className="animate-spin" /> : undefined,
                    classNames: {actionButton: busy ? "pointer-events-none opacity-50" : ""},
                    action: action
                        ? {
                              label: action.label,
                              onClick: (event) => {
                                  // Else Sonner also removes the same toast that a failed Retry shows.
                                  if (pinned) event.preventDefault()
                                  if (!busy) action.onSelect()
                              },
                          }
                        : undefined,
                })
                return id
            },
            dismiss: hide,
            isShown: (id) => onScreen.has(id),
        }),
        [toasterId, owner],
    )
}

/** The toasts, at the foot of the nearest positioned box. */
export function PaneToaster() {
    const place = useContext(PaneToastContext)
    if (!place) return null
    return (
        <div ref={place.setNode} data-pane-toaster="">
            <Toaster
                id={place.id}
                position="bottom-center"
                offset={0}
                mobileOffset={0}
                toastOptions={{classNames: {actionButton: ACTION}}}
            />
        </div>
    )
}
