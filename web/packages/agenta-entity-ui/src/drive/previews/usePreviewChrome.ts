import {useMemo} from "react"

import type {PaneAction} from "@agenta/ui/pane"

import {type DriveBodyChrome, PLAIN_CHROME, useDriveBodyChrome} from "../openFile"
import {usePreviewCommentSession} from "../previewCommentMode"

const NO_ACTIONS: readonly PaneAction[] = []

/** What a preview puts in the header. `commentable`: its content is there, or on its way. */
export const usePreviewChrome = ({
    commentable,
    actions = NO_ACTIONS,
}: {
    commentable: boolean
    /** Memoized. */
    actions?: readonly PaneAction[]
}) => {
    const comment = usePreviewCommentSession() !== null && commentable ? "on" : "off"
    useDriveBodyChrome(
        useMemo<DriveBodyChrome>(() => ({...PLAIN_CHROME, comment, actions}), [comment, actions]),
    )
}
