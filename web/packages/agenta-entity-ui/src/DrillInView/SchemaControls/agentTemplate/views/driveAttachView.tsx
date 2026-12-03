import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export interface DriveAttachViewParams {
    /** The listed drive to change, by its slug. Absent: attach a new drive. */
    slug?: string
}

/**
 * "Attach a drive": pick a drive and its access, or change the access of a listed drive. Attach,
 * Save and "Remove from agent" edit the draft; the agent's Save commits it.
 */
export const driveAttachView = defineView<DriveAttachViewParams>({
    id: "agent.drive.attach",
    apply: "on_save",
    Component: lazyView(() => import("./DriveAttachViewBody")),
})
