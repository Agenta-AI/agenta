import {memo, useRef, useState, type MouseEvent, type PointerEvent, type RefObject} from "react"

import {formatNumber, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarSessionItem} from "@agenta/navigation/sidebar"
import {DotsIcon} from "@agenta/ui/icons"
import {cn, CollapseCaret} from "@agenta/ui/ui"

import {GLIDE_ROW} from "./GlideArea"
import {MenuGroups} from "./menuParts"
import {RenameField} from "./RenameField"
import {RowLink} from "./RowLink"
import {SessionMarkIcon, useSessionMarkText} from "./SessionMarkIcon"
import {SidebarIconButton} from "./SidebarIconButton"
import {MenuPanel, SidebarMenu} from "./SidebarMenu"
import {TREE_STEP, TreeLines} from "./TreeLines"

const LONG_PRESS_MS = 500
const PRESS_SLOP_PX = 8

interface Point {
    getBoundingClientRect: () => DOMRect
}

/** One session: its name, its state, and a menu from the button, a right click or a long press. */
export const SessionRow = memo(function SessionRow({
    session,
    current,
}: {
    session: SidebarSessionItem
    current: boolean
}) {
    const t = useT(sidebarCatalog)
    const markText = useSessionMarkText()
    const [menuOpen, setMenuOpen] = useState(false)
    const [renaming, setRenaming] = useState(false)
    const row = useRef<HTMLDivElement>(null)
    const kebab = useRef<HTMLButtonElement>(null)
    const anchor: RefObject<Point | null> = useRef(null)
    const press = useRef<{timer: ReturnType<typeof setTimeout>; x: number; y: number} | null>(null)
    const pressed = useRef(false)
    const {mark, tree} = session

    const openAt = (point: Point | null) => {
        anchor.current = point
        setMenuOpen(true)
    }
    const onContextMenu = (event: MouseEvent) => {
        event.preventDefault()
        // The long press that raised this has opened the menu already.
        if (menuOpen) return
        // Shift+F10 has no place of its own: the menu stands at the row, as from the button.
        const {clientX: x, clientY: y} = event
        openAt(
            event.detail === 0 && !x
                ? row.current
                : {getBoundingClientRect: () => new DOMRect(x, y)},
        )
    }
    const endPress = () => {
        if (press.current) clearTimeout(press.current.timer)
        press.current = null
    }
    const onPointerDown = (event: PointerEvent) => {
        pressed.current = false
        if (event.pointerType !== "touch") return
        endPress()
        const timer = setTimeout(() => {
            pressed.current = true
            openAt(row.current)
        }, LONG_PRESS_MS)
        press.current = {timer, x: event.clientX, y: event.clientY}
    }
    const onPointerMove = (event: PointerEvent) => {
        const from = press.current
        if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > PRESS_SLOP_PX)
            endPress()
    }
    const onClick = (event: MouseEvent) => {
        // The finger that opened the menu lifts: it must not open the session.
        if (pressed.current) event.preventDefault()
        // The second click of a double click renames the session the first one opened.
        else if (event.detail === 2 && session.onRename) {
            event.preventDefault()
            setRenaming(true)
        }
    }

    const indent = tree ? tree.row.depth * TREE_STEP : 0
    if (renaming && session.onRename)
        return (
            <div className="ag-sb-row" style={{paddingLeft: indent}}>
                <RenameField
                    name={session.title}
                    onSave={session.onRename}
                    onDone={() => setRenaming(false)}
                />
            </div>
        )

    const branch = !tree?.row.childCount ? undefined : tree.row.collapsed ? "closed" : "true"
    const treeLabel = tree?.row.collapsed ? t("sidebar.showStarted") : t("sidebar.hideStarted")
    return (
        <div
            ref={row}
            {...GLIDE_ROW}
            className="ag-sb-row"
            data-session="true"
            data-current={current || undefined}
            data-open={menuOpen || undefined}
            data-mark={mark ? "true" : undefined}
            data-attention={mark === "waiting" || mark === "running" || undefined}
            data-branch={branch}
            onContextMenu={onContextMenu}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPress}
            onPointerCancel={endPress}
        >
            {tree ? <TreeLines columns={tree.row.columns} /> : null}
            <RowLink link={session.link} prefetch={false} current={current} onClick={onClick}>
                <span
                    title={session.title}
                    style={{marginLeft: indent}}
                    className={cn("ag-sb-name", mark === "running" && "ag-sb-running")}
                >
                    {session.title}
                </span>
                {mark ? <span className="sr-only">{markText(mark)}</span> : null}
            </RowLink>
            <span className="ag-sb-end">
                {tree && branch ? (
                    <span className="ag-sb-branch flex items-center gap-1 text-caption tabular-nums text-muted-foreground">
                        {tree.row.collapsed ? (
                            <>
                                {tree.row.talkHidden ? <SessionMarkIcon mark="running" /> : null}
                                {formatNumber(tree.row.descendantCount)}
                            </>
                        ) : null}
                        <SidebarIconButton
                            label={treeLabel}
                            aria-expanded={!tree.row.collapsed}
                            onClick={tree.onToggle}
                            className={tree.row.collapsed ? undefined : "ag-sb-reveal"}
                        >
                            <CollapseCaret open={!tree.row.collapsed} />
                        </SidebarIconButton>
                    </span>
                ) : null}
                {mark ? <SessionMarkIcon mark={mark} /> : null}
                <span className="ag-sb-kebab ag-sb-reveal">
                    <SidebarIconButton
                        ref={kebab}
                        label={t("sidebar.sessionActions")}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={() => openAt(row.current)}
                    >
                        <DotsIcon />
                    </SidebarIconButton>
                </span>
            </span>
            <SidebarMenu
                open={menuOpen}
                onOpenChange={setMenuOpen}
                title={session.title}
                titleNote={
                    mark ? (
                        <span className="flex shrink-0 items-center gap-1 text-meta text-muted-foreground">
                            <SessionMarkIcon mark={mark} />
                            {markText(mark)}
                        </span>
                    ) : null
                }
                anchor={anchor}
                returnFocus={kebab}
            >
                <MenuPanel label={session.title}>
                    <MenuGroups
                        groups={session
                            .menu()
                            .map((group) =>
                                group.map((item) =>
                                    item.key === "rename"
                                        ? {...item, onSelect: () => setRenaming(true)}
                                        : item,
                                ),
                            )}
                    />
                </MenuPanel>
            </SidebarMenu>
        </div>
    )
})
