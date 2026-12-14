import {Fragment, useState, type ReactNode} from "react"

import {isApprovalNotPendingError} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import {HeightCollapse} from "@agenta/ui/layout"
import {CollapseCaret} from "@agenta/ui/ui"

import type {ApprovalPreviewItem} from "../../model/approvalPreview"
import {useDockFeatures} from "../features"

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

/** The plain title of a dock body: verb and object. */
export const DockTitle = ({children}: {children: ReactNode}) => (
    <p className="m-0 text-body font-medium text-foreground [text-wrap:pretty]">{children}</p>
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
                    <dl className="m-0 mx-3 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 border-0 border-t border-solid border-border-muted py-2 text-body-sm">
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
