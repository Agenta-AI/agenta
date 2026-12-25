import {createContext, useContext, useEffect, useMemo} from "react"

import {toast} from "sonner"

import {buttonVariants} from "../../primitives/button"
import {Toaster} from "../../primitives/toast"

/** The id of the shell's own toaster. Null outside a pane: toasts go to the app's stack. */
export const PaneToasterIdContext = createContext<string | null>(null)

const TOAST_MS = 5000
const ACTION = `${buttonVariants({variant: "ghost", size: "sm"})} shrink-0`

export interface PaneToastInput {
    /** The same id replaces the toast in place. */
    id?: string
    kind: "success" | "error" | "info"
    text: string
    /** Undo or Retry. */
    action?: {label: string; onSelect: () => void}
    /** It stays until it is dismissed or replaced (a save that did not work). */
    pinned?: boolean
}

export interface PaneToast {
    show: (input: PaneToastInput) => string
    dismiss: (id: string) => void
}

let lastToast = 0

/**
 * Toasts at the foot of the pane. They live in the shell, so they outlast the view that shows them.
 *
 * `subject` is what a pinned toast is about (a chat, an agent). Its pinned toasts leave when it
 * changes or the caller unmounts, and a failure that comes later is said without its action: a
 * Retry never writes to something that is no longer on screen.
 */
export const usePaneToast = (subject?: string): PaneToast => {
    const toasterId = useContext(PaneToasterIdContext) ?? undefined
    const owner = useMemo(
        () => (subject === undefined ? null : {subject, gone: false, pinned: new Set<string>()}),
        [subject],
    )
    useEffect(() => {
        if (!owner) return
        owner.gone = false
        return () => {
            owner.gone = true
            owner.pinned.forEach((id) => toast.dismiss(id))
            owner.pinned.clear()
        }
    }, [owner])
    return useMemo<PaneToast>(
        () => ({
            show: ({id = `pane-toast-${++lastToast}`, kind, text, ...input}) => {
                const pinned = input.pinned && !owner?.gone
                const action = owner?.gone ? undefined : input.action
                if (pinned) owner?.pinned.add(id)
                toast[kind](text, {
                    id,
                    toasterId,
                    duration: pinned ? Infinity : TOAST_MS,
                    action: action
                        ? {
                              label: action.label,
                              onClick: (event) => {
                                  // Else Sonner removes the toast after the click, and with it the
                                  // same toast shown again by a Retry that fails at once.
                                  if (pinned) event.preventDefault()
                                  action.onSelect()
                              },
                          }
                        : undefined,
                })
                return id
            },
            dismiss: (id) => {
                toast.dismiss(id)
            },
        }),
        [toasterId, owner],
    )
}

export function PaneToaster({id}: {id: string}) {
    return (
        <div data-pane-toaster="">
            <Toaster
                id={id}
                position="bottom-center"
                offset={0}
                mobileOffset={0}
                toastOptions={{classNames: {actionButton: ACTION}}}
            />
        </div>
    )
}
