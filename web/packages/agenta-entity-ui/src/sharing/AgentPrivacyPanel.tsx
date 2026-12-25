import {useEffect, useRef, useState, type ReactNode} from "react"

import {useToolIntegrationDetail} from "@agenta/entities/gatewayTool"
import type {
    AgentSharingState,
    DisclosedConnection,
    ShareDisclosure,
    Visibility,
} from "@agenta/entities/sharing"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import sharingCatalog from "@agenta/i18n/catalogs/entityUi.sharing"
import {
    PersonAvatar,
    joinNames,
    personName,
    useShareDisclosureText,
    type PersonalAccountApp,
    type SharingPerson,
    type SharingWriteResult,
} from "@agenta/sessions-ui/sharing"
import {
    Banner,
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    ScopeSwitch,
    type GroupLabelAction,
} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {PaneConfirmDialog, PaneLoadView, type PaneLoad} from "@agenta/ui/pane"
import {UserIcon} from "@phosphor-icons/react"

import {ProviderLogo} from "../DrillInView/SchemaControls/sectionGroups"

import {AgentPrivacySkeleton} from "./AgentPrivacySkeleton"
import {AgentTransferForm, type MemberSearch} from "./AgentTransferForm"
import {useAgentSharingWrites} from "./useAgentSharingWrites"

/** An agent is private to its owner or shared with its project: two of the three scope levels. */
type AgentScope = "me" | "project"
const SCOPE_OF: Record<Visibility, AgentScope> = {private: "me", project: "project"}
const VISIBILITY_OF: Record<AgentScope, Visibility> = {me: "private", project: "project"}

export interface AgentSharing {
    state: AgentSharingState
    disclosure: ShareDisclosure | null | undefined
}

export interface AgentPrivacyProps {
    agentId: string
    agentName: string
    projectName: string
    load: PaneLoad<AgentSharing>
    /** The owner's profile; null while it loads. */
    owner: SharingPerson | null
    /** Platforms whose connection to this agent is off. */
    channelsOff?: readonly string[]
    onOpenChannels?: () => void
    members: MemberSearch
    providerLabel?: (connection: DisclosedConnection) => string
    onSetVisibility: (visibility: Visibility) => Promise<SharingWriteResult>
    onTransfer: (userId: string) => Promise<SharingWriteResult>
    onTakeOwnership: () => Promise<SharingWriteResult>
    /** Reads the sharing state again after a refused write. */
    onReload?: () => void
}

/** Who the reader is to this agent, and whether anyone owns it. */
type Ownership =
    | {kind: "mine"; ownerId: string}
    | {kind: "someone-else"; ownerName: string}
    | {kind: "none"; canTake: boolean}
    | {kind: "left"; ownerName: string; canTake: boolean}

/** The owner as the texts name them: an owner who is not in the roster keeps their id. */
const ownerNameOf = (state: AgentSharingState, owner: SharingPerson | null): string =>
    personName(owner) || state.policy.owner_user_id || ""

const ownershipOf = (state: AgentSharingState, owner: SharingPerson | null): Ownership => {
    const ownerId = state.policy.owner_user_id
    const canTake = state.can_take_ownership
    if (!ownerId) return {kind: "none", canTake}
    const ownerName = ownerNameOf(state, owner)
    if (!state.owner_is_active) return {kind: "left", ownerName, canTake}
    return state.my_role === "owner" ? {kind: "mine", ownerId} : {kind: "someone-else", ownerName}
}

/**
 * A write or a retry can remove the control that had the focus: then the owner's section, or the
 * choice of who sees the agent, takes it. Else it would fall on the page or on the pane's frame.
 */
const useFocusStays = (ready: boolean) => {
    const root = useRef<HTMLDivElement>(null)
    const ownerRef = useRef<HTMLDivElement>(null)
    const last = useRef<{node: Element; owner: boolean} | null>(null)
    useEffect(() => {
        const box = root.current
        // A listener of the element: React also passes on what happens in an open dialog.
        const note = ({target}: FocusEvent) => {
            if (target instanceof Element)
                last.current = {node: target, owner: Boolean(ownerRef.current?.contains(target))}
        }
        box?.addEventListener("focusin", note)
        return () => box?.removeEventListener("focusin", note)
    }, [])
    useEffect(() => {
        if (!ready || !last.current || last.current.node.isConnected) return
        const {owner} = last.current
        last.current = null
        // The person has gone on to something else.
        if (!document.activeElement?.contains(root.current)) return
        const section = owner ? ownerRef.current : null
        const next =
            section?.querySelector<HTMLElement>("button:not(:disabled)") ??
            (section?.hasChildNodes() ? section : null) ??
            root.current?.querySelector<HTMLElement>("[role=radio][aria-checked=true]:enabled") ??
            root.current
        next?.focus({preventScroll: true})
    })
    return {root, ownerRef}
}

