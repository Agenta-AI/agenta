import {useRef, type MouseEvent, type PointerEvent, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarFailure, SidebarMenuGroups} from "@agenta/navigation/sidebar"
import {CaretLeftIcon, CheckIcon} from "@agenta/ui/icons"
import {cn, Input, SkeletonBlock} from "@agenta/ui/ui"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"
import Link from "next/link"

import {GLIDE_ROW} from "./GlideArea"
import {FailureLine} from "./ListLines"
import {isModifiedClick} from "./RowLink"
import {useSidebarMenu} from "./SidebarMenu"
import {useMoreBelow} from "./useMoreBelow"

/** More rows than this get a search field and scroll. */
export const MENU_SEARCH_FROM = 8

export interface MenuItemProps {
    icon?: ReactNode
    label: ReactNode
    /** At the end of the row: a value, a caret, a switch, a check. */
    end?: ReactNode
    link?: string
    /** Next's `<Link prefetch>`; unset keeps Next's default. */
    prefetch?: boolean
    danger?: boolean
    disabled?: boolean
    /** One of a set: draws the check and says so. */
    checked?: boolean
    /** On or off, without the check: the row draws a switch. */
    ariaChecked?: boolean
    current?: boolean
    /** The menu stays open after the click. */
    keepOpen?: boolean
    role?: "menuitem" | "menuitemcheckbox" | "menuitemradio"
    className?: string
    onSelect?: (event: MouseEvent) => void
    onPointerDown?: (event: PointerEvent<HTMLElement>) => void
}

/** One row of a menu: 32px beside a pointer, 44px in a sheet. Sizes in a sheet: `phone.css`. */
export const MenuItem = ({
    icon,
    label,
    end,
    link,
    prefetch,
    danger,
    disabled,
    checked,
    ariaChecked = checked,
    current,
    keepOpen = false,
    role = checked === undefined ? "menuitem" : "menuitemradio",
    className,
    onSelect,
    onPointerDown,
}: MenuItemProps) => {
    const {close} = useSidebarMenu()
    const shared = {
        ...GLIDE_ROW,
        "data-menu-item": "",
        "data-danger": danger || undefined,
        role,
        tabIndex: -1,
        "aria-checked": ariaChecked,
        "aria-current": current ? ("page" as const) : undefined,
        className: cn("ag-sb-item text-label focus-ring-inset", className),
        onPointerDown,
    }
    const content = (
        <>
            {icon}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {end}
            {checked || current ? <CheckIcon aria-hidden size={16} /> : null}
        </>
    )
    if (!link)
        return (
            <button
                type="button"
                {...shared}
                disabled={disabled}
                onClick={(event) => {
                    onSelect?.(event)
                    if (!keepOpen) close()
                }}
            >
                {content}
            </button>
        )
    const external = link.startsWith("http")
    return (
        <Link
            {...shared}
            href={link}
            prefetch={prefetch}
            draggable={false}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
            onClick={(event) => {
                if (isModifiedClick(event)) return
                onSelect?.(event)
                close()
            }}
        >
            {content}
        </Link>
    )
}

export const MenuSeparator = () => (
    <div role="separator" className="ag-sb-separator -mx-1 my-1 h-px shrink-0 bg-border-muted" />
)

export const MenuCaption = ({children}: {children: ReactNode}) => (
    <div className="ag-sb-menu-caption px-2 pb-1 pt-2 text-meta text-muted-foreground">
        {children}
    </div>
)

/** One line where rows would be. */
export const MenuNote = ({children}: {children: ReactNode}) => (
    <p className="ag-sb-note m-0 flex min-h-7 items-center px-2 py-0.5 text-body-sm text-muted-foreground">
        {children}
    </p>
)

