import {
    memo,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type MouseEvent,
    type PointerEvent,
    type RefObject,
    type TouchEvent,
} from "react"

import {formatNumber, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarSessionItem} from "@agenta/navigation/sidebar"
import {DotsIcon} from "@agenta/ui/icons"
import {cn, CollapseCaret} from "@agenta/ui/ui"
import {atom, useAtomValue, useSetAtom} from "jotai"

import {GLIDE_ROW} from "./GlideArea"
import {MenuGroups} from "./menuParts"
import {sessionRenameAtom} from "./rename"
import {RenameField} from "./RenameField"
import {RowLink} from "./RowLink"
import {SessionMarkGlyph, SessionMarkIcon, useSessionMarkText} from "./SessionMarkIcon"
import {SidebarIconButton} from "./SidebarIconButton"
import {LEVEL_WITH_ROW, MenuPanel, SidebarMenu} from "./SidebarMenu"
import {TREE_STEP, TreeLines} from "./TreeLines"
import {useSidebarView} from "./view"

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
    const menuId = useId()
    const [menuOpen, setMenuOpen] = useState(false)
    const [atPointer, setAtPointer] = useState(false)
    const {surface} = useSidebarView()
    const {key} = session
    const draft = useAtomValue(
        useMemo(
            () =>
                atom((get) => {
                    const rename = get(sessionRenameAtom)
                    return rename?.key === key && rename.surface === surface ? rename.draft : null
                }),
            [key, surface],
        ),
    )
    const setRename = useSetAtom(sessionRenameAtom)
    const setDraft = (next: string) => setRename({key, surface, draft: next})
    const renaming = draft !== null
    const row = useRef<HTMLDivElement>(null)
    const kebab = useRef<HTMLButtonElement>(null)
    const anchor: RefObject<Point | null> = useRef(null)
    const press = useRef<{timer: ReturnType<typeof setTimeout>; x: number; y: number} | null>(null)
    const pressed = useRef(false)
    const refocus = useRef(false)
    useEffect(() => {
        if (renaming || !refocus.current) return
        refocus.current = false
        row.current?.querySelector<HTMLElement>(".ag-sb-row-main")?.focus()
    }, [renaming])
    const {tree} = session
    // A closed root stands for the running session inside it.
    const hiddenRuns = Boolean(tree?.row.collapsed && tree.row.talkHidden)
    const mark = session.mark ?? (hiddenRuns ? "running" : undefined)
    // A phone has one button: the state takes the place of the dots.
    const phone = surface === "phone"
    const actions = t("sidebar.sessionActions")

    const openAt = (point: Point | null) => {
        anchor.current = point
        setAtPointer(!(point instanceof HTMLElement))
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
    const onTouchEnd = (event: TouchEvent) => {
        // The finger that opened the menu lifts: it must press neither the row nor the menu.
        if (pressed.current && event.cancelable) event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
        // The second click of a double click renames the session the first one opened.
        if (event.detail === 2 && session.onRename) {
            event.preventDefault()
            setDraft(session.title)
        }
    }

    const indent = tree ? tree.row.depth * TREE_STEP : 0
    if (draft !== null && session.onRename)
        return (
            <div className="ag-sb-row flex items-center" style={{paddingLeft: indent}}>
                <RenameField
                    name={session.title}
                    draft={draft}
                    onDraft={setDraft}
                    onSave={session.onRename}
                    onDone={(byKey) => {
                        refocus.current = byKey
                        setRename(null)
                    }}
                />
            </div>
        )

    // A closed tree that still shows the way to the open session hides no known number.
    const counts = Boolean(tree?.row.collapsed && !tree.row.drop)
    const branch = !tree?.row.childCount ? undefined : counts ? "closed" : "true"
    const treeLabel = tree?.row.collapsed ? t("sidebar.showStarted") : t("sidebar.hideStarted")
    return (
        <div
            ref={row}
            {...GLIDE_ROW}
            className="ag-sb-row"
            data-session="true"
            data-current={current || undefined}
            data-open={menuOpen || undefined}
            data-mark={mark}
            data-branch={branch}
            onContextMenu={onContextMenu}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPress}
            onPointerCancel={endPress}
            onTouchEnd={onTouchEnd}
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
                    <span className="ag-sb-branch flex items-center text-meta tabular-nums text-muted-foreground">
                        {counts ? (
                            <span className="ag-sb-count">
                                {formatNumber(tree.row.descendantCount)}
                            </span>
                        ) : null}
                        <SidebarIconButton
                            label={treeLabel}
                            side="right"
                            // Past the sidebar's edge: the menu button stays free.
                            align="start"
                            sideOffset={42}
                            onClick={tree.onToggle}
                            className={counts ? undefined : "ag-sb-reveal"}
                        >
                            <CollapseCaret open={!tree.row.collapsed} />
                        </SidebarIconButton>
                    </span>
                ) : null}
                {mark && !phone ? <SessionMarkIcon mark={mark} /> : null}
                <span className="ag-sb-kebab ag-sb-reveal">
                    <SidebarIconButton
                        ref={kebab}
                        label={phone && mark ? `${actions}. ${markText(mark)}` : actions}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-controls={menuId}
                        onClick={() => openAt(row.current)}
                    >
                        {phone && mark ? <SessionMarkGlyph mark={mark} size={16} /> : <DotsIcon />}
                    </SidebarIconButton>
                </span>
            </span>
            <SidebarMenu
                id={menuId}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                title={session.title}
                titleNote={
                    mark ? (
                        <span className="ag-sb-sheet-note flex shrink-0 items-center text-muted-foreground">
                            <SessionMarkGlyph mark={mark} size={16} />
                            {markText(mark)}
                        </span>
                    ) : null
                }
                anchor={anchor}
                alignOffset={atPointer ? 0 : LEVEL_WITH_ROW}
                returnFocus={kebab}
            >
                <MenuPanel label={session.title}>
                    <MenuGroups
                        groups={session
                            .menu()
                            .map((group) =>
                                group.map((item) =>
                                    item.key === "rename"
                                        ? {...item, onSelect: () => setDraft(session.title)}
                                        : item,
                                ),
                            )}
                    />
                </MenuPanel>
            </SidebarMenu>
        </div>
    )
})