/** Who can see the agent and who owns it; each change applies at once, after its question. */
export const AgentPrivacyPanel = ({
    agentId,
    load,
    agentName: givenName,
    projectName,
    owner,
    channelsOff = [],
    onOpenChannels,
    members,
    providerLabel,
    onSetVisibility,
    onTransfer,
    onTakeOwnership,
    onReload,
}: AgentPrivacyProps) => {
    const t = useT(sharingCatalog, commonCatalog)
    const agentName = givenName || t("entityUi.sharing.yourAgent")
    const [confirm, setConfirm] = useState<Visibility | null>(null)
    // `turn` counts the openings, so each one starts with an empty form.
    const [transfer, setTransfer] = useState({open: false, turn: 0})
    const {root, ownerRef} = useFocusStays(load.kind === "ready")
    const writes = useAgentSharingWrites({
        agentId,
        agentName,
        named: Boolean(givenName),
        onSetVisibility,
        onTransfer,
        onTakeOwnership,
        onReload,
        onSaved: (write) => {
            if (write.kind === "transfer") setTransfer((prev) => ({...prev, open: false}))
        },
    })

    const sharing = load.kind === "ready" ? load.value : null
    const ownership = sharing ? ownershipOf(sharing.state, owner) : null
    const mine = ownership?.kind === "mine"
    // A failed re-read or a lost ownership drops an open question; it does not come back later.
    if (!mine && (confirm || transfer.open)) {
        setConfirm(null)
        setTransfer((prev) => ({...prev, open: false}))
    }
    const disclosure = useShareDisclosureText(
        {kind: "agent", agentName, projectName: projectName || t("entityUi.sharing.theProject")},
        sharing?.disclosure,
        providerLabel,
    )

    const closeTransfer = () => {
        setTransfer((prev) => ({...prev, open: false}))
        // The action comes back with the closed step, and takes the focus that the step had.
        requestAnimationFrame(() =>
            ownerRef.current?.querySelector<HTMLElement>("[data-slot=group-label] button")?.focus(),
        )
    }

    const ownerRow = (person: SharingPerson | null, you: boolean): ReactNode =>
        person ? (
            <ListRow
                mark={<PersonAvatar person={person} />}
                title={
                    you
                        ? t("entityUi.sharing.ownerYou", {name: personName(person)})
                        : personName(person)
                }
                end={
                    person.name && person.email
                        ? {kind: "value", text: person.email, wideOnly: true}
                        : undefined
                }
            />
        ) : (
            <ListRowSkeleton />
        )

    // One group for every kind, so its button and the focus on it stay when the ownership changes.
    const ownerGroup = (who: Ownership): {action?: GroupLabelAction; row: ReactNode} | null => {
        switch (who.kind) {
            case "mine":
                return {
                    // Without the reader's own account the row is a loading shape: nothing to pass on.
                    action:
                        transfer.open || !owner
                            ? undefined
                            : {
                                  kind: "text",
                                  label: t("entityUi.sharing.transferButton"),
                                  busy: writes.saving === "take",
                                  disabledReason:
                                      writes.saving && writes.saving !== "take"
                                          ? t("common.saving")
                                          : undefined,
                                  onSelect: () => {
                                      writes.clearInvalidTarget()
                                      setTransfer(({turn}) => ({open: true, turn: turn + 1}))
                                  },
                              },
                    row: ownerRow(owner, true),
                }
            case "someone-else":
                return owner ? {row: ownerRow(owner, false)} : null
            case "none":
            case "left":
                return who.canTake
                    ? {
                          action: {
                              kind: "text",
                              label: t("entityUi.sharing.takeOwnership"),
                              busy: writes.saving === "take",
                              onSelect: () => void writes.run({kind: "take"}),
                          },
                          row: (
                              <ListRow
                                  mark={
                                      <IconTile>
                                          <UserIcon />
                                      </IconTile>
                                  }
                                  title={t("entityUi.sharing.noOwnerRow")}
                              />
                          ),
                      }
                    : null
        }
    }
    const ownerSection = (who: Ownership): ReactNode => {
        const group = ownerGroup(who)
        return (
            <div ref={ownerRef} tabIndex={-1} className="outline-none empty:hidden">
                {group ? (
                    <ListGroup
                        label={{
                            children: t("entityUi.sharing.ownerSection"),
                            action: group.action,
                        }}
                    >
                        {group.row}
                    </ListGroup>
                ) : null}
                {who.kind === "mine" ? (
                    <HeightCollapse open={transfer.open} fade>
                        {transfer.turn > 0 ? (
                            <AgentTransferForm
                                key={transfer.turn}
                                agentName={agentName}
                                isPrivate={sharing?.state.policy.visibility === "private"}
                                ownerUserId={who.ownerId}
                                members={members}
                                invalidTargetId={writes.invalidTargetId}
                                saving={writes.saving === "transfer"}
                                onTransfer={(target) => writes.run({kind: "transfer", target})}
                                onCancel={closeTransfer}
                            />
                        ) : null}
                    </HeightCollapse>
                ) : null}
            </div>
        )
    }

    return (
        <>
            <div ref={root} tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
                <PaneLoadView
                    load={load}
                    label={t("entityUi.sharing.loading")}
                    skeleton={<AgentPrivacySkeleton />}
                >
                    {({state}) => {
                        const who = ownershipOf(state, owner)
                        return (
                            <>
                                {writes.notice ? (
                                    <Banner tone="warning">
                                        {writes.notice === "conflict"
                                            ? t("entityUi.sharing.conflict")
                                            : t("entityUi.sharing.ownerActive", {
                                                  owner: ownerNameOf(state, owner),
                                              })}
                                    </Banner>
                                ) : null}
                                {channelsOff.length > 0 ? (
                                    <Banner
                                        tone="warning"
                                        actions={
                                            onOpenChannels
                                                ? [
                                                      {
                                                          label: t("entityUi.sharing.openChannels"),
                                                          onSelect: onOpenChannels,
                                                      },
                                                  ]
                                                : undefined
                                        }
                                    >
                                        {t("entityUi.sharing.channelsOff", {
                                            platforms: joinNames(channelsOff),
                                        })}
                                    </Banner>
                                ) : null}
                                <OwnershipBanner ownership={who} />
                                <ScopeSwitch<AgentScope>
                                    label={t("entityUi.sharing.whoSection")}
                                    levels={["me", "project"]}
                                    value={SCOPE_OF[state.policy.visibility]}
                                    notes={{
                                        project: projectName
                                            ? t("entityUi.sharing.noteProject", {
                                                  project: projectName,
                                              })
                                            : t("entityUi.sharing.noteProjectUnnamed"),
                                    }}
                                    disabled={who.kind !== "mine"}
                                    saving={writes.saving === "visibility"}
                                    onChange={(next) => setConfirm(VISIBILITY_OF[next])}
                                />
                                {ownerSection(who)}
                            </>
                        )
                    }}
                </PaneLoadView>
            </div>
            <PaneConfirmDialog
                open={confirm === "private"}
                onOpenChange={() => setConfirm(null)}
                title={t("entityUi.sharing.makePrivateTitle", {agent: agentName})}
                description={t("entityUi.sharing.makePrivateBody")}
                confirmLabel={t("entityUi.sharing.makePrivate")}
                tone="destructive"
                onConfirm={() => writes.run({kind: "visibility", visibility: "private"})}
            />
            <PaneConfirmDialog
                open={confirm === "project"}
                onOpenChange={() => setConfirm(null)}
                title={disclosure.title}
                description={
                    disclosure.personalAccounts.length > 0 ? (
                        <>
                            <p className="m-0">{disclosure.body}</p>
                            <ListGroup label={{children: t("entityUi.sharing.ownAccounts")}}>
                                {disclosure.personalAccounts.map((app) => (
                                    <PersonalAppRow key={app.name} app={app} />
                                ))}
                            </ListGroup>
                        </>
                    ) : (
                        disclosure.body
                    )
                }
                confirmLabel={disclosure.confirmLabel}
                onConfirm={() => writes.run({kind: "visibility", visibility: "project"})}
            />
        </>
    )
}

const PersonalAppRow = ({app}: {app: PersonalAccountApp}) => {
    const {integration} = useToolIntegrationDetail(app.integration)
    return (
        <ListRow
            mark={
                <IconTile>
                    <ProviderLogo logo={integration?.logo} size={16} />
                </IconTile>
            }
            title={app.name}
        />
    )
}

/** Why the reader cannot change who sees the agent. The owner gets no banner. */
const OwnershipBanner = ({ownership}: {ownership: Ownership}) => {
    const t = useT(sharingCatalog)
    switch (ownership.kind) {
        case "mine":
            return null
        case "someone-else":
            return (
                <Banner tone="neutral">
                    {t("entityUi.sharing.notOwner", {owner: ownership.ownerName})}
                </Banner>
            )
        case "none":
            return <Banner tone="info">{t("entityUi.sharing.noOwner")}</Banner>
        case "left":
            return (
                <Banner tone="info">
                    {ownership.canTake
                        ? t("entityUi.sharing.ownerLeft", {owner: ownership.ownerName})
                        : t("entityUi.sharing.ownerLeftAskAdmin", {owner: ownership.ownerName})}
                </Banner>
            )
    }
}
