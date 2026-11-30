import {useEffect} from "react"

import {providerListView} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {useViewStack} from "@agenta/ui/view-stack"
import {CaretRight, Plugs} from "@phosphor-icons/react"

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
        <div className="flex flex-col p-2">
            <button
                type="button"
                onClick={openModelProviders}
                className="focus-ring flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 text-left text-body text-foreground hover:bg-accent"
            >
                <Plugs aria-hidden size={16} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">
                    {t("entityUi.providerDrawer.modelProviders")}
                </span>
                <CaretRight aria-hidden size={14} className="shrink-0 text-muted-foreground" />
            </button>
        </div>
    )
}
