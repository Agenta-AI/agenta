/**
 * "Add a provider": a picked row's form or sign-in takes this view's place, so its Save goes back
 * to the view that opened it.
 */
import {useCallback, useRef} from "react"

import {useT} from "@agenta/i18n"
import providerDrawerCatalog from "@agenta/i18n/catalogs/entityUi.providerDrawer"
import {useViewTitle, type ViewProps} from "@agenta/ui/view-stack"

import {ProviderCatalogBody, type OpenProviderView} from "./ProviderCatalogBody"
import type {ProviderAddViewParams} from "./providerViews"
import {useProviderRequest} from "./useProviderRequest"

const ProviderAddViewBody = ({params, target, nav}: ViewProps<ProviderAddViewParams>) => {
    const t = useT(providerDrawerCatalog)
    useViewTitle(t("entityUi.providerDrawer.addProvider"))
    const request = useProviderRequest(params.request)
    const latest = useRef({params, request})
    latest.current = {params, request}
    const open = useCallback<OpenProviderView>(
        (view, next) => {
            // The next view answers the request; a refused change keeps it here.
            const {params: own, request: asked} = latest.current
            asked.handOver()
            void nav
                .replace(view, {...next, request: own.request}, target)
                .then((opened) => (opened ? undefined : asked.takeBack()))
        },
        [nav, target],
    )
    return <ProviderCatalogBody open={open} promptsOnly={params.runs === "prompts"} />
}

export default ProviderAddViewBody
