import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export type IntegrationAddViewParams = Record<string, never>

/** "Add integration"; with the target project it only browses and connects (chat, playground). */
export const integrationAddView = defineView<IntegrationAddViewParams>({
    id: "agent.integration.add",
    apply: "immediate",
    section: "integrations",
    Component: lazyView(
        () => import("./IntegrationAddViewBody"),
        <PaneBody>
            <SkeletonBlock className="h-control w-full rounded-control" />
            <SkeletonBlock className="h-control w-full rounded-control" />
            <ListGroupSkeleton rows={3} label mark end />
            <ListGroupSkeleton rows={6} label mark />
        </PaneBody>,
    ),
})
