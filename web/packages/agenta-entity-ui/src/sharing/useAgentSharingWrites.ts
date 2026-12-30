import {useState} from "react"

import type {Visibility} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {personName, type SharingPerson, type SharingWriteResult} from "@agenta/sessions-ui/sharing"
import {usePaneToast} from "@agenta/ui/pane"

const FAILED_TOAST = "agent-sharing-failed"

/** The three changes a person can make to who sees and owns an agent. */
export type AgentSharingWrite =
    | {kind: "visibility"; visibility: Visibility}
    | {kind: "take"}
    | {kind: "transfer"; target: SharingPerson}

/** What the server said that the person must read before the next change. */
export type AgentSharingNotice = "conflict" | "owner_active"

export interface AgentSharingWritesOptions {
    agentId: string
    /** The name as the texts say it, never empty. */
    agentName: string
    /** False: the texts say "your agent", which can start one. */
    named: boolean
    onSetVisibility: (visibility: Visibility) => Promise<SharingWriteResult>
    onTransfer: (userId: string) => Promise<SharingWriteResult>
    onTakeOwnership: () => Promise<SharingWriteResult>
    /** Reads the state again after the server refused a change. */
    onReload?: () => void
    openingNotice?: AgentSharingNotice | null
    /** The server refused a change, and the person must read why. */
    onNotice?: (notice: AgentSharingNotice) => void
    onSaved?: (write: AgentSharingWrite) => void
}

const startUpper = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)

/** Sends the writes, and says how each one ended: a toast, a notice, or an invalid new owner. */
export const useAgentSharingWrites = ({
    agentId,
    agentName,
    named,
    onSetVisibility,
    onTransfer,
    onTakeOwnership,
    onReload,
    openingNotice = null,
    onNotice,
    onSaved,
}: AgentSharingWritesOptions) => {
    const t = useT(sharingCatalog, commonCatalog)
    const toast = usePaneToast(agentId)
    const [notice, setNotice] = useState<AgentSharingNotice | null>(openingNotice)
    const [saving, setSaving] = useState<AgentSharingWrite["kind"] | null>(null)
    const [invalidTargetId, setInvalidTargetId] = useState<string | null>(null)

    const send = (write: AgentSharingWrite) => {
        switch (write.kind) {
            case "visibility":
                return onSetVisibility(write.visibility)
            case "take":
                return onTakeOwnership()
            case "transfer":
                return onTransfer(write.target.user_id)
        }
    }

    const savedText = (write: AgentSharingWrite) => {
        switch (write.kind) {
            case "visibility":
                return write.visibility === "private"
                    ? t("entityUi.sharing.toastPrivate", {agent: agentName})
                    : t("entityUi.sharing.toastShared", {agent: agentName})
            case "take":
                return t("entityUi.sharing.toastTookOwnership", {agent: agentName})
            case "transfer":
                return t("entityUi.sharing.toastTransferred", {
                    name: personName(write.target),
                    agent: agentName,
                })
        }
    }

    const run = async (write: AgentSharingWrite): Promise<void> => {
        toast.dismiss(FAILED_TOAST)
        setSaving(write.kind)
        const result = await send(write).catch((): SharingWriteResult => "failed")
        setSaving(null)
        const text = t("entityUi.sharing.saveFailed")
        switch (result) {
            case "ok":
                setNotice(null)
                toast.show({
                    kind: "success",
                    text: named ? savedText(write) : startUpper(savedText(write)),
                })
                onSaved?.(write)
                return
            case "conflict":
            case "owner_active":
                setNotice(result)
                onNotice?.(result)
                onReload?.()
                return
            case "invalid_grantee":
                if (write.kind === "transfer") {
                    setInvalidTargetId(write.target.user_id)
                    return
                }
                toast.show({id: FAILED_TOAST, kind: "error", text})
                return
            // The same change is refused again, so there is no Retry.
            case "not_shareable":
                toast.show({id: FAILED_TOAST, kind: "error", text})
                return
            case "failed":
                toast.show({
                    id: FAILED_TOAST,
                    kind: "error",
                    text,
                    action: {label: t("common.retry"), onSelect: () => void run(write)},
                    pinned: true,
                })
        }
    }

    /** A new transfer: the refused person may have joined the project since. */
    const clearInvalidTarget = () => setInvalidTargetId(null)

    return {notice, saving, invalidTargetId, clearInvalidTarget, run}
}
