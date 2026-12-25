import {useEffect} from "react"

import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {useIsPanePhone} from "@agenta/ui/pane"
import {
    useOptionalViewStack,
    useViewHeader,
    useViewTitle,
    type ViewDef,
    type ViewProps,
} from "@agenta/ui/view-stack"
import {Plus} from "@phosphor-icons/react"
import {useStore} from "jotai"

import {ProviderListBody} from "./ProviderListBody"
import {providerSaveFollowUpAtom} from "./providerSaveFollowUp"
import {
    builtinModelsView,
    providerAddView,
    providerConnectionView,
    type ProviderListViewParams,
} from "./providerViews"
import {mountedSubscriptionView, subscriptionViewOf} from "./subscriptionViews"

/** The list as a view: its rows open their views one level down. */
const ProviderListViewBody = ({params, target, nav}: ViewProps<ProviderListViewParams>) => {
    const t = useT(providerDrawerCatalog, providerListCatalog)
    useViewTitle(t("entityUi.providerDrawer.modelProviders"))
    // Leaving Model providers without a save: a model picker's follow-up for this stack is stale.
    const store = useStore()
    const stackOpen = useOptionalViewStack()?.open
    useEffect(
        () => () => {
            if (store.get(providerSaveFollowUpAtom)?.host === stackOpen)
                store.set(providerSaveFollowUpAtom, null)
        },
        [store, stackOpen],
    )
    // At depth 2 there is no level left, so a row's view takes the list's place.
    const openChild = <P,>(view: ViewDef<P>, params: P) =>
        void (nav.push ?? nav.replace)(view, params, target)
    const add = () => openChild(providerAddView, {runs: params.runs})
    const phone = useIsPanePhone()
    // A phone pins the button at the bottom.
    useViewHeader({
        actions: phone
            ? []
            : [
                  {
                      key: "add",
                      label: t("entityUi.providerList.addProvider"),
                      icon: <Plus aria-hidden />,
                      display: "button",
                      onSelect: add,
                  },
              ],
    })
    return (
        <ProviderListBody
            promptsOnly={params.runs === "prompts"}
            onAdd={add}
            onOpenMounted={(pairKey) => openChild(mountedSubscriptionView, {pairKey})}
            onOpenBuiltin={() => openChild(builtinModelsView, {})}
            onOpenConnection={(connection) =>
                openChild(providerConnectionView, {
                    kind: connection.kind,
                    connectionId: connection.id,
                })
            }
            onOpenSubscription={(connection) => {
                const {view, params} = subscriptionViewOf(connection)
                openChild(view, params)
            }}
        />
    )
}

export default ProviderListViewBody
