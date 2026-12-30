import {FieldSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export interface DriveAttachViewParams {
    /** The listed volume to change, by its slug. Absent: attach a new volume. */
    slug?: string
}

/**
 * "Attach a volume": pick a volume and its access, or change the access of a listed one. Attach,
 * Save and "Remove from agent" edit the draft; the agent's Save commits it.
 */
export const driveAttachView = defineView<DriveAttachViewParams>({
    id: "agent.drive.attach",
    apply: "on_save",
    section: "volumes",
    Component: lazyView(
        () => import("./DriveAttachViewBody"),
        <PaneBody>
            <FieldSkeleton />
            <FieldSkeleton control="choice" />
        </PaneBody>,
    ),
})
