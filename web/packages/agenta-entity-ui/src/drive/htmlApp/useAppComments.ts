/** Comments on the app's page: the host picks and places the pins, the layer over it draws them. */
import {useCallback, useEffect, useMemo, useRef, useState, type RefObject} from "react"

import {
    frameRectToRoot,
    toPinQueries,
    usePreviewComments,
    type PreviewPick,
    type PreviewPinRect,
    type PreviewRect,
} from "@agenta/editor/quote-selection"
import type {HtmlAppHost, PickedPayload} from "@agenta/entities/drive"
import type {PickerRect} from "@agenta/shared/previewPicker"

import {previewTarget, usePreviewCommentMode, usePreviewCommentSession} from "../previewCommentMode"

const toPick = ({element, text}: PickedPayload, at: PreviewRect): PreviewPick => ({
    anchor: {
        type: "element",
        format: "html",
        selector: element.selector,
        tag: element.tag,
        openTag: element.openTag,
        point: element.point,
    },
    text,
    rect: at,
})

export function useAppComments({
    host,
    frameRef,
    rootRef,
    path,
    displayPath,
    mountId,
    docVersion,
}: {
    host: HtmlAppHost
    frameRef: RefObject<HTMLIFrameElement | null>
    rootRef: RefObject<HTMLDivElement | null>
    /** The page on screen: the comment's target. */
    path: string
    displayPath: string
    mountId?: string
    /** Null while no page is up. */
    docVersion: number | null
}) {
    const sessionId = usePreviewCommentSession()
    const {enabled: commenting, setEnabled: setCommenting} = usePreviewCommentMode()
    const [pick, setPick] = useState<PreviewPick | null>(null)
    const [pinRects, setPinRects] = useState<PreviewPinRect[]>([])
    const target = useMemo(
        () => previewTarget(path, displayPath, mountId),
        [path, displayPath, mountId],
    )
    const comments = usePreviewComments(sessionId, target)
    const pins = useMemo(() => toPinQueries(comments), [comments])

    useEffect(() => host.setPins?.(pins), [host, pins])

    useEffect(() => {
        if (commenting) host.startPick?.()
        else {
            host.stopPick?.()
            setPick(null)
        }
    }, [host, commenting])

    useEffect(() => {
        setPick(null)
        setPinRects([])
    }, [path, docVersion])

    const inRoot = useCallback(
        (rect: PickerRect): PreviewRect | null => {
            const frame = frameRef.current
            const root = rootRef.current
            return frame && root ? frameRectToRoot(rect, frame, root) : null
        },
        [frameRef, rootRef],
    )

    useEffect(
        () =>
            host.onPicked?.((picked) => {
                const at = inRoot(picked.rect)
                if (at) setPick(toPick(picked, at))
            }),
        [host, inRoot],
    )
    useEffect(
        () =>
            host.onPinRects?.((rects) =>
                setPinRects(rects.map(({id, rect}) => ({id, rect: rect ? inRoot(rect) : null}))),
            ),
        [host, inRoot],
    )
    useEffect(() => host.onPickCancel?.(() => setCommenting(false)), [host, setCommenting])
    const commentingRef = useRef(commenting)
    commentingRef.current = commenting
    useEffect(
        () => host.onPickToggle?.(() => setCommenting(!commentingRef.current)),
        [host, setCommenting],
    )
    const [dismissSignal, setDismissSignal] = useState(0)
    useEffect(() => host.onPickDismiss?.(() => setDismissSignal((n) => n + 1)), [host])
    const holdPick = useCallback((held: boolean) => host.holdPick?.(held), [host])
    useEffect(() => {
        if (sessionId) host.allowPickKeys?.()
    }, [host, sessionId])

    return {
        sessionId,
        target,
        pick,
        onPickConsumed: () => setPick(null),
        onNoteChange: holdPick,
        dismissSignal,
        onRevealPin: ({id}: {id: string}) => host.revealPin?.(id),
        commenting,
        pinRects,
    }
}
