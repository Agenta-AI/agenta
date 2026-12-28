import {ApprovalDock, DockStack, type ApprovalDockAsker, type DockAccess} from "@agenta/chat/dock"
import type {PendingApproval} from "@agenta/chat/model"
import {ShieldCheck} from "@phosphor-icons/react"

const answer = async () => undefined

/** The approval dock in a one-dock stack, as the chat shows it. */
export const ApprovalDockDemo = ({
    approvals,
    access = {kind: "can-answer"},
    composerHasDraft = false,
    asker,
    className = "w-[560px]",
}: {
    approvals: PendingApproval[]
    access?: DockAccess
    composerHasDraft?: boolean
    asker?: ApprovalDockAsker
    className?: string
}) => (
    <div className={className}>
        <DockStack
            entries={[
                {
                    key: "approval-story",
                    kind: asker ? "session-approval" : "approval",
                    name: asker?.sessionName ?? "Approval",
                    mark: <ShieldCheck />,
                    status: "Needs approval",
                    render: () => (
                        <ApprovalDock
                            approvals={approvals}
                            respond={answer}
                            respondAll={answer}
                            access={access}
                            composerHasDraft={composerHasDraft}
                            asker={asker}
                        />
                    ),
                },
            ]}
        />
    </div>
)
