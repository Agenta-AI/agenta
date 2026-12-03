import {useEffect, useState, type ReactNode} from "react"

import type {
    AgentSharingState,
    DisclosedConnection,
    ProjectMemberProfile,
    ShareDisclosure,
    Visibility,
} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {
    PersonAvatar,
    SharingSurface,
    personName,
    useShareDisclosureText,
    type SharingPerson,
    type SharingWriteResult,
} from "@agenta/sessions-ui/sharing"
import {ChoiceSwitch, LoadingButton} from "@agenta/ui/composed"
import {
    Alert,
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Button,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {UsersThreeIcon} from "@phosphor-icons/react"

import {AgentTransferForm} from "./AgentTransferForm"
import {agentSharingCopy as copy} from "./copy"
import {useAgentSharingWrites, type AgentSharingNotice} from "./useAgentSharingWrites"

export interface AgentPrivacyProps {
    agentName: string
    projectName: string
    sharing: AgentSharingState | null | undefined
    disclosure: ShareDisclosure | null | undefined
    loading?: boolean
    loadError?: boolean
    onRetry?: () => void
    /** The owner's profile (the current user when `my_role` is "owner"). */
    owner?: SharingPerson | null
    /** Platforms whose connection to this agent is off. */
    channelsOff?: readonly string[]
    onOpenChannels?: () => void
    members: readonly ProjectMemberProfile[]
    membersSearch: string
    onMembersSearch: (text: string) => void
    membersLoading?: boolean
    membersError?: boolean
    providerLabel?: (connection: DisclosedConnection) => string
    onSetVisibility: (visibility: Visibility) => Promise<SharingWriteResult>
    onTransfer: (userId: string) => Promise<SharingWriteResult>
    onTakeOwnership: () => Promise<SharingWriteResult>
    /** Shows a toast. */
    onNotify?: (message: string) => void
    /** Refetches the sharing state after a 409. */
    onReload?: () => void
}

export type AgentSharingWrites = ReturnType<typeof useAgentSharingWrites>

export interface AgentPrivacyDialogProps extends AgentPrivacyProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Shared with the top bar panel; the dialog makes its own when absent. */
    writes?: AgentSharingWrites
}

const Note = ({notice, owner}: {notice: AgentSharingNotice; owner: string}) => {
    if (notice === "conflict") {
        return <Alert type="warning" showIcon role="status" message={copy.conflict} />
    }
    if (notice === "owner_active") {
        return <Alert type="warning" showIcon message={copy.ownerActive(owner)} />
    }
    if (notice === "failed") return <Alert type="error" showIcon message={copy.saveFailed} />
    return null
}

// A section heading, as in the Share dialog.
const SectionLabel = ({children}: {children: ReactNode}) => (
    <span className="text-label text-muted-foreground">{children}</span>
)

const OwnerRow = ({
    owner,
    you,
    action,
}: {
    owner: SharingPerson
    you: boolean
    action?: ReactNode
}) => (
    <div className="flex h-row-double items-center gap-2">
        <PersonAvatar person={owner} size="default" />
        <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-label">
                {personName(owner)}{" "}
                {you ? <span className="text-muted-foreground">{copy.youSuffix}</span> : null}
            </span>
            {owner.name ? (
                <span className="truncate text-meta text-muted-foreground">{owner.email}</span>
            ) : null}
        </div>
        {action ?? (
            <span className="px-1.5 text-label text-muted-foreground">{copy.ownerRole}</span>
        )}
    </div>
)

/** One choice of the visibility `ChoiceSwitch`: the label over its one-line note. */
const ChoiceSkeleton = () => (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2">
        <div className="flex h-5 items-center">
            <SkeletonBlock className="h-3.5 w-16" />
        </div>
        <div className="flex h-4 items-center">
            <SkeletonBlock className="h-3 w-4/5" />
        </div>
    </div>
)

/** The owner's view while it loads (STATE-02): who can see it, then the owner row. */
const AgentPrivacySkeleton = () => {
    const t = useT(commonCatalog)
    return (
        <div
            role="status"
            aria-busy
            aria-label={t("common.loading")}
            className="flex flex-col gap-4"
        >
            <section className="flex flex-col gap-2">
                <div className="flex h-4.5 items-center">
                    <SkeletonBlock className="h-3 w-32" />
                </div>
                <div className="flex gap-0.5 rounded-lg bg-secondary p-0.5">
                    <ChoiceSkeleton />
                    <ChoiceSkeleton />
                </div>
            </section>
            <section className="flex flex-col gap-2">
                <div className="flex h-4.5 items-center">
                    <SkeletonBlock className="h-3 w-12" />
                </div>
                <div className="flex h-row-double items-center gap-2">
                    <SkeletonBlock shape="mark" className="size-7 shrink-0" />
                    <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex h-4.5 items-center">
                            <SkeletonBlock className="h-3.5 w-24" />
                        </div>
                        <div className="flex h-4 items-center">
                            <SkeletonBlock className="h-3 w-32" />
                        </div>
                    </div>
                    <SkeletonBlock className="h-7 w-36 shrink-0 rounded-md" />
                </div>
            </section>
        </div>
    )
}

