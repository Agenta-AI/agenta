import * as React from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {isField} from "@agenta/shared/utils"
import {XIcon} from "@phosphor-icons/react"
import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog"

import {cn} from "../foundation/utils/cn"

import {Button, buttonVariants} from "./button"
import {useDialogScope} from "./dialog-scope"
import {useLiftScope} from "./lift-scope"
import {useOpenerFocus} from "./use-opener-focus"

/**
 * AlertDialog — the shadcn confirm dialog on Radix: the title and text, then the buttons in a
 * muted footer band, the same band as DialogFooter.
 * Replaces antd Modal.confirm: Action = primary Button, Cancel = outline Button.
 */

interface LiveAlert {
    open: boolean
    close: () => void
    titleId: string
    descriptionId: string
}
/** Set in a non-modal alert. Radix has only modal ones, so the box here is our own. */
const LiveAlertContext = React.createContext<LiveAlert | null>(null)

function AlertDialog({
    modal = true,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root> & {
    /** False: the page outside its container stays usable, and Escape there is not an answer. */
    modal?: boolean
}) {
    const id = React.useId()
    const live: LiveAlert | null = modal
        ? null
        : {
              open: props.open ?? false,
              close: () => props.onOpenChange?.(false),
              titleId: `${id}title`,
              descriptionId: `${id}description`,
          }
    return (
        <LiveAlertContext.Provider value={live}>
            <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
        </LiveAlertContext.Provider>
    )
}

function AlertDialogTrigger(props: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
    return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
}

function AlertDialogPortal(props: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
    return <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
}

const OVERLAY_CLASS = [
    // Same mask as Dialog.
    "fixed inset-0 isolate z-50 bg-overlay",
    "data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out",
]

function AlertDialogOverlay({
    className,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
    return (
        <AlertDialogPrimitive.Overlay
            data-slot="alert-dialog-overlay"
            className={cn(OVERLAY_CLASS, className)}
            {...props}
        />
    )
}

/** Radix focuses its own Cancel part only. With plain buttons the focus would stay behind the dialog. */
const focusFirstAnswer = (event: Event) => {
    const dialog = event.currentTarget
    if (event.defaultPrevented || !(dialog instanceof HTMLElement)) return
    const cancel = dialog.querySelector<HTMLElement>('[data-slot="alert-dialog-cancel"]')
    if (cancel) {
        cancel.focus({preventScroll: true})
        return
    }
    event.preventDefault()
    const first = dialog.querySelector<HTMLElement>(
        '[data-slot="alert-dialog-footer"] button:not(:disabled)',
    )
    ;(first ?? dialog).focus({preventScroll: true})
}

/** An open select, menu or popover. One that still leaves the screen is "closed". */
const OPEN_LIST =
    ':is([role="listbox"], [role="menu"], [data-radix-popper-content-wrapper] > *)[data-state="open"]'

/** Outside the dialog nothing takes the pointer: a press there must not take the focus with it. */
const OutsideClicks = ({onClick}: {onClick?: () => void}) => {
    const act = React.useRef(onClick)
    act.current = onClick
    React.useEffect(() => {
        const isOutside = ({target}: MouseEvent) =>
            target === document.documentElement ||
            target === document.body ||
            (target instanceof Element &&
                target.closest('[data-slot="alert-dialog-overlay"]') !== null)
        // A press that closes a list is not an answer. Read before the list closes itself.
        let closesList = false
        const press = () => {
            closesList = document.querySelector(OPEN_LIST) !== null
        }
        const keepFocus = (event: MouseEvent) => {
            if (isOutside(event)) event.preventDefault()
        }
        const answer = (event: MouseEvent) => {
            if (isOutside(event) && !closesList) act.current?.()
        }
        window.addEventListener("pointerdown", press, true)
        document.addEventListener("mousedown", keepFocus)
        document.addEventListener("click", answer)
        return () => {
            window.removeEventListener("pointerdown", press, true)
            document.removeEventListener("mousedown", keepFocus)
            document.removeEventListener("click", answer)
        }
    }, [])
    return null
}

/** Radix's focus events, which a non-modal alert sends to itself. */
const sendFocusEvent = (node: HTMLElement, name: string, handler: (event: Event) => void) => {
    const event = new CustomEvent(name, {cancelable: true})
    node.addEventListener(name, handler, {once: true})
    node.dispatchEvent(event)
}

/** The box of a non-modal alert: the focus moves in unless a person types, and can leave. */
function LiveAlertBox({
    alert,
    container,
    onOpenAutoFocus,
    onCloseAutoFocus,
    ref,
    ...props
}: React.ComponentProps<"div"> & {
    alert: LiveAlert
    container: HTMLElement | null
    onOpenAutoFocus: (event: Event) => void
    onCloseAutoFocus: (event: Event) => void
}) {
    const [box, setBox] = React.useState<HTMLDivElement | null>(null)
    const latest = React.useRef({alert, onOpenAutoFocus, onCloseAutoFocus})
    latest.current = {alert, onOpenAutoFocus, onCloseAutoFocus}
    const setNode = React.useCallback(
        (node: HTMLDivElement | null) => {
            setBox(node)
            if (typeof ref === "function") ref(node)
            else if (ref) ref.current = node
        },
        [ref],
    )

    React.useLayoutEffect(() => {
        if (!box) return
        // A key typed beside it must not land on an answer.
        if (!isField(document.activeElement))
            sendFocusEvent(box, "alert.open", (event) => latest.current.onOpenAutoFocus(event))
        return () => {
            if (!box.contains(document.activeElement)) return
            setTimeout(() => {
                if (box.isConnected) return
                sendFocusEvent(box, "alert.close", (event) =>
                    latest.current.onCloseAutoFocus(event),
                )
            })
        }
    }, [box])

    React.useEffect(() => {
        const region = container ?? document.documentElement
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return
            if (!latest.current.alert.open) return
            event.preventDefault()
            latest.current.alert.close()
        }
        region.addEventListener("keydown", onKeyDown, true)
        return () => region.removeEventListener("keydown", onKeyDown, true)
    }, [container])

    return (
        <div
            ref={setNode}
            role="alertdialog"
            tabIndex={-1}
            data-live-alert=""
            data-state={alert.open ? "open" : "closed"}
            aria-labelledby={alert.titleId}
            aria-describedby={alert.descriptionId}
            {...props}
        />
    )
}

function AlertDialogContent({
    className,
    container: containerProp,
    children,
    showCloseButton = false,
    onOpenAutoFocus,
    onCloseAutoFocus,
    onOutsideClick,
    onFocusLost,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
    /** Portal target; defaults to document.body. A given container (positioned) is the dialog's
     * whole world: mask and dialog cover it, not the window. */
    container?: HTMLElement | null
    /** No close XIcon by default (an alert forces a choice); opting in makes dismiss = cancel. */
    showCloseButton?: boolean
    /** An alert ignores a click outside, unless its caller has an answer for it. */
    onOutsideClick?: () => void
    /** On close, what had the focus is gone. */
    onFocusLost?: () => void
}) {
    const t = useT(commonCatalog)
    // Opened inside a DialogScope (a side pane), it covers that region, not the window.
    const scope = useDialogScope()
    const container = containerProp ?? scope
    const {handlers: focusHandlers, probe} = useOpenerFocus({
        onOpenAutoFocus,
        onCloseAutoFocus,
        onFocusLost,
    })
    const lift = useLiftScope()
    const live = React.useContext(LiveAlertContext)
    const boxClass = cn(
        // Same chrome as DialogContent.
        "relative pointer-events-auto font-portal",
        "box-border flex max-h-full w-full max-w-[400px] flex-col gap-2 overflow-y-auto",
        "rounded-xl bg-popover p-5 text-body text-popover-foreground outline-none shadow-modal",
        "data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out",
        className,
    )
    const openAutoFocus = (event: Event) => {
        focusHandlers.onOpenAutoFocus(event)
        focusFirstAnswer(event)
    }
    const closeButton = showCloseButton ? (
        // Dismiss = cancel.
        <AlertDialogCancel data-slot="alert-dialog-close-x" asChild>
            <Button
                variant="ghost"
                size="icon-compact"
                className="absolute right-2 top-2"
                aria-label={t("common.close")}
            >
                <XIcon />
            </Button>
        </AlertDialogCancel>
    ) : null
    return (
        <AlertDialogPortal container={container}>
            {live ? (
                <div
                    data-slot="alert-dialog-overlay"
                    data-state={live.open ? "open" : "closed"}
                    className={cn(OVERLAY_CLASS, container && "absolute")}
                    // It came by itself, so a press on the mask is no answer and keeps the focus.
                    onMouseDown={(event) => event.preventDefault()}
                />
            ) : (
                <AlertDialogOverlay className={container ? "absolute" : undefined} />
            )}
            {/* Flex-centred, not transform-centred: the zoom keyframes would overwrite a translate. */}
            <div
                data-slot="alert-dialog-positioner"
                className={cn(
                    "inset-0 z-50 flex items-center justify-center p-4 pointer-events-none",
                    container ? "absolute" : "fixed",
                )}
            >
                {live ? (
                    <LiveAlertBox
                        data-slot="alert-dialog-content"
                        alert={live}
                        container={container}
                        {...lift}
                        className={boxClass}
                        {...props}
                        onOpenAutoFocus={openAutoFocus}
                        onCloseAutoFocus={focusHandlers.onCloseAutoFocus}
                    >
                        {probe}
                        {children}
                        {closeButton}
                    </LiveAlertBox>
                ) : (
                    <AlertDialogPrimitive.Content
                        data-slot="alert-dialog-content"
                        {...lift}
                        className={boxClass}
                        {...props}
                        {...focusHandlers}
                        onOpenAutoFocus={openAutoFocus}
                    >
                        {probe}
                        <OutsideClicks onClick={onOutsideClick} />
                        {children}
                        {closeButton}
                    </AlertDialogPrimitive.Content>
                )}
            </div>
        </AlertDialogPortal>
    )
}

function AlertDialogHeader({className, ...props}: React.ComponentProps<"div">) {
    return (
        <div
            data-slot="alert-dialog-header"
            className={cn("flex flex-col gap-1", className)}
            {...props}
        />
    )
}

function AlertDialogFooter({className, ...props}: React.ComponentProps<"div">) {
    return (
        <div
            data-slot="alert-dialog-footer"
            // Full-bleed muted band (-m undoes the content's p-5), as in DialogFooter.
            // border-0 first: preflight is off, so `border-solid` alone would paint every side.
            className={cn(
                "-mx-5 -mb-5 mt-3 flex flex-col-reverse gap-2 rounded-b-xl px-5 py-4",
                "sm:flex-row sm:justify-end",
                "border-0 border-t border-solid border-border-muted",
                "bg-[color:color-mix(in_srgb,var(--secondary)_50%,transparent)]",
                className,
            )}
            {...props}
        />
    )
}

function AlertDialogTitle({
    className,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
    const live = React.useContext(LiveAlertContext)
    return (
        <AlertDialogPrimitive.Title
            data-slot="alert-dialog-title"
            {...(live ? {id: live.titleId} : {})}
            // m-0 resets the UA <h2> margin (preflight off).
            className={cn("m-0 text-title", className)}
            {...props}
        />
    )
}

function AlertDialogDescription({
    className,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
    const live = React.useContext(LiveAlertContext)
    return (
        <AlertDialogPrimitive.Description
            data-slot="alert-dialog-description"
            {...(live ? {id: live.descriptionId} : {})}
            // m-0 resets the UA <p> margin (preflight off).
            className={cn("m-0 text-body text-muted-foreground", className)}
            {...props}
        />
    )
}

function AlertDialogAction({
    className,
    asChild,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action>) {
    // With `asChild` the child Button owns its look, so the default variant is not merged over it.
    return (
        <AlertDialogPrimitive.Action
            data-slot="alert-dialog-action"
            asChild={asChild}
            className={cn(!asChild && buttonVariants(), className)}
            {...props}
        />
    )
}

function AlertDialogCancel({
    className,
    asChild,
    ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
    // Radix's Cancel needs Radix's content; its Action closes the same way.
    const Part = React.useContext(LiveAlertContext)
        ? AlertDialogPrimitive.Action
        : AlertDialogPrimitive.Cancel
    // Same `asChild` rule as Action.
    return (
        <Part
            data-slot="alert-dialog-cancel"
            asChild={asChild}
            className={cn(!asChild && buttonVariants({variant: "outline"}), className)}
            {...props}
        />
    )
}

export {
    AlertDialog,
    AlertDialogTrigger,
    AlertDialogPortal,
    AlertDialogOverlay,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogFooter,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogAction,
    AlertDialogCancel,
}
