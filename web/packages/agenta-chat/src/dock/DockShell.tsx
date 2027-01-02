import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"
import {isField, isOnScreen, isOverlayOpen} from "@agenta/shared/utils"
import {
    DockBanner,
    DockMoreMenu,
    useDockPhone,
    useDockPhoneWindow,
    type DockMenuItem,
} from "@agenta/ui/dock"
import {useScrollFadeEdges} from "@agenta/ui/hooks"
import {DotsIcon} from "@agenta/ui/icons"
import {AutoHeight, HeightCollapse} from "@agenta/ui/layout"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {cn, LIFT} from "@agenta/ui/styles"
import {Badge, Button, LiftSurface, Tooltip, TooltipContent, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowBendUpLeft, LockSimple} from "@phosphor-icons/react"

import {useDockFeatures} from "./features"
import {useDockSlot} from "./slot"
import {REQUEST_TEXT} from "./text"

export interface DockAction {
    label: string
    onPress: () => void
    /** The primary takes ⌘↵ and the dismiss takes Esc, on the dock in front. */
    role?: "primary" | "dismiss"
    /** primary: the one filled button; outline: a primary that yields to a draft; danger: ACT-03. */
    variant?: "primary" | "outline" | "ghost" | "danger"
    disabled?: boolean
    icon?: ReactNode
}

/** One entry of the ··· menu: a label and `onSelect`, with an optional icon, line, check or switch. */
export type DockSheetItem = DockMenuItem

export interface DockShellProps {
    /** The app logo, the agent mark, a key icon: mark-md, neutral. */
    mark: ReactNode
    title: ReactNode
    /** Who or what asks ("external server", "Maya's session", "for Bug Triager"). */
    meta?: ReactNode
    /** Only an outcome tag or a neutral step count; a waiting dock has none. */
    badge?: ReactNode
    /** Desktop only: the scope segment, the question layout segment, or the × of one question. */
    headerEnd?: ReactNode
    /** Compact only: what the ··· menu holds. No item, no ···. */
    sheet?: DockSheetItem[]
    /** The sheet's accessible name: the dock's name and its meta ("Weekly digest · another session"). */
    sheetTitle?: string
    children?: ReactNode
    /** Changes when the body shows another step; `bodyMotion` says which way it slides in. */
    bodyKey?: string | number
    bodyMotion?: "next" | "back" | null
    /** Replaces the failure banner the stack keeps for a failed answer. */
    banner?: ReactNode
    footerStart?: ReactNode
    /** Why the pressed button did nothing: red, next to the buttons, read out as an alert. */
    alert?: ReactNode
    actions?: DockAction[]
    /** A dock that closes on its own: dimmed, the reason in the footer, no buttons. The tag names it for screen readers. */
    ended?: {tag: string; line: string}
    /** Read-only: a lock and who can answer, in place of the buttons. */
    lock?: {line: ReactNode; action?: DockAction}
    /** Key handlers when they differ from the actions' roles (the × of one question). */
    keys?: {primary?: () => void; dismiss?: () => void}
    className?: string
}

const VARIANT = {
    primary: "default",
    outline: "outline",
    ghost: "ghost",
    danger: "destructive-ghost",
} as const

/**
 * One shell for every dock: a 44px header, the body, a banner slot and a footer with the actions
 * on the right. It owns the keys (⌘↵ the primary, Esc the dismiss, front dock only, never from
 * the composer), the tooltips with keys, the phone layout, the height motion and the
 * screen-reader regions. A renderer gives it content; the stack gives it its place.
 */
