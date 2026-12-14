import {useState, type ReactNode} from "react"

import {isApprovalNotPendingError} from "@agenta/entities/session"
import {PayBox} from "@agenta/ui/dock"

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
 * The ask: its sentence as the title, then the gray box of what it sends (the first readable
 * field). A press opens the whole text and the other fields.
 */
export const ApprovalMessage = ({
    sentence,
    items,
    titled = true,
}: {
    sentence: string
    items: ApprovalPreviewItem[]
    /** Off under a title the dock already shows: the sentence reads as plain text. */
    titled?: boolean
}) => {
    const {details} = useDockFeatures()
    const [first, ...rest] = items
    const head = first?.detail ? first : undefined
    const others = head ? rest : items
    return (
        <>
            {titled ? (
                <DockTitle>{sentence}</DockTitle>
            ) : (
                <p className="m-0 text-body text-foreground [text-wrap:pretty]">{sentence}</p>
            )}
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
