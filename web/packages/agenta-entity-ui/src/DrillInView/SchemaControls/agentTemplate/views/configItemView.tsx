import {FieldSkeleton, ItemHeroSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView, type ConfigItemRef} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export interface ConfigItemViewParams {
    /** The tool, by its key in the agent's tools. */
    item: ConfigItemRef
}

/** A tool with no view of its own (a function, a provider's built-in): a form of its settings. */
export const configItemView = defineView<ConfigItemViewParams>({
    id: "agent.configItem",
    apply: "on_save",
    section: "integrations",
    readOnlyOnPhone: true,
    Component: lazyView(
        () => import("./ConfigItemViewBody"),
        <PaneBody>
            <ItemHeroSkeleton />
            <FieldSkeleton />
            <FieldSkeleton />
        </PaneBody>,
    ),
})
