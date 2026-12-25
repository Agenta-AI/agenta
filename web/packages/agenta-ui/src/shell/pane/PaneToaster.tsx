import {createContext, useContext, useMemo} from "react"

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

/** Toasts at the foot of the pane. They live in the shell, so they outlast the view that shows them. */
export const usePaneToast = (): PaneToast => {
    const toasterId = useContext(PaneToasterIdContext) ?? undefined
    return useMemo<PaneToast>(
        () => ({
            show: ({id = `pane-toast-${++lastToast}`, kind, text, action, pinned}) => {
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
        [toasterId],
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
