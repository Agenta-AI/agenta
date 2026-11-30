import {useEffect} from "react"

import {providerListView} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {useViewStack} from "@agenta/ui/view-stack"
import {CaretRight, FadersHorizontal} from "@phosphor-icons/react"

/** A section the Settings tab can be asked to open. */
export type BuilderSettingsSection = "modelProviders"

/** The Settings tab's list; a row opens its section one level down. */
export const SettingsTabRoot = ({
    request,
    onRequestDone,
}: {
    request: BuilderSettingsSection | null
    onRequestDone: () => void
}) => {
    const t = useT(providerDrawerCatalog)
    const stack = useViewStack()
    const openModelProviders = () => void stack.open(providerListView, {}, {kind: "project"})

    useEffect(() => {
        if (request !== "modelProviders") return
        openModelProviders()
        onRequestDone()
        // stack is a new object on each change; the request is the trigger.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request])

    return (
        // One-line list rows (ROW-01): row-single, 8px icon to text, the same icon as "Manage
        // model providers" in the model menu (CONS-02).
        <div className="flex flex-col gap-1 p-2">
            <button
                type="button"
                onClick={openModelProviders}
                className="focus-ring flex h-row-single w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left text-label text-foreground hover:bg-accent"
            >
                <FadersHorizontal aria-hidden size={16} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                    {t("entityUi.providerDrawer.modelProviders")}
                </span>
                <CaretRight aria-hidden size={16} className="shrink-0 text-muted-foreground" />
            </button>
        </div>
    )
}
