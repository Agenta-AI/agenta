import {useCallback, useMemo} from "react"

import {createT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import type {SidebarArrange, SidebarConfig} from "@agenta/navigation"
import {message} from "@agenta/ui/app-message"
import {useAtom, useSetAtom} from "jotai"

import {arrangePages, pageLayoutAtom, type PageLayout} from "./pageLayout"
import {
    editSidebarOpenAtom,
    hiddenSidebarSectionsAtom,
    setSidebarSectionShown,
    type SidebarSectionKey,
} from "./sidebarSections"

const TOAST_KEY = "sidebar-arrange"
const tNow = createT(navigationCatalog)

const describe = (before: PageLayout, after: PageLayout, titleOf: (key: string) => string) => {
    const hid = after.hidden.find((key) => !before.hidden.includes(key))
    if (hid) return tNow("navigation.arrange.movedToMore", {title: titleOf(hid)})
    const shown = before.hidden.find((key) => !after.hidden.includes(key))
    if (shown) return tNow("navigation.arrange.backInSidebar", {title: titleOf(shown)})
    return tNow("navigation.arrange.orderUpdated")
}

/** Resets pages and sections to the default, with the same toast and Undo as any change. */
export const useSidebarReset = () => {
    const [saved, setSaved] = useAtom(pageLayoutAtom)
    const [hiddenSections, setHiddenSections] = useAtom(hiddenSidebarSectionsAtom)
    return useCallback(() => {
        setSaved(null)
        setHiddenSections([])
        message.open({
            key: TOAST_KEY,
            type: "success",
            content: tNow("navigation.arrange.resetDone"),
            duration: 5,
            action: {
                label: tNow("navigation.arrange.undo"),
                onClick: () => {
                    setSaved(saved)
                    setHiddenSections(hiddenSections)
                },
            },
        })
    }, [hiddenSections, saved, setHiddenSections, setSaved])
}

/** A hidden sidebar section offered in "More" as a link; pinning it shows the section again. */
export interface SectionPage {
    section: SidebarSectionKey
    page: SidebarConfig
}

/** The pages in order and the handlers that change them; hidden `sectionPages` sit in More. */
export const usePageArrangement = (
    pages: SidebarConfig[],
    defaultHidden: ReadonlySet<string>,
    sectionPages: readonly SectionPage[] = [],
): {visible: SidebarConfig[]; arrange: SidebarArrange} => {
    const [saved, setSaved] = useAtom(pageLayoutAtom)
    const [hiddenSections, setHiddenSections] = useAtom(hiddenSidebarSectionsAtom)
    const setEditOpen = useSetAtom(editSidebarOpenAtom)
    const reset = useSidebarReset()

    return useMemo(() => {
        const byKey = new Map(pages.map((page) => [page.key, page]))
        const layout = arrangePages([...byKey.keys()], defaultHidden, saved)
        const titleOf = (key: string) =>
            String(byKey.get(key)?.title ?? tNow("navigation.chrome.itemFallback"))
        const pick = (keys: string[]) => keys.flatMap((key) => byKey.get(key) ?? [])
        const inMore = sectionPages.filter(({section}) => hiddenSections.includes(section))

        // Pages absent today (Developer Mode off) keep their saved place for when they return.
        const absent = (keys: unknown): string[] =>
            Array.isArray(keys) ? keys.filter((key) => !byKey.has(key)) : []
        const change = (
            next: PageLayout | null,
            nextSections: SidebarSectionKey[],
            text: string,
        ) => {
            setSaved(next)
            setHiddenSections(nextSections)
            message.open({
                key: TOAST_KEY,
                type: "success",
                content: text,
                duration: 5,
                action: {
                    label: tNow("navigation.arrange.undo"),
                    onClick: () => {
                        setSaved(saved)
                        setHiddenSections(hiddenSections)
                    },
                },
            })
        }

        return {
            visible: pick(layout.visible),
            arrange: {
                hidden: [...pick(layout.hidden), ...inMore.map(({page}) => page)],
                onArrange: (visible, hidden) => {
                    const pinned = inMore.find(({page}) => visible.includes(page.key))
                    const isPage = (key: string) => byKey.has(key)
                    const nextVisible = visible.filter(isPage)
                    const nextHidden = hidden.filter(isPage)
                    change(
                        {
                            visible: [...nextVisible, ...absent(saved?.visible)],
                            hidden: [...nextHidden, ...absent(saved?.hidden)],
                        },
                        pinned
                            ? setSidebarSectionShown(hiddenSections, pinned.section, true)
                            : hiddenSections,
                        pinned
                            ? tNow("navigation.arrange.backInSidebar", {
                                  title: String(pinned.page.title),
                              })
                            : describe(layout, {visible: nextVisible, hidden: nextHidden}, titleOf),
                    )
                },
                onReset: reset,
                onEdit: () => setEditOpen(true),
            },
        }
    }, [
        defaultHidden,
        hiddenSections,
        pages,
        reset,
        saved,
        sectionPages,
        setEditOpen,
        setHiddenSections,
        setSaved,
    ])
}