const NAME_BARS = ["w-[60%]", "w-[48%]", "w-[54%]", "w-[40%]"]
/** As wide as names, in a menu and in a sheet. */
const ICON_BARS = ["w-[52%]", "w-[44%]", "w-[66%]", "w-[48%]"]
const BARS = {
    icon: ICON_BARS,
    tile: ICON_BARS,
    none: NAME_BARS,
}

/** Rows on their way, at the height of a row. `lead` stands where the rows have their icon. */
export const MenuLoading = ({rows = 3, lead}: {rows?: number; lead: keyof typeof BARS}) => {
    const t = useT(sidebarCatalog)
    return (
        <div role="status" aria-label={t("sidebar.loading")} className="ag-sb-list ag-sb-wait">
            {BARS[lead].slice(0, rows).map((width) => (
                <div key={width} className="ag-sb-item pointer-events-none">
                    {lead === "icon" ? (
                        <SkeletonBlock active className="size-4 shrink-0 rounded-sm" />
                    ) : null}
                    {lead === "tile" ? (
                        <SkeletonBlock active className="-mx-0.5 size-5 shrink-0 rounded-sm" />
                    ) : null}
                    <SkeletonBlock active className={cn("h-3 rounded-xs", width)} />
                </div>
            ))}
        </div>
    )
}

/** What did not load, inside a menu. */
export const MenuFailure = (failure: SidebarFailure) => (
    <FailureLine {...failure} className="px-2 py-0.5" />
)

/** The first row of a panel that replaced another: back, with the panel's name. A sheet's heading has both. */
export const MenuBack = ({label, onBack}: {label: string; onBack: () => void}) => {
    const {sheet} = useSidebarMenu()
    if (sheet) return null
    return (
        <>
            <MenuItem icon={<CaretLeftIcon size={16} />} label={label} keepOpen onSelect={onBack} />
            <MenuSeparator />
        </>
    )
}

export const MenuSearch = ({
    label,
    value,
    onChange,
    onEnter,
}: {
    label: string
    value: string
    onChange: (value: string) => void
    /** Enter in the field. Without it, Enter presses the first row under the field. */
    onEnter?: () => void
}) => (
    <div className="ag-sb-search -mx-1 -mt-1 mb-0.5 box-border flex h-9 items-center gap-2 border-0 border-b border-solid border-border-muted px-3">
        <MagnifyingGlassIcon aria-hidden size={14} className="shrink-0 text-muted-foreground" />
        <Input
            variant="ghost"
            value={value}
            aria-label={label}
            placeholder={label}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return
                event.preventDefault()
                if (onEnter) return onEnter()
                event.currentTarget
                    .closest(".ag-sb-search")
                    ?.nextElementSibling?.querySelector<HTMLElement>(":scope > [data-menu-item]")
                    ?.click()
            }}
            className="h-full border-0 px-0"
        />
    </div>
)

/** Long lists scroll inside the menu after seven rows. */
export const MenuScroll = ({children, long = false}: {children: ReactNode; long?: boolean}) => {
    const box = useRef<HTMLDivElement>(null)
    useMoreBelow(box)
    return (
        <div
            ref={box}
            className={cn(
                "ag-sb-list",
                long &&
                    "ag-sb-more max-h-66 overflow-y-auto overscroll-contain [scrollbar-width:none] [.ag-sb-sheet_&]:max-h-none",
            )}
        >
            {children}
        </div>
    )
}

/** The entries of a session's menu, a line between two groups. */
export const MenuGroups = ({groups}: {groups: SidebarMenuGroups}) => {
    const shown = groups.filter((group) => group.length > 0)
    return shown.map((group, index) => (
        <div key={group[0]?.key} className="ag-sb-list">
            {index > 0 ? <MenuSeparator /> : null}
            {group.map((item) => (
                <MenuItem
                    key={item.key}
                    icon={item.icon}
                    label={item.label}
                    danger={item.danger}
                    disabled={item.disabled}
                    onSelect={item.onSelect}
                />
            ))}
        </div>
    ))
}
