import {useEffect, useId, useRef, useState} from "react"

import type {ProjectMemberProfile} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {MemberPicker, personName, type SharingPerson} from "@agenta/sessions-ui/sharing"
import {Banner} from "@agenta/ui/composed"
import {PaneConfirmDialog, isFreeEscape} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"

/** The project's members for the current search. */
export interface MemberSearch {
    list: readonly ProjectMemberProfile[]
    search: string
    onSearch: (text: string) => void
    status: "loading" | "failed" | "ready"
    onRetry: () => void
    retrying?: boolean
}

export interface AgentTransferFormProps {
    agentName: string
    isPrivate: boolean
    ownerUserId: string
    members: MemberSearch
    /** The person the server refused: not a member of the project any more. */
    invalidTargetId: string | null
    saving: boolean
    onTransfer: (target: SharingPerson) => Promise<void>
    onCancel: () => void
}

/** The transfer step under the owner: pick the new owner, then confirm. */
export const AgentTransferForm = ({
    agentName,
    isPrivate,
    ownerUserId,
    members,
    invalidTargetId,
    saving,
    onTransfer,
    onCancel,
}: AgentTransferFormProps) => {
    const t = useT(sharingCatalog, commonCatalog)
    const titleId = useId()
    const reasonId = useId()
    const [target, setTarget] = useState<SharingPerson | null>(null)
    const [confirming, setConfirming] = useState(false)
    const name = personName(target)
    const invalid = target !== null && target.user_id === invalidTargetId
    const rootRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        rootRef.current?.querySelector("input")?.focus()
    }, [])

    return (
        <div
            ref={rootRef}
            role="group"
            aria-labelledby={titleId}
            className="mt-4 flex flex-col gap-2 rounded-md bg-muted p-3"
            onKeyDown={(event) => {
                if (!isFreeEscape(event)) return
                event.stopPropagation()
                onCancel()
            }}
        >
            <span id={titleId} className="text-label font-medium leading-5 text-foreground">
                {t("entityUi.sharing.transferButton")}
            </span>
            <MemberPicker
                mode="single"
                members={members.list}
                search={members.search}
                onSearch={members.onSearch}
                selected={target ? [target] : []}
                onPick={setTarget}
                onRemove={() => setTarget(null)}
                excludeUserIds={[ownerUserId]}
                invalidUserIds={invalid && target ? [target.user_id] : []}
                loading={members.status === "loading"}
                error={members.status === "failed"}
                onRetry={members.onRetry}
                retrying={members.retrying}
                disabled={saving}
                placeholder={t("entityUi.sharing.transferPickerPlaceholder")}
            />
            {invalid ? (
                <p id={reasonId} role="alert" className="m-0 text-meta text-destructive">
                    {t("entityUi.sharing.transferInvalid", {name})}
                </p>
            ) : null}
            <div className="flex justify-end gap-2 in-data-[part-size=phone]:*:flex-1">
                <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
                    {t("common.cancel")}
                </Button>
                {/* Off but focusable, and one element throughout (a tooltip would replace it): the
                closed question gives the focus back to it. The line above says why it is off. */}
                <Button
                    size="sm"
                    disabled={!target || saving}
                    aria-disabled={invalid || undefined}
                    aria-describedby={invalid ? reasonId : undefined}
                    className={invalid ? "opacity-50" : undefined}
                    onClick={() => (invalid ? undefined : setConfirming(true))}
                >
                    {t("entityUi.sharing.transferShort")}
                </Button>
            </div>
            <PaneConfirmDialog
                open={confirming && target !== null}
                onOpenChange={() => setConfirming(false)}
                title={t("entityUi.sharing.transferTo", {agent: agentName, name})}
                description={
                    isPrivate ? (
                        <>
                            <Banner tone="warning">
                                {t("entityUi.sharing.transferPrivateWarning", {name})}
                            </Banner>
                            <p className="m-0 text-meta">
                                {t("entityUi.sharing.transferPrivateChats")}
                            </p>
                        </>
                    ) : (
                        t("entityUi.sharing.transferShared", {name})
                    )
                }
                confirmLabel={t("entityUi.sharing.transferShort")}
                tone={isPrivate ? "destructive" : "default"}
                onConfirm={() => (target ? onTransfer(target) : undefined)}
            />
        </div>
    )
}
