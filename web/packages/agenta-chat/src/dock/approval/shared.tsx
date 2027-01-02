import {useState, type ReactNode} from "react"

import {
    isApprovalLostError,
    isApprovalNotResumedError,
    isRequestEndedError,
} from "@agenta/entities/session"
import {createT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import {PayBox} from "@agenta/ui/dock"
import {cn} from "@agenta/ui/styles"

import type {ApprovalPreviewItem} from "../../model/approvalPreview"
import {useDockFeatures} from "../features"
import {REQUEST_TEXT} from "../text"

const tNow = createT(approvalDockCatalog)

/** What the user must do when an answer cannot continue the run; null for any other failure. */
export const deadEndText = (error: unknown): string | null =>
    isApprovalNotResumedError(error)
        ? tNow("chat.approvalDock.answerSavedRetryHint")
        : isApprovalLostError(error)
          ? tNow("chat.approvalDock.approvalLost")
          : null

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
            if (isRequestEndedError(error)) setLost(true)
            throw error
        }
    }
    return {lost, guard}
}

/** The plain title of a dock body: verb and object. */
export const DockTitle = ({children}: {children: ReactNode}) => (
    <p className={cn("m-0 font-medium [text-wrap:pretty]", REQUEST_TEXT)}>{children}</p>
)

/**
 * The ask: its sentence as plain text, then the gray box of what it sends (the first readable
 * field). A press opens the whole text and the other fields.
 */
export const ApprovalMessage = ({
    sentence,
    items,
}: {
    sentence: string
    items: ApprovalPreviewItem[]
}) => {
    const {details} = useDockFeatures()
    const [first, ...rest] = items
    const head = first?.detail ? first : undefined
    const others = head ? rest : items
    return (
        <>
            <p className={cn("m-0 [text-wrap:pretty]", REQUEST_TEXT)}>{sentence}</p>
            {head ? (
                <PayBox
                    label={head.title}
                    text={head.detail}
                    opens={details}
                    details={others.map((item) => ({label: item.title, value: item.detail ?? ""}))}
                    data-testid="approval-message"
                />
            ) : null}
        </>
    )
}
