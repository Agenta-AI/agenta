import {useEffect, useRef, useState, type KeyboardEvent, type ReactNode} from "react"

import {isFreeEscape, UnsavedChangesDialog, useIsPanePhone} from "../pane"

import {ViewStackContext} from "./context"
import {MountedView} from "./MountedView"
import {useReportOpenViewItem} from "./openItem"
import {PaneViewChrome, viewFooter} from "./PaneViewChrome"
import {useSystemBack} from "./systemBack"
import type {ViewSectionCrumb} from "./types"
import {MAX_DEPTH, useViewStackNav, type ViewEntry} from "./useViewStackNav"
import {viewCrumbs} from "./viewCrumbs"

export interface ViewStackHostProps {
    /** The first crumb (the tab's name). Without it the path starts at the first view. */
    rootTitle?: string
    /** The crumb of a view's section, or null where the host draws none. */
    resolveSection?: (section: string) => ViewSectionCrumb | null
    /** Escape with no open view. A pane needs none: its frame closes itself. */
    onEscapeAtRoot?: () => void
    /** A host with its own way out (a dialog): draws × in the header, and no back on its first view. */
    onClose?: () => void
    /** The first view is the root of its tab: it has no header, and Escape and Back do not leave it. */
    rootView?: boolean
    /** The root. It stays mounted while views are open. */
    children: ReactNode
}

/**
 * Owns the view stack of one container. `children` is the root: it stays mounted (hidden) while
 * a view is open, so it keeps its state. Each open view stays mounted while a child covers it,
 * so a picker never drops its parent's form.
 */
export function ViewStackHost({
    rootTitle,
    resolveSection,
    onEscapeAtRoot,
    onClose,
    rootView = false,
    children,
}: ViewStackHostProps) {
    const phone = useIsPanePhone()
    const {
        stack,
        entries,
        forms,
        steps,
        titles,
        headers,
        saving,
        question,
        asking,
        direction,
        pendingFocusRef,
        backTo,
        goBack,
        view,
    } = useViewStackNav()
    // The footer's slot for the top view's `ViewFooterStart`.
    const [footerStart, setFooterStart] = useState<HTMLElement | null>(null)
    // The root animates only when a view gives it back its place, not on the first paint.
    const [viewOpened, setViewOpened] = useState(false)
    if (entries.length > 0 && !viewOpened) setViewOpened(true)
    const hostRef = useRef<HTMLDivElement>(null)

    const top = entries.at(-1)
    const step = top ? steps[top.key] : undefined
    const atRootView = rootView && entries.length === 1 && !step
    // On a phone each open view is a level of the browser back, guarded like the back arrow.
    useSystemBack(phone ? Math.max(0, entries.length - (rootView ? 1 : 0)) : 0, "view", goBack)
    useReportOpenViewItem(entries, titles)

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!isFreeEscape(event)) return
        if (!top || atRootView) {
            if (!onEscapeAtRoot) return
            event.preventDefault()
            onEscapeAtRoot()
            return
        }
        event.preventDefault()
        void goBack()
        if (!step) return
        // The step that had focus may be gone; the view keeps it so the next Escape works.
        requestAnimationFrame(() => {
            const host = hostRef.current
            if (host && !host.contains(document.activeElement)) {
                host.querySelector<HTMLElement>("[data-view-top]")?.focus({preventScroll: true})
            }
        })
    }

    // After a back, focus returns to what opened the view that left, else to the view now on top.
    useEffect(() => {
        const target = pendingFocusRef.current
        if (target === undefined) return
        pendingFocusRef.current = undefined
        const host = hostRef.current
        if (target?.isConnected && host?.contains(target)) target.focus({preventScroll: true})
        if (target && document.activeElement === target) return
        host?.querySelector<HTMLElement>("[data-view-top]")?.focus({preventScroll: true})
    }, [entries, pendingFocusRef])

    const sectionId = entries[0]?.view.section
    const section = sectionId ? resolveSection?.(sectionId) : null
    const crumbs = viewCrumbs({
        rootTitle,
        section: section
            ? {
                  title: section.title,
                  onSelect: () => void stack.closeAll().then((left) => left && section.onSelect()),
              }
            : null,
        entries,
        titles,
        step,
        onRoot: () => void stack.closeAll(),
        onView: (count) => void backTo(count),
        onStepBack: () => void goBack(),
    })
    const isReadOnly = (entry: ViewEntry) => phone && Boolean(entry.view.readOnlyOnPhone)

    return (
        <ViewStackContext.Provider value={stack}>
            <div ref={hostRef} className="contents" onKeyDown={onKeyDown}>
                {/* Back at the root, its body enters from the left (MOTION-01). */}
                <div
                    className={viewOpened ? "ag-view-root-back" : undefined}
                    style={{display: top ? "none" : "contents"}}
                    // Once: a tab that mounts later must not play it again.
                    onAnimationEnd={(event) => {
                        if (event.animationName === "ag-view-in-back") setViewOpened(false)
                    }}
                >
                    {children}
                </div>
                {top ? (
                    <PaneViewChrome
                        crumbs={atRootView ? null : crumbs}
                        header={headers[top.key] ?? null}
                        onBack={
                            onClose && entries.length === 1 && !step
                                ? undefined
                                : () => void goBack()
                        }
                        onClose={onClose}
                        footer={viewFooter(top.view, forms[top.key] ?? null, isReadOnly(top))}
                        saving={saving}
                        footerStartRef={setFooterStart}
                        onCancel={forms[top.key]?.cancel ?? view.cancel}
                        onSave={() => void view.save(top.key)}
                    >
                        {entries.map((entry, index) => (
                            <MountedView
                                key={entry.key}
                                entry={entry}
                                isTop={entry === top}
                                direction={direction}
                                saving={saving}
                                canPush={index + 1 < MAX_DEPTH}
                                readOnly={isReadOnly(entry)}
                                footerStart={entry === top ? footerStart : null}
                                actions={view}
                            />
                        ))}
                    </PaneViewChrome>
                ) : null}
            </div>
            <UnsavedChangesDialog
                key={asking}
                question={question}
                saving={saving && question !== null}
                onAnswer={(answer) => question?.resolve(answer)}
            />
        </ViewStackContext.Provider>
    )
}