export const DockShell = ({
    mark,
    title,
    meta,
    badge,
    headerEnd,
    sheet,
    sheetTitle,
    children,
    bodyKey,
    bodyMotion,
    banner,
    footerStart,
    alert,
    actions = [],
    ended,
    lock,
    keys,
    className,
}: DockShellProps) => {
    const t = useT(chatDockCatalog)
    const slot = useDockSlot()
    const phone = useDockPhone()
    // A narrow pane on a desktop keeps tooltips and the dropdown; only a phone window drops them.
    const touch = useDockPhoneWindow()
    const {phoneSheet} = useDockFeatures()
    const rootRef = useRef<HTMLElement>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    const [sheetOpen, setSheetOpen] = useState(false)
    // The sheet closes for good when the dock leaves the phone layout.
    if (sheetOpen && !phone) setSheetOpen(false)
    useScrollFadeEdges(bodyRef)
    // New body content (the next question) starts at its top, not where the last one was scrolled.
    useLayoutEffect(() => {
        if (bodyRef.current) bodyRef.current.scrollTop = 0
    }, [bodyKey])

    const locked = Boolean(lock)
    const {setLocked} = slot
    // Once per change: the slot is a new object on each render of the stack.
    const reportLocked = useRef(setLocked)
    reportLocked.current = setLocked
    useLayoutEffect(() => reportLocked.current(locked), [locked])

    const live = !ended && !lock && slot.front
    const primary =
        keys?.primary ?? actions.find((a) => a.role === "primary" && !a.disabled)?.onPress
    const dismiss =
        keys?.dismiss ?? actions.find((a) => a.role === "dismiss" && !a.disabled)?.onPress
    const handlers = useRef({primary, dismiss, ownsKeys: slot.ownsKeys})
    handlers.current = {primary, dismiss, ownsKeys: slot.ownsKeys}

    useEffect(() => {
        if (!live) return
        const onKeyDown = (event: KeyboardEvent) => {
            const root = rootRef.current
            const send = (event.metaKey || event.ctrlKey) && event.key === "Enter"
            const escape = event.key === "Escape" && !event.metaKey && !event.ctrlKey
            if (!root || (!send && !escape) || event.repeat) return
            // Something on top owns the keys: a dialog, a menu, a popover.
            if (event.defaultPrevented || isOverlayOpen()) return
            // Every visited session stays mounted; only the conversation in focus answers.
            if (!isOnScreen(root) || !handlers.current.ownsKeys(root)) return
            const inside = event.target instanceof Node && root.contains(event.target)
            // Never from the composer or any other field outside the dock.
            if (isField(event.target) && !inside) return
            if (escape && isField(event.target)) {
                // Esc in a field first leaves the field, and focus stays in the dock.
                event.preventDefault()
                root.querySelector<HTMLElement>("[data-dock-heading]")?.focus({preventScroll: true})
                return
            }
            const run = send ? handlers.current.primary : handlers.current.dismiss
            if (!run) return
            event.preventDefault()
            run()
        }
        document.addEventListener("keydown", onKeyDown)
        return () => document.removeEventListener("keydown", onKeyDown)
    }, [live])

    const canReply = slot.front && !ended && !lock ? slot.reply : null
    // Reply stands in the footer where its left side is free, else it is the sheet's first row.
    const footerReply = (!footerStart && actions.length > 0) || !phoneSheet ? canReply : null
    const sheetItems: DockSheetItem[] =
        phone && phoneSheet
            ? [
                  ...(canReply && !footerReply
                      ? [
                            {
                                label: t("chat.dock.reply"),
                                description: t("chat.dock.replyHint"),
                                sheetIcon: <ArrowBendUpLeft />,
                                onSelect: canReply,
                            },
                        ]
                      : []),
                  ...(sheet ?? []),
              ]
            : []
    const status = ended ? ended.tag : slot.status
    const swap = slot.arrival === "swap" ? "ag-dock-swap" : undefined
    const failureBanner =
        banner ?? (slot.failure ? <DockBanner tone="error">{slot.failure}</DockBanner> : null)

    const button = (action: DockAction) => {
        const keyId =
            action.role === "primary"
                ? "dock.primary"
                : action.role === "dismiss"
                  ? "dock.dismiss"
                  : null
        const control = (
            <Button
                key={action.label}
                size="sm"
                variant={
                    VARIANT[action.variant ?? (action.role === "primary" ? "primary" : "ghost")]
                }
                disabled={action.disabled}
                onClick={action.onPress}
            >
                {action.icon}
                {action.label}
            </Button>
        )
        // Keys go to the dock in front only, so only it shows them; no tooltips on a phone.
        if (!keyId || !slot.front || touch) return control
        return (
            <Tooltip key={action.label} delayDuration={400}>
                <TooltipTrigger asChild>{control}</TooltipTrigger>
                <TooltipContent>
                    {action.label}
                    <ShortcutKeys id={keyId} className="ml-1.5" />
                </TooltipContent>
            </Tooltip>
        )
    }

    return (
        <LiftSurface phone={touch}>
            <section
                ref={rootRef}
                data-dock
                data-dock-surface
                aria-label={t("chat.dock.region", {status, name: slot.name})}
                className={cn(
                    // The content rests on the bottom edge while a swap eases the height.
                    "group/dock box-border flex w-full flex-col justify-end overflow-hidden rounded-lg border border-solid border-border bg-background",
                    className,
                )}
            >
                <AutoHeight easing="out" anchor="bottom">
                    <header
                        className={cn(
                            "flex min-h-11 items-center gap-2 px-3 pb-1.5 pt-2.5",
                            touch && "pb-1 pr-1.5 pt-2",
                            swap,
                        )}
                    >
                        <span className="flex shrink-0 items-center">{mark}</span>
                        <span
                            className={cn("flex min-w-0 flex-1 items-baseline gap-2", LIFT.label)}
                        >
                            <h3
                                data-dock-heading
                                tabIndex={-1}
                                className="m-0 min-w-0 truncate text-label font-medium text-foreground outline-none"
                            >
                                {title}
                                {slot.front && slot.place ? (
                                    <span className="sr-only">
                                        {`, ${t("chat.dock.place", slot.place)}`}
                                    </span>
                                ) : null}
                            </h3>
                            {meta && !(phone && sheetItems.length > 0) ? (
                                <span className="min-w-0 shrink truncate text-meta text-muted-foreground">
                                    {meta}
                                </span>
                            ) : null}
                        </span>
                        <span className="ml-auto flex shrink-0 items-center gap-1.5">
                            {badge ? (
                                <Badge aria-live="polite" className="max-w-40 truncate">
                                    {badge}
                                </Badge>
                            ) : null}
                            {phone || ended ? null : headerEnd}
                            {sheetItems.length > 0 && !ended ? (
                                <DockMoreMenu
                                    open={sheetOpen}
                                    onOpenChange={setSheetOpen}
                                    sheet={touch}
                                    title={sheetTitle ?? slot.name}
                                    mark={mark}
                                    name={title}
                                    meta={meta}
                                    items={sheetItems}
                                    trigger={
                                        <Button
                                            size={touch ? "icon-phone" : "icon-xs"}
                                            variant="ghost"
                                            aria-label={t("chat.dock.more")}
                                        >
                                            <DotsIcon />
                                        </Button>
                                    }
                                />
                            ) : null}
                        </span>
                    </header>
                    {children ? (
                        <div
                            ref={bodyRef}
                            data-dock-body
                            className={cn(
                                "ag-scroll-fade box-border overflow-y-auto overflow-x-hidden break-words px-3 pb-3",
                                REQUEST_TEXT,
                                // A short window (a keyboard, landscape, zoom) keeps the footer on screen.
                                phone
                                    ? "max-h-[min(20rem,max(5rem,calc(var(--ag-viewport-height,100dvh)-11.5rem)))]"
                                    : "max-h-dock-body",
                                ended && "opacity-60",
                            )}
                        >
                            <div
                                key={bodyKey}
                                className={cn(
                                    "flex flex-col gap-2",
                                    bodyMotion === "next" && "ag-dock-next",
                                    bodyMotion === "back" && "ag-dock-back",
                                    !bodyMotion && swap,
                                )}
                            >
                                {children}
                            </div>
                        </div>
                    ) : null}
                    <HeightCollapse dock open={Boolean(failureBanner) && !ended}>
                        <div className="px-3 pb-2">{failureBanner}</div>
                    </HeightCollapse>
                    {/* A footer with nothing left in it is removed (Spec, phone). */}
                    {ended || lock || footerStart || footerReply || alert || actions.length > 0 ? (
                        <footer
                            className={cn(
                                "flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-3 pt-1",
                                // A body that scrolls keeps 8px above the footer.
                                "group-has-[[data-dock-body][data-fade-top=true]]/dock:pt-2 group-has-[[data-dock-body][data-fade-bottom=true]]/dock:pt-2",
                                swap,
                            )}
                        >
                            {ended ? (
                                <p
                                    aria-live="polite"
                                    className={cn(
                                        "m-0 min-w-0 flex-1 text-meta text-muted-foreground",
                                        LIFT.meta,
                                    )}
                                >
                                    {ended.line}
                                </p>
                            ) : lock ? (
                                <>
                                    <p
                                        aria-live="polite"
                                        className="m-0 flex min-w-0 flex-1 items-start gap-1.5 text-meta text-muted-foreground"
                                    >
                                        <LockSimple className="mt-px size-3.5 shrink-0 in-data-[phone-scale]:mt-0.5" />
                                        <span className={cn("[text-wrap:pretty]", LIFT.meta)}>
                                            {lock.line}
                                        </span>
                                    </p>
                                    {lock.action ? button(lock.action) : null}
                                </>
                            ) : (
                                <>
                                    {footerReply ? (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={footerReply}
                                            className="-ml-1.5 gap-1.5 text-muted-foreground"
                                        >
                                            <ArrowBendUpLeft />
                                            {t("chat.dock.reply")}
                                        </Button>
                                    ) : null}
                                    <div
                                        aria-live="polite"
                                        className="flex min-w-0 flex-1 items-center gap-2 text-meta text-muted-foreground"
                                    >
                                        {typeof footerStart === "string" ? (
                                            <span className={LIFT.meta}>{footerStart}</span>
                                        ) : (
                                            footerStart
                                        )}
                                    </div>
                                    {alert || actions.length > 0 ? (
                                        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
                                            {alert ? (
                                                <span
                                                    role="alert"
                                                    className="ag-dock-enter mr-1 min-w-0 max-w-40 truncate text-meta text-destructive"
                                                >
                                                    {alert}
                                                </span>
                                            ) : null}
                                            {actions.map(button)}
                                        </div>
                                    ) : null}
                                </>
                            )}
                        </footer>
                    ) : null}
                </AutoHeight>
            </section>
        </LiftSurface>
    )
}
