import {useMemo} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import type {SidebarArrange, SidebarPage} from "@agenta/navigation/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {useAtom, useAtomValue, useSetAtom} from "jotai"

import {arrangePages, pageLayoutAtom} from "../nav/pageLayout"
import {editSidebarOpenAtom, hiddenSidebarSectionsAtom} from "../nav/sidebarSections"

import {SIDEBAR_FEATURES} from "./sidebarFeatures"
import type {MainPages} from "./useMainPages"
import {useSidebarReset} from "./useSidebarReset"

/** The pages in the person's order, the ones in "More", and the ways to change both. */
export const usePageArrangement = ({
    pages,
    defaultHidden,
}: MainPages): {visible: SidebarPage[]; arrange: SidebarArrange} => {
    const t = useT(sidebarCatalog)
    const [saved, setSaved] = useAtom(pageLayoutAtom)
    const hiddenSections = useAtomValue(hiddenSidebarSectionsAtom)
    const openEdit = useSetAtom(editSidebarOpenAtom)
    const setToast = useSetAtom(sidebarToastAtom)
    const onReset = useSidebarReset()

    return useMemo(() => {
        const byKey = new Map(pages.map((page) => [page.key, page]))
        const layout = arrangePages([...byKey.keys()], defaultHidden, saved)
        const pick = (keys: readonly string[]) => keys.flatMap((key) => byKey.get(key) ?? [])
        // Pages that are off today (developer mode) keep their saved place for when they return.
        const absent = (keys: readonly string[] | undefined) =>
            Array.isArray(keys) ? keys.filter((key) => !byKey.has(key)) : []
        const textOf = (visible: readonly string[], hidden: readonly string[]) => {
            const titleOf = (key: string) => ({title: byKey.get(key)?.title ?? ""})
            const hid = hidden.find((key) => !layout.hidden.includes(key))
            if (hid) return t("sidebar.arrange.hidden", titleOf(hid))
            const shown = visible.find((key) => !layout.visible.includes(key))
            if (shown) return t("sidebar.arrange.shown", titleOf(shown))
            return t("sidebar.arrange.moved")
        }
        return {
            visible: pick(layout.visible),
            arrange: {
                hidden: pick(layout.hidden),
                pristine: saved === null && hiddenSections.length === 0,
                movable: SIDEBAR_FEATURES.reorder,
                onArrange: (visible, hidden) => {
                    if (!visible.length) return
                    setSaved({
                        visible: [...visible, ...absent(saved?.visible)],
                        hidden: [...hidden, ...absent(saved?.hidden)],
                    })
                    setToast({
                        kind: "note",
                        text: textOf(visible, hidden),
                        action: {label: t("sidebar.undo"), onSelect: () => setSaved(saved)},
                    })
                },
                onReset,
                onEdit: () => openEdit(true),
            },
        }
    }, [defaultHidden, hiddenSections, onReset, openEdit, pages, saved, setSaved, setToast, t])
}
