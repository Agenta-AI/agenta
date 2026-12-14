import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import chatChangeCardCatalog from "@agenta/i18n/catalogs/chat.changeCard"
import {DockBanner} from "@agenta/ui/dock"

import {AgentMark} from "../../components/changeParts"
import {groupChanges, removesOnly, type ChangeBlock} from "../../components/ChangeSections"
import {useChangeVersionsMany, type ChangeVersions} from "../../hooks/useChangeVersions"
import {changeAgentName, type ApprovalPreview} from "../../model/approvalPreview"
import type {PendingApproval} from "../../model/approvals"
import {useAccessFooter} from "../access"
import {ApprovalMessage, DockTitle, useLostRequest} from "../approval/shared"
import {useSourceIdentity} from "../approval/source"
import type {ApprovalDockProps} from "../approval/types"
import {DockShell, type DockAction} from "../DockShell"
import {useDockSlot, useSelfClose} from "../slot"

import {ChangeRows} from "./ChangeRows"

interface ChangeGroup {
    approval: PendingApproval
    preview: ApprovalPreview
    blocks: ChangeBlock[]
    agentName: string
    versions: ChangeVersions
    /** Someone saved a newer version after the builder read its base. */
    conflict: boolean
    /** The server preview says the change cannot apply. */
    refused: boolean
}

/** The two versions a conflict line names. */
/** The top part a change touches, as a title word: "Instructions" reads "instructions", "MCP servers" stays. */
const partName = (block: ChangeBlock) => {
    const name = block.path[0] ?? block.title
    return /^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name
}

const versionValues = (group: ChangeGroup) => ({
    latest: group.versions.latestVersion ?? "",
    base: group.versions.baseVersion ?? "",
})

const isConflict = ({baseVersion, latestVersion}: ChangeVersions) =>
    baseVersion !== undefined && latestVersion !== undefined && latestVersion > baseVersion

/**
 * Builder agent changes (`edit_agent_config`, `create_agent`, `commit_revision`): the agent's
 * name, a plain title ("Change the instructions") and the changes as rows that open in
 * place. Several calls group by agent. A change that can no longer save closes on its own and
 * tells the builder why.
 */
