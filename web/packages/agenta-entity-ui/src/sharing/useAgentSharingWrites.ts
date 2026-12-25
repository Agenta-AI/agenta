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
    /** The name as the texts say it, never empty. */
    agentName: string
    onSetVisibility: (visibility: Visibility) => Promise<SharingWriteResult>
    onTransfer: (userId: string) => Promise<SharingWriteResult>
    onTakeOwnership: () => Promise<SharingWriteResult>
    /** Reads the state again after the server refused a change. */
    onReload?: () => void
    onSaved: (write: AgentSharingWrite) => void
}

/** Sends the writes, and says how each one ended: a toast, a notice, or an invalid new owner. */
export const useAgentSharingWrites = ({
    agentName,
    onSetVisibility,
    onTransfer,
    onTakeOwnership,
    onReload,
    onSaved,
}: AgentSharingWritesOptions) => {
    const t = useT(sharingCatalog, commonCatalog)
    const toast = usePaneToast()
    const [notice, setNotice] = useState<AgentSharingNotice | null>(null)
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
        switch (result) {
            case "ok":
                setNotice(null)
                toast.show({kind: "success", text: savedText(write)})
                onSaved(write)
                return
            case "conflict":
            case "owner_active":
                setNotice(result)
                onReload?.()
                return
            case "invalid_grantee":
                if (write.kind === "transfer") {
                    setInvalidTargetId(write.target.user_id)
                    return
                }
                break
            case "not_shareable":
            case "failed":
                break
        }
        toast.show({
            id: FAILED_TOAST,
            kind: "error",
            text: t("entityUi.sharing.saveFailed"),
            action: {label: t("common.retry"), onSelect: () => void run(write)},
            pinned: true,
        })
    }

    return {notice, saving, invalidTargetId, run}
}
