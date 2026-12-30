import {useCallback} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sidebarToastAtom} from "@agenta/navigation-ui/sidebar"
import {useAtom, useSetAtom} from "jotai"

import {pageLayoutAtom} from "../nav/pageLayout"
import {hiddenSidebarSectionsAtom} from "../nav/sidebarSections"

/** Every page and part back to the default, with Undo. */
export const useSidebarReset = () => {
    const t = useT(sidebarCatalog)
    const [saved, setSaved] = useAtom(pageLayoutAtom)
    const [hidden, setHidden] = useAtom(hiddenSidebarSectionsAtom)
    const setToast = useSetAtom(sidebarToastAtom)
    return useCallback(() => {
        setSaved(null)
        setHidden([])
        setToast({
            kind: "note",
            text: t("sidebar.arrange.reset"),
            action: {
                label: t("sidebar.undo"),
                onSelect: () => {
                    setSaved(saved)
                    setHidden(hidden)
                },
            },
        })
    }, [hidden, saved, setHidden, setSaved, setToast, t])
}