export const ChangeDock = ({
    approvals,
    previews,
    respond,
    respondAll,
    entityId,
    access,
    composerHasDraft,
    asker,
}: Omit<ApprovalDockProps, "approvals"> & {
    approvals: PendingApproval[]
    previews: ApprovalPreview[]
}) => {
    const t = useT(approvalDockCatalog)
    const slot = useDockSlot()
    const {lost, guard} = useLostRequest()
    const versions = useChangeVersionsMany(
        previews.map((preview) => (preview.header ? undefined : preview.base)),
    )
    const builder = useSourceIdentity({kind: "agent"}, entityId)

    const groups: ChangeGroup[] = approvals.map((approval, index) => {
        const preview = previews[index]
        return {
            approval,
            preview,
            blocks: groupChanges(preview.changes ?? []),
            agentName: changeAgentName(preview, versions[index]) ?? builder.name,
            versions: versions[index],
            conflict: isConflict(versions[index]),
            refused: Boolean(preview.cannotApply),
        }
    })
    const failing = groups.filter((group) => group.conflict || group.refused)
    const saving = groups.filter((group) => !group.conflict && !group.refused)
    const first = groups[0]
    const created = groups.length === 1 ? first.preview.header?.path[0] : undefined
    const empty =
        groups.length === 1 && !first.blocks.length && !first.preview.items.length && !created
    const agents = [...new Set(groups.map((group) => group.agentName))]
    const changeCount = (list: ChangeGroup[]) =>
        list.reduce((sum, group) => sum + group.blocks.length, 0)

    const reasonOf = (group: ChangeGroup) =>
        group.conflict
            ? t("chat.approvalDock.conflictReason", {
                  ...versionValues(group),
              })
            : t("chat.approvalDock.refusedReason")
    const denyFailing = () =>
        failing.map((group) => respond(group.approval.approvalId, false, reasonOf(group)))

    const ended = lost
        ? {tag: t("chat.approvalDock.answeredElsewhere"), line: t("chat.approvalDock.lostLine")}
        : saving.length === 0
          ? {
                tag: t("chat.approvalDock.cancelled"),
                line: first.conflict
                    ? t("chat.approvalDock.conflictLine", {
                          ...versionValues(first),
                      })
                    : t("chat.approvalDock.refusedLine"),
            }
          : undefined

    const answer = (approved: boolean) =>
        slot.answer(
            () =>
                guard(async () => {
                    const ids = (approved ? saving : groups).map(
                        (group) => group.approval.approvalId,
                    )
                    const send =
                        ids.length === 1 ? respond(ids[0], approved) : respondAll(ids, approved)
                    await Promise.all([send, ...(approved ? denyFailing() : [])])
                }),
            {
                outcome: approved ? t("chat.approvalDock.saved") : t("chat.approvalDock.notSaved"),
                failureText: t("chat.approvalDock.saveFailed"),
            },
        )

    const savingChanges = saving.flatMap((group) => group.preview.changes ?? [])
    const removes = removesOnly(savingChanges)
    const removesTools = savingChanges.every((change) =>
        ["tools", "integrations", "mcps"].includes(change.section),
    )
    const dontSave: DockAction = {
        label: t("chat.approvalDock.dontSave"),
        role: empty ? "primary" : "dismiss",
        onPress: () => void answer(false),
    }
    const primary: DockAction = empty
        ? {
              label: t("chat.approvalDock.saveAnyway"),
              variant: "ghost",
              onPress: () => void answer(true),
          }
        : {
              label: created
                  ? t("chat.approvalDock.createAgent")
                  : removes
                    ? t(removesTools ? "chat.approvalDock.removeTool" : "chat.approvalDock.remove")
                    : t("chat.approvalDock.save"),
              role: "primary",
              variant: removes ? "danger" : composerHasDraft ? "outline" : "primary",
              onPress: () => void answer(true),
          }
    const footer = useAccessFooter(access, empty ? [primary, dontSave] : [dontSave, primary])
    // A viewer who cannot answer only sees it close; the owner's dock tells the builder.
    useSelfClose(
        Boolean(ended),
        lost || !footer.canAnswer ? () => true : () => Promise.all(denyFailing()),
        ended?.tag ?? "",
    )

    // The header names the agent, so the title names only the parts, unless a child session asks.
    const parts = [...new Set(groups.flatMap((group) => group.blocks.map(partName)))]
    const agent = agents[0]
    const title = created
        ? t("chat.approvalDock.createTitle", {agent: created})
        : agents.length > 1
          ? t("chat.approvalDock.changeAgents", {count: agents.length})
          : parts.length === 0
            ? t("chat.approvalDock.changeAgent", {agent})
            : parts.length === 1
              ? t(asker ? "chat.approvalDock.changePartOf" : "chat.approvalDock.changePart", {
                    part: parts[0],
                    agent,
                })
              : parts.length === 2
                ? t(
                      asker
                          ? "chat.approvalDock.changeTwoPartsOf"
                          : "chat.approvalDock.changeTwoParts",
                      {first: parts[0], second: parts[1], agent},
                  )
                : t(asker ? "chat.approvalDock.changePartsOf" : "chat.approvalDock.changeParts", {
                      count: parts.length,
                      agent,
                  })

    const visibility = (first.approval.input as {visibility?: unknown} | undefined)?.visibility
    const hint = t(
        created && visibility !== "project"
            ? "chat.approvalDock.appliesPrivate"
            : agents.length > 1
              ? "chat.approvalDock.appliesAgents"
              : "chat.approvalDock.appliesAgent",
        {count: changeCount(groups)},
    )
    const hintLine = (
        <p className="m-0 text-meta text-muted-foreground" data-testid="change-hint">
            {hint}
        </p>
    )

    const header = asker
        ? {
              name: asker.sessionName,
              mark: builder.mark,
              meta: t("chat.approvalDock.ownerSession", {owner: asker.ownerName}),
          }
        : created
          ? {name: created, mark: <AgentMark />, meta: first.preview.header?.note}
          : agents.length === 1
            ? {name: agents[0], mark: <AgentMark workflowId={first.versions.workflowId} />}
            : {name: builder.name, mark: builder.mark, meta: builder.meta}

    return (
        <DockShell
            mark={header.mark}
            title={header.name}
            meta={header.meta}
            badge={ended ? ended.tag : undefined}
            ended={ended}
            banner={
                empty && !slot.failure ? (
                    <DockBanner tone="warning">{t("chat.approvalDock.emptyWarning")}</DockBanner>
                ) : undefined
            }
            actions={footer.actions}
            footerStart={footer.footerStart}
            lock={footer.lock}
        >
            {empty ? (
                <div className="flex flex-col gap-0.5">
                    <ApprovalMessage sentence={first.preview.sentence} items={[]} />
                    {hintLine}
                </div>
            ) : (
                <>
                    <div className="flex flex-col gap-0.5">
                        <DockTitle>{title}</DockTitle>
                        {hintLine}
                    </div>
                    {groups.length === 1 ? (
                        <ChangeGroupBody group={first} startOpen />
                    ) : (
                        groups.map((group) => (
                            <div key={group.approval.approvalId} className="flex flex-col gap-1">
                                {agents.length > 1 ? (
                                    <span className="text-meta text-muted-foreground">
                                        {group.agentName}
                                    </span>
                                ) : null}
                                <ChangeGroupBody group={group} startOpen={false} />
                                {group.conflict || group.refused ? (
                                    <p
                                        className="m-0 text-meta text-destructive [text-wrap:pretty]"
                                        data-testid="change-group-conflict"
                                    >
                                        {group.conflict
                                            ? t("chat.approvalDock.groupConflict", {
                                                  ...versionValues(group),
                                              })
                                            : t("chat.approvalDock.groupRefused")}
                                    </p>
                                ) : null}
                            </div>
                        ))
                    )}
                </>
            )}
        </DockShell>
    )
}

/** One call's changes: the proposed-values note, then its rows (or its sentence when it lists none). */
const ChangeGroupBody = ({group, startOpen}: {group: ChangeGroup; startOpen: boolean}) => {
    const tCard = useT(chatChangeCardCatalog)
    return (
        <>
            {group.preview.proposedValues ? (
                <p className="m-0 text-meta text-muted-foreground" data-testid="change-proposed">
                    {tCard("chat.changeCard.proposedValues")}
                </p>
            ) : null}
            {group.blocks.length ? (
                <ChangeRows blocks={group.blocks} startOpen={startOpen} />
            ) : (
                <ApprovalMessage
                    sentence={group.preview.sentence}
                    items={group.preview.items}
                    titled={false}
                />
            )}
        </>
    )
}
