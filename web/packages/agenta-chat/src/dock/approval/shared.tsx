import {Fragment, useEffect, useRef, useState, type ReactNode} from "react"

import {isApprovalNotPendingError} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import {HeightCollapse} from "@agenta/ui/layout"
import {CollapseCaret, Spinner} from "@agenta/ui/ui"

import type {ApprovalPreviewItem} from "../../model/approvalPreview"
import type {DockAction, DockShellProps} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot} from "../slot"
import type {DockAccess} from "../types"

/** The time a dock that closes on its own keeps its reason on screen. */
export const SELF_CLOSE_MS = 2000

/** The footer for the viewer's access: the actions, off while access loads, or the lock line. */
export const useAccessFooter = (
    access: DockAccess,
    actions: DockAction[],
): Pick<DockShellProps, "actions" | "footerStart" | "lock"> & {canAnswer: boolean} => {
    const t = useT(approvalDockCatalog)
    switch (access.kind) {
        case "can-answer":
            return {actions, canAnswer: true}
        case "checking":
            return {
                actions: actions.map((action) => ({...action, disabled: true})),
                footerStart: (
                    <>
                        <Spinner size="small" />
                        <span className="[text-wrap:pretty]">
                            {t("chat.approvalDock.checking")}
                        </span>
                    </>
                ),
                canAnswer: false,
            }
        case "unknown":
            return {
                actions: [
                    {
                        label: t("chat.approvalDock.tryAgain"),
                        onPress: access.retry,
                        role: "primary",
                    },
                ],
                footerStart: (
                    <span className="[text-wrap:pretty]">
                        {t("chat.approvalDock.accessUnknown")}
                    </span>
                ),
                canAnswer: false,
            }
        case "read-only":
            return {lock: {line: access.line}, canAnswer: false}
    }
}

/**
 * A request answered in another place: the dock shows "Answered elsewhere" and closes on its own.
 * `guard` wraps an answer so that error ends the dock instead of asking again.
 */
export const useLostRequest = () => {
    const [lost, setLost] = useState(false)
    const guard = async (run: () => Promise<void>) => {
        try {
            await run()
        } catch (error) {
            if (isApprovalNotPendingError(error)) setLost(true)
            throw error
        }
    }
    return {lost, guard}
}

/** A dock that can no longer succeed answers itself `SELF_CLOSE_MS` after it ends. */
export const useSelfClose = (ended: boolean, run: () => unknown, outcome: string) => {
    const slot = useDockSlot()
    const latest = useRef({slot, run, outcome})
    latest.current = {slot, run, outcome}
    useEffect(() => {
        if (!ended) return
        const timer = setTimeout(() => {
            const {slot: now, run: answer, outcome: said} = latest.current
            void now.answer(answer, {outcome: said})
        }, SELF_CLOSE_MS)
        return () => clearTimeout(timer)
    }, [ended])
}

/** The plain title of a dock body: verb and object. */
export const DockTitle = ({children}: {children: ReactNode}) => (
    <p className="m-0 text-label font-medium text-foreground [text-wrap:pretty]">{children}</p>
)

/**
 * The gray message box: the ask in one sentence. A click opens the details in the same box: the
 * whole message, a divider, then compact label and value lines.
 */
export const MessageBox = ({sentence, items}: {sentence: string; items: ApprovalPreviewItem[]}) => {
    const t = useT(approvalDockCatalog)
    const {details} = useDockFeatures()
    const [open, setOpen] = useState(false)
    const opens = details && items.length > 0
    const text = <span className="block [text-wrap:pretty]">{sentence}</span>
    return (
        <div className="rounded-md bg-secondary" data-testid="approval-message">
            {opens ? (
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen((value) => !value)}
                    className="box-border block w-full cursor-pointer rounded-md border-0 bg-transparent px-3 py-2 text-left font-[inherit] text-body text-foreground focus-ring"
                >
                    {text}
                    <span className="mt-1 flex items-center gap-1.5 text-meta text-muted-foreground">
                        <CollapseCaret open={open} />
                        {open
                            ? t("chat.approvalDock.hideDetails")
                            : t("chat.approvalDock.seeDetails", {count: items.length})}
                    </span>
                </button>
            ) : (
                <div className="px-3 py-2 text-body text-foreground">{text}</div>
            )}
            {opens ? (
                <HeightCollapse open={open} fade>
                    <dl className="m-0 mx-3 grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1 border-0 border-t border-solid border-border py-2 text-meta">
                        {items.map((item, index) => (
                            <Fragment key={`${item.title}-${index}`}>
                                <dt className="text-muted-foreground">{item.title}</dt>
                                <dd className="m-0 whitespace-pre-wrap break-words text-foreground">
                                    {item.detail ?? ""}
                                </dd>
                            </Fragment>
                        ))}
                    </dl>
                </HeightCollapse>
            ) : null}
        </div>
    )
}
