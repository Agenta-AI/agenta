import {useCallback} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast} from "@agenta/ui/pane"

export interface ActionTexts {
    /** Absent: the change shows by itself. */
    done?: string
    failed: string
    /** One toast per subject: a new result replaces the last one. */
    id?: string
}

export type ToastedAction = (work: () => Promise<unknown>, texts: ActionTexts) => Promise<boolean>

/** Runs a change that saves at once: a toast says it worked, or that it failed, with Retry. */
export const useToastedAction = (): ToastedAction => {
    const t = useT(commonCatalog)
    const toast = usePaneToast()
    const retry = t("common.retry")
    return useCallback(
        async function run(work, texts) {
            const {done, failed, id} = texts
            try {
                await work()
                if (done) toast.show({id, kind: "success", text: done})
                else if (id) toast.dismiss(id)
                return true
            } catch {
                toast.show({
                    id,
                    kind: "error",
                    text: failed,
                    action: {label: retry, onSelect: () => void run(work, texts)},
                })
                return false
            }
        },
        [retry, toast],
    )
}
