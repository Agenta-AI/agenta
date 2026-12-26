import {useEffect, useRef} from "react"

import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {SkeletonBlock} from "@agenta/ui/ui"
import {defineView, type ViewProps} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export interface IntegrationAddViewParams {
    /** The person left the catalog. */
    onLeft?: () => void
}

const LazyBody = lazyView<IntegrationAddViewParams>(
    () => import("./IntegrationAddViewBody"),
    <PaneBody>
        <SkeletonBlock className="h-control w-full rounded-control" />
        <SkeletonBlock className="h-control w-full rounded-control" />
        <ListGroupSkeleton rows={3} label mark />
        <ListGroupSkeleton rows={6} label mark />
    </PaneBody>,
)

const IntegrationAddView = (props: ViewProps<IntegrationAddViewParams>) => {
    // Here and not in the lazy body, so it also runs when the person leaves before the code loads.
    const left = useRef(props.params.onLeft)
    useEffect(() => () => left.current?.(), [])
    return <LazyBody {...props} />
}

/** "Add integration"; with the target project it only browses and connects (chat, playground). */
export const integrationAddView = defineView<IntegrationAddViewParams>({
    id: "agent.integration.add",
    apply: "immediate",
    section: "integrations",
    Component: IntegrationAddView,
})
