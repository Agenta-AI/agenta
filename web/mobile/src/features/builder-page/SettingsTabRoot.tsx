import {useEffect} from "react"

import {providerAddView, providerListView} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {ConfigAccordionSection} from "@agenta/ui/components/presentational"
import {useViewStack} from "@agenta/ui/view-stack"
import {FadersHorizontal} from "@phosphor-icons/react"

/** A section the Settings tab can be asked to open. */
export type BuilderSettingsSection = "modelProviders" | "addProvider"

const SECTION_VIEWS = {modelProviders: providerListView, addProvider: providerAddView} as const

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
        if (!request) return
        void stack.open(SECTION_VIEWS[request], {}, {kind: "project"})
        onRequestDone()
        // stack is a new object on each change; the request is the trigger.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request])

    return (
        // The session playground's section rows (CONS-02), in its panel inset.
        <div className="flex flex-col gap-2 px-3 pt-3">
            <ConfigAccordionSection
                icon={<FadersHorizontal aria-hidden />}
                title={t("entityUi.providerDrawer.modelProviders")}
                onOpen={openModelProviders}
                canvas="panel"
                noDivider
                iconTile
            />
        </div>
    )
}
