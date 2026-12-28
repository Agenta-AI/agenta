import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatChangeCardStatesCatalog from "@agenta/i18n/catalogs/chat.changeCardStates"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow, IconTile} from "@agenta/ui/composed"
import {Button, Spinner} from "@agenta/ui/ui"
import {LockSimple} from "@phosphor-icons/react"

import {AgentMark} from "../../components/changeParts"
import type {ChangeCallState, NotSavedReason} from "../../model"

/** A saved change is a name in the answer, a denied one is the answer's own words. */
export type OpenChangeState = Exclude<
    ChangeCallState,
    {kind: "pending"} | {kind: "saved"} | {kind: "denied"}
>

const REASON_KEYS = {
    conflict: "chat.transcript.changeConflict",
    access_denied: "chat.changeCardStates.reasonAccessDenied",
    invalid_configuration: "chat.changeCardStates.reasonInvalidConfiguration",
    no_change: "chat.changeCardStates.reasonNoChange",
    failed: "chat.changeCardStates.reasonFailed",
} as const satisfies Record<NotSavedReason, string>

/** A change that is being saved, was not saved, or waits for someone else. */
export const AgentChangeCard = ({
    state,
    agentName,
    workflowId,
    sections,
    onTryAgain,
}: {
    state: OpenChangeState
    agentName?: string
    workflowId?: string
    /** "Instructions and Web search". */
    sections?: string
    onTryAgain?: () => void
}) => {
    const t = useT(chatTranscriptCatalog, chatChangeCardStatesCatalog)
    const mark: ReactNode = <AgentMark workflowId={workflowId} size={32} />
    switch (state.kind) {
        case "waiting":
            return (
                <CardRow
                    role="status"
                    mark={mark}
                    title={agentName ?? t("chat.transcript.changeSavingPlain")}
                    detail={
                        sections
                            ? t("chat.transcript.changeSaving", {sections})
                            : agentName
                              ? t("chat.transcript.changeSavingPlain")
                              : null
                    }
                    end={<Spinner className="mr-1" />}
                />
            )
        case "not_saved":
            return (
                <CardRow
                    mark={mark}
                    title={t("chat.transcript.changeNotSaved")}
                    detail={t(REASON_KEYS[state.reason])}
                    end={
                        state.reason === "conflict" && onTryAgain ? (
                            <Button variant="ghost" size="sm" onClick={onTryAgain}>
                                {t("chat.transcript.tryAgain")}
                            </Button>
                        ) : null
                    }
                />
            )
        case "read_only":
            return (
                <CardRow
                    mark={
                        <IconTile size={32}>
                            <LockSimple />
                        </IconTile>
                    }
                    title={t("chat.changeCardStates.readOnly")}
                    detail={t("chat.changeCardStates.readOnlyDetail")}
                />
            )
        default: {
            const unreachable: never = state
            return unreachable
        }
    }
}
