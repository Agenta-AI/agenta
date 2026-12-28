import {useState, type ReactNode} from "react"

import type {Visibility} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {PersonAvatar, personName} from "@agenta/sessions-ui/sharing"
import {
    Banner,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadingButton,
    SteadyTooltip,
} from "@agenta/ui/composed"
import {PaneDialog} from "@agenta/ui/pane"
import {Button, Popover, PopoverContent, PopoverTrigger, SkeletonBlock} from "@agenta/ui/ui"
import {LockIcon, UsersThreeIcon, WarningCircleIcon} from "@phosphor-icons/react"

import {ownershipOf, useNoOwnerText} from "./agentOwnership"
import {AgentPrivacyPanel, type AgentPrivacyProps, type AgentSharing} from "./AgentPrivacyPanel"
import {useAgentSharingWrites, type AgentSharingNotice} from "./useAgentSharingWrites"

const STATUS = {
    private: {icon: LockIcon, label: "entityUi.sharing.statusPrivate"},
    project: {icon: UsersThreeIcon, label: "entityUi.sharing.statusShared"},
    unknown: {icon: WarningCircleIcon, label: "entityUi.sharing.accessTitle"},
} as const

export interface AgentAccessControlProps {
    /** What the agent's list row says: null while it loads, "unknown" when it could not. */
    status: Visibility | "unknown" | null
    /** No room for the name: it moves to the tooltip. */
    iconOnly?: boolean
    /** Reads the agent's sharing state; it runs only while the popover or the dialog is open. */
    read: (render: (props: AgentPrivacyProps) => ReactNode) => ReactNode
}

/** Who can see the agent, in a header: a button, a summary, and the dialog that changes it. */
export const AgentAccessControl = ({status, iconOnly = false, read}: AgentAccessControlProps) => {
    const t = useT(sharingCatalog, commonCatalog)
    const [open, setOpen] = useState(false)
    const [dialog, setDialog] = useState<{notice: AgentSharingNotice | null} | null>(null)
    if (status === null) return <SkeletonBlock className="h-7 w-20 shrink-0" />
    const {icon: Icon, label} = STATUS[status]
    const openDialog = (notice: AgentSharingNotice | null) => {
        setOpen(false)
        setDialog({notice})
    }
    return (
        <>
            <Popover open={open} onOpenChange={setOpen}>
                <SteadyTooltip title={iconOnly ? t(label) : undefined}>
                    <span className="inline-flex shrink-0">
                        <PopoverTrigger asChild>
                            <Button
                                variant="ghost"
                                size={iconOnly ? "icon-sm" : "sm"}
                                aria-label={iconOnly ? t(label) : undefined}
                            >
                                <Icon aria-hidden />
                                {iconOnly ? null : t(label)}
                            </Button>
                        </PopoverTrigger>
                    </span>
                </SteadyTooltip>
                <PopoverContent align="end" className="flex w-82.5 flex-col gap-3 p-3">
                    <h2 className="m-0 text-label font-medium leading-5 text-foreground">
                        {t("entityUi.sharing.whoSection")}
                    </h2>
                    {read((props) => (
                        <AccessSummary {...props} onOpenDialog={openDialog} />
                    ))}
                </PopoverContent>
            </Popover>
            <PaneDialog
                open={dialog !== null}
                onClose={() => setDialog(null)}
                title={t("entityUi.sharing.accessTitle")}
                footer={<Button onClick={() => setDialog(null)}>{t("common.done")}</Button>}
            >
                {read((props) => (
                    <AgentPrivacyPanel
                        {...props}
                        openingNotice={dialog?.notice}
                        onOpenChannels={() => {
                            setDialog(null)
                            props.onOpenChannels?.()
                        }}
                    />
                ))}
            </PaneDialog>
        </>
    )
}

type AccessSummaryProps = AgentPrivacyProps & {
    onOpenDialog: (notice: AgentSharingNotice | null) => void
}

const AccessSummary = ({load, ...props}: AccessSummaryProps) => {
    const t = useT(sharingCatalog, commonCatalog)
    switch (load.kind) {
        case "ready":
            return <LoadedSummary {...props} sharing={load.value} />
        case "error":
            return (
                <Banner
                    tone="destructive"
                    actions={
                        load.onRetry
                            ? [
                                  {
                                      label: t("common.retry"),
                                      busy: load.retrying,
                                      onSelect: load.onRetry,
                                  },
                              ]
                            : undefined
                    }
                >
                    {t("entityUi.sharing.loadErrorLine")}
                </Banner>
            )
        default:
            return (
                <div
                    role="status"
                    aria-busy
                    aria-label={t("entityUi.sharing.loading")}
                    className="flex flex-col gap-2"
                >
                    <SkeletonBlock className="h-3" />
                    <SkeletonBlock className="h-3 w-3/5" />
                </div>
            )
    }
}

const LoadedSummary = ({
    sharing: {state},
    agentId,
    agentName: givenName,
    projectName,
    owner,
    onOpenDialog,
    onSetVisibility,
    onTransfer,
    onTakeOwnership,
    onReload,
}: Omit<AccessSummaryProps, "load"> & {sharing: AgentSharing}) => {
    const t = useT(sharingCatalog)
    const ownership = ownershipOf(state, owner)
    const noOwner = useNoOwnerText(ownership)
    const writes = useAgentSharingWrites({
        agentId,
        agentName: givenName || t("entityUi.sharing.yourAgent"),
        named: Boolean(givenName),
        onSetVisibility,
        onTransfer,
        onTakeOwnership,
        onReload,
        onNotice: onOpenDialog,
    })
    const note = () => {
        if (state.policy.visibility === "private") return t("entityUi.sharing.noteMe")
        const everyone = projectName
            ? t("entityUi.sharing.noteProject", {project: projectName})
            : t("entityUi.sharing.noteProjectUnnamed")
        return `${everyone} ${t("entityUi.sharing.chatsStayPrivate")}`
    }
    const mine = ownership.kind === "mine"
    return (
        <>
            <p className="m-0 text-meta font-normal text-muted-foreground">{noOwner ?? note()}</p>
            {ownership.kind === "none" || ownership.kind === "left" ? (
                ownership.canTake ? (
                    <LoadingButton
                        variant="ghost"
                        className="self-start"
                        loading={writes.saving === "take"}
                        onClick={() => void writes.run({kind: "take"})}
                    >
                        {t("entityUi.sharing.takeOwnership")}
                    </LoadingButton>
                ) : null
            ) : (
                <ListGroup aria-label={t("entityUi.sharing.ownerSection")}>
                    {owner ? (
                        <ListRow
                            mark={<PersonAvatar person={owner} />}
                            title={t(
                                mine ? "entityUi.sharing.ownerRowYou" : "entityUi.sharing.ownerRow",
                                {name: personName(owner)},
                            )}
                            end={
                                mine
                                    ? {
                                          kind: "action",
                                          label: t("entityUi.sharing.change"),
                                          onSelect: () => onOpenDialog(null),
                                      }
                                    : undefined
                            }
                        />
                    ) : (
                        <ListRowSkeleton />
                    )}
                </ListGroup>
            )}
        </>
    )
}
