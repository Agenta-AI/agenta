import {useEffect} from "react"

import {providerAddView, providerListView} from "@agenta/entity-ui/secretProvider"
import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {IconTile, ListGroup, ListRow} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {useViewStack} from "@agenta/ui/view-stack"
import {Cpu} from "@phosphor-icons/react"

/** A section the Settings tab can be asked to open. */
export type BuilderSettingsSection = "modelProviders" | "addProvider"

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
        if (request === "modelProviders") openModelProviders()
        else void stack.open(providerAddView, {}, {kind: "project"})
        onRequestDone()
        // stack is a new object on each change; the request is the trigger.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [request])

    return (
        <PaneBody>
            <ListGroup aria-label={t("entityUi.providerDrawer.modelProviders")}>
                <ListRow
                    mark={
                        <IconTile size={24}>
                            <Cpu aria-hidden />
                        </IconTile>
                    }
                    title={t("entityUi.providerDrawer.modelProviders")}
                    onOpen={openModelProviders}
                />
            </ListGroup>
        </PaneBody>
    )
}
