import {ItemHeroSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"
import dynamic from "next/dynamic"

import type {EventSelection} from "../pickers/EventPickerPanel"

/** "Add an app trigger": the connected apps, then every app. It hands back the picked event. */
export const triggerCatalogView = defineView<Record<string, never>, EventSelection>({
    id: "automations.catalog",
    apply: "immediate",
    actionRow: false,
    Component: dynamic(() => import("./TriggerCatalogViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <ListGroupSkeleton rows={3} label />
                <ListGroupSkeleton rows={6} label />
            </PaneBody>
        ),
    }),
})

export interface TriggerAppViewParams {
    integration: {key: string; name: string; logo: string | null}
    /** The account to use; else the app's first one. */
    connectionId?: string
}

/** One app's events. It hands back the picked one. */
export const triggerAppView = defineView<TriggerAppViewParams, EventSelection>({
    id: "automations.catalogApp",
    apply: "immediate",
    actionRow: false,
    Component: dynamic(() => import("./TriggerAppViewBody"), {
        ssr: false,
        loading: () => (
            <PaneBody>
                <ItemHeroSkeleton meta={false} />
                <ListGroupSkeleton rows={6} label mark={false} />
            </PaneBody>
        ),
    }),
})