export interface AgentPrivacyPanelProps extends AgentPrivacyProps {
    /**
     * The panel is on screen and may act. A confirmation acts only while it is true, and turning
     * it false drops a pending confirmation or transfer step.
     */
    active: boolean
    /** Shared with the top bar control's popover; made here when absent. */
    writes?: AgentSharingWrites
}

/**
 * Who can see the agent and who owns it, with the "Make private?" confirmation and the transfer
 * step. The privacy dialog shows it in a dialog; the Access tab of the agent shows it in place.
 */
export const AgentPrivacyPanel = ({
    active,
    writes: sharedWrites,
    ...props
}: AgentPrivacyPanelProps) => {
    // The texts come from `copy`; this draws the panel again when the language's text loads.
    useT(sharingCatalog)
    const {
        agentName,
        projectName,
        sharing,
        disclosure,
        loading = false,
        loadError = false,
        onRetry,
        owner,
        channelsOff = [],
        onOpenChannels,
        providerLabel,
    } = props
    const ownWrites = useAgentSharingWrites(props)
    const writes = sharedWrites ?? ownWrites
    const [confirm, setConfirm] = useState<Visibility | null>(null)
    const [transferOpen, setTransferOpen] = useState(false)

    const isOwner = sharing?.my_role === "owner"
    const ownerId = sharing?.policy.owner_user_id ?? null
    const visibility = sharing?.policy.visibility ?? "project"
    const ownerName = personName(owner) || ownerId || ""
    const ready = Boolean(sharing) && !loading && !loadError
    // An open confirmation acts only inside the shown panel, on a state that is known and still
    // the owner's: a re-read that fails, loads an account name, or takes the ownership away
    // closes it.
    const writable = active && ready && isOwner
    // A confirmation left pending when the panel goes away does not come back on its own later.
    useEffect(() => {
        if (active) return
        setConfirm(null)
        setTransferOpen(false)
    }, [active])
    const disclosureText = useShareDisclosureText(
        {kind: "agent", agentName, projectName},
        disclosure,
        providerLabel,
    )

    const confirmVisibility = async () => {
        if (!confirm || !writable) return
        await writes.setVisibility(confirm)
        setConfirm(null)
    }

    const takeOwnershipRow = sharing?.can_take_ownership ? (
        <div className="flex flex-wrap items-center gap-2.5">
            <LoadingButton
                className=""
                loading={writes.saving === "take"}
                onClick={() => void writes.takeOwnership()}
            >
                {copy.takeOwnership}
            </LoadingButton>
            <span className="text-meta text-muted-foreground">{copy.takeOwnershipHelp}</span>
        </div>
    ) : null

    let body: ReactNode
    if (loadError) {
        body = (
            <Alert
                type="error"
                showIcon
                message={copy.loadError}
                action={
                    onRetry ? (
                        <Button size="sm" onClick={onRetry}>
                            {copy.retry}
                        </Button>
                    ) : undefined
                }
            />
        )
    } else if (!ready || !sharing) {
        body = <AgentPrivacySkeleton />
    } else if (!ownerId) {
        body = (
            <>
                <Alert type="info" showIcon message={copy.noOwner} />
                {takeOwnershipRow}
            </>
        )
    } else if (!sharing.owner_is_active) {
        body = (
            <>
                <Alert
                    type="info"
                    showIcon
                    message={
                        sharing.can_take_ownership
                            ? copy.ownerLeft(ownerName)
                            : copy.ownerLeftAskAdmin(ownerName)
                    }
                />
                {takeOwnershipRow}
            </>
        )
    } else if (!isOwner) {
        body = (
            <>
                <section className="flex flex-col gap-2">
                    <SectionLabel>{copy.whoSection}</SectionLabel>
                    {/* A two-line row's 32 px Mark, 12 px to its text (CONS-01). */}
                    <div className="flex h-row-double items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
                            <UsersThreeIcon size={16} aria-hidden />
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="text-label">{copy.cardProject}</span>
                            <p className="m-0 text-meta text-muted-foreground">
                                {copy.noteProject(projectName)}
                            </p>
                        </div>
                    </div>
                </section>
                {owner ? (
                    <section className="flex flex-col gap-2">
                        <SectionLabel>{copy.ownerSection}</SectionLabel>
                        <OwnerRow owner={owner} you={false} />
                    </section>
                ) : null}
                <p className="m-0 text-meta text-muted-foreground">{copy.notOwner(ownerName)}</p>
            </>
        )
    } else {
        body = (
            <>
                <section className="flex flex-col gap-2">
                    <SectionLabel>{copy.whoSection}</SectionLabel>
                    {/* Both choices in view, each with what it means, as in the Share dialog. */}
                    <ChoiceSwitch
                        aria-label={copy.whoSection}
                        value={visibility}
                        disabled={writes.saving === "visibility"}
                        onChange={(next) => {
                            if (next !== visibility) setConfirm(next)
                        }}
                        choices={[
                            {
                                value: "private",
                                label: copy.cardPrivate,
                                note: copy.linePrivate,
                            },
                            {
                                value: "project",
                                label: copy.cardProject,
                                note: copy.noteProject(projectName),
                            },
                        ]}
                    />
                </section>
                <section className="flex flex-col gap-2">
                    <SectionLabel>{copy.ownerSection}</SectionLabel>
                    {owner ? (
                        <OwnerRow
                            owner={owner}
                            you
                            action={
                                // The open step has its own Cancel under the picker.
                                transferOpen ? undefined : (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setTransferOpen(true)}
                                    >
                                        {copy.transferButton}
                                    </Button>
                                )
                            }
                        />
                    ) : null}
                    {writable && transferOpen ? (
                        <AgentTransferForm
                            isPrivate={visibility === "private"}
                            ownerUserId={ownerId}
                            members={props.members}
                            membersSearch={props.membersSearch}
                            onMembersSearch={props.onMembersSearch}
                            membersLoading={props.membersLoading}
                            membersError={props.membersError}
                            onTransfer={props.onTransfer}
                            onTransferred={(next) => {
                                setTransferOpen(false)
                                writes.transferred(next)
                            }}
                            onFailed={(result) => writes.settle(result)}
                            onCancel={() => setTransferOpen(false)}
                        />
                    ) : null}
                </section>
            </>
        )
    }

    return (
        <>
            <Note notice={writes.notice} owner={ownerName} />
            {body}
            {ready && channelsOff.length > 0 ? (
                <Alert
                    type="info"
                    showIcon
                    role="status"
                    message={copy.channelsOff(channelsOff)}
                    action={
                        onOpenChannels ? (
                            <Button size="sm" variant="link" onClick={onOpenChannels}>
                                {copy.openChannels}
                            </Button>
                        ) : undefined
                    }
                />
            ) : null}

            <AlertDialog
                open={writable && confirm === "private"}
                onOpenChange={(next) => !next && !writes.saving && setConfirm(null)}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{copy.makePrivateTitle(agentName)}</AlertDialogTitle>
                        <AlertDialogDescription>{copy.makePrivateBody}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={writes.saving === "visibility"}>
                            {copy.cancel}
                        </AlertDialogCancel>
                        <LoadingButton
                            loading={writes.saving === "visibility"}
                            onClick={() => void confirmVisibility()}
                        >
                            {copy.makePrivate}
                        </LoadingButton>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <AlertDialog
                open={writable && confirm === "project"}
                onOpenChange={(next) => !next && !writes.saving && setConfirm(null)}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{disclosureText.title}</AlertDialogTitle>
                        <AlertDialogDescription>{disclosureText.body}</AlertDialogDescription>
                        {disclosureText.personalAccounts.length ? (
                            <ul className="m-0 list-none p-0 text-body text-muted-foreground">
                                {disclosureText.personalAccounts.map((line) => (
                                    <li key={line}>{line}</li>
                                ))}
                            </ul>
                        ) : null}
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={writes.saving === "visibility"}>
                            {disclosureText.cancelLabel}
                        </AlertDialogCancel>
                        <LoadingButton
                            loading={writes.saving === "visibility"}
                            onClick={() => void confirmVisibility()}
                        >
                            {disclosureText.confirmLabel}
                        </LoadingButton>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    )
}

export const AgentPrivacyDialog = ({
    open,
    onOpenChange,
    writes,
    ...props
}: AgentPrivacyDialogProps) => {
    // The texts come from `copy`; this draws the dialog again when the language's text loads.
    useT(sharingCatalog)
    return (
        <SharingSurface
            open={open}
            onOpenChange={onOpenChange}
            title={copy.dialogTitle}
            description={props.agentName}
            footer={<Button onClick={() => onOpenChange(false)}>{copy.done}</Button>}
        >
            <AgentPrivacyPanel {...props} active={open} writes={writes} />
        </SharingSurface>
    )
}
