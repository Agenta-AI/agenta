import {useId, useMemo, useRef, useState} from "react"

import {isApprovalNotResumedError, isRequestEndedError} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import {
    DockBanner,
    DockRow,
    useDockPhone,
    useDockPhoneWindow,
    type DockRowState,
} from "@agenta/ui/dock"
import {CheckIcon} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, Checkbox} from "@agenta/ui/ui"
import {ShieldCheck, X} from "@phosphor-icons/react"

import {useAlwaysAllowTool} from "../../hooks/useAlwaysAllowTool"
import type {ApprovalPreview, ApprovalPreviewItem} from "../../model/approvalPreview"
import type {PendingApproval} from "../../model/approvals"
import {resolveToolDisplay} from "../../skin/registry"
import {useAccessFooter} from "../access"
import {ChangeDock} from "../change/ChangeDock"
import {DockShell, type DockAction, type DockSheetItem} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot, useSelfClose} from "../slot"

import {ApprovalMessage, deadEndText, DockTitle, useLostRequest} from "./shared"
import {approvalSource, sharedSource, useSourceIdentity} from "./source"
import type {ApprovalDockProps} from "./types"
import {isChangeTool, useDescribedApprovals} from "./useDescribedApprovals"

type RowAnswer = "approved" | "denied" | "elsewhere"

interface RowState {
    answer?: RowAnswer
    /** The row's own answer did not go through. */
    failed?: boolean
}

/**
 * The approval dock: one dock per approval group (this chat's current turn, or another session's
 * gates). Builder agent changes draw the change dock; every other tool draws the steps dock.
 */
export const ApprovalDock = (props: ApprovalDockProps) => {
    const {batchApprovals} = useDockFeatures()
    // Off, the steps come one dock at a time: the next shows once the first is answered.
    const shown = batchApprovals ? props.approvals : props.approvals.slice(0, 1)
    const changes = shown.length > 0 && shown.every(isChangeTool)
    const previews = useDescribedApprovals(changes ? shown : [])
    if (changes) return <ChangeDock {...props} approvals={shown} previews={previews} />
    return <StepsDock {...props} approvals={shown} />
}

/**
 * The rows a batch shows: a step answered here keeps its row after the transcript drops it, so
 * nothing jumps; a step answered in another place leaves.
 */
const useRows = (approvals: PendingApproval[], states: Record<string, RowState>) => {
    const last = useRef<PendingApproval[]>(approvals)
    return useMemo(() => {
        const live = new Map(approvals.map((approval) => [approval.approvalId, approval]))
        const kept = last.current
            .filter((row) => live.has(row.approvalId) || states[row.approvalId]?.answer)
            .map((row) => live.get(row.approvalId) ?? row)
        const known = new Set(kept.map((row) => row.approvalId))
        const rows = [...kept, ...approvals.filter((approval) => !known.has(approval.approvalId))]
        last.current = rows
        return rows
    }, [approvals, states])
}

const StepsDock = ({
    approvals,
    respond,
    respondAll,
    entityId,
    access,
    composerHasDraft,
    asker,
}: ApprovalDockProps) => {
    const t = useT(approvalDockCatalog)
    const slot = useDockSlot()
    const phone = useDockPhone()
    const phoneWindow = useDockPhoneWindow()
    const features = useDockFeatures()
    const checkboxId = useId()
    const [states, setStates] = useState<Record<string, RowState>>({})
    const [rowNotice, setRowNotice] = useState<string | null>(null)
    const rows = useRows(approvals, states)
    const previews = useDescribedApprovals(rows)
    const pending = rows.filter((row) => !states[row.approvalId]?.answer)
    const batched = rows.length > 1
    const someAnswered = pending.length < rows.length
    const identity = useSourceIdentity(sharedSource(rows), entityId)
    const {lost, guard} = useLostRequest()
    const untitled = Boolean(asker) && !rows[0]?.toolName

    // Always allow: written only on Approve, never for another session's steps.
    const {infoFor, grantMany} = useAlwaysAllowTool(entityId)
    const [allow, setAllow] = useState(false)
    const [grantSaved, setGrantSaved] = useState(false)
    const grantable = asker
        ? []
        : pending.filter((approval) => {
              const info = infoFor(approval)
              return info.eligible && !info.alreadyAllowed
          })
    const offerAllow =
        features.alwaysAllow && access.kind === "can-answer" && grantable.length > 0 && !grantSaved
    const grant = (gates: PendingApproval[]) => {
        const targets = gates.filter((gate) => grantable.includes(gate))
        if (!allow || !offerAllow || targets.length === 0) return
        if (grantMany(targets).length > 0) setGrantSaved(true)
    }

    const answerAll = (approved: boolean) => {
        const gates = pending
        return slot.answer(
            () =>
                guard(async () => {
                    if (approved) grant(gates)
                    const ids = gates.map((gate) => gate.approvalId)
                    if (ids.length === 1) await respond(ids[0], approved)
                    else await respondAll(ids, approved)
                }),
            {
                outcome: approved ? t("chat.approvalDock.approved") : t("chat.approvalDock.denied"),
                failureText: (error) => deadEndText(error) ?? t("chat.approvalDock.failed"),
            },
        )
    }
    const setRow = (id: string, state: RowState) => setStates((prev) => ({...prev, [id]: state}))
    const answerRow = async (gate: PendingApproval, approved: boolean) => {
        // The last step left: answering it answers the dock.
        if (pending.length === 1) return void answerAll(approved)
        const answered: RowState = {answer: approved ? "approved" : "denied"}
        setRow(gate.approvalId, answered)
        if (approved) grant([gate])
        try {
            await respond(gate.approvalId, approved)
        } catch (error) {
            const deadEnd = deadEndText(error)
            if (deadEnd) setRowNotice(deadEnd)
            if (isApprovalNotResumedError(error)) return
            setRow(
                gate.approvalId,
                isRequestEndedError(error) ? {answer: "elsewhere"} : {failed: true},
            )
        }
    }

    const ended = lost
        ? {tag: t("chat.approvalDock.answeredElsewhere"), line: t("chat.approvalDock.lostLine")}
        : undefined
    useSelfClose(lost, () => true, t("chat.approvalDock.answeredElsewhere"))

    const deny: DockAction = {
        label: batched
            ? t(someAnswered ? "chat.approvalDock.denyRest" : "chat.approvalDock.denyAll")
            : t("chat.approvalDock.deny"),
        role: "dismiss",
        onPress: () => void answerAll(false),
    }
    const primary: DockAction = untitled
        ? {
              label: t("chat.approvalDock.openSession"),
              role: "primary",
              onPress: () => asker?.openSession(),
          }
        : {
              label: batched
                  ? t(
                        someAnswered
                            ? "chat.approvalDock.approveRest"
                            : "chat.approvalDock.approveAll",
                    )
                  : t("chat.approvalDock.approve"),
              role: "primary",
              variant: composerHasDraft ? "outline" : "primary",
              onPress: () => void answerAll(true),
          }
    const footer = useAccessFooter(access, [deny, primary])

    const allowLabel = t("chat.approvalDock.alwaysAllowMany", {count: grantable.length})
    const footerStart =
        footer.footerStart ??
        (grantSaved && !phoneWindow ? (
            <span className={LIFT.meta}>{t("chat.approvalDock.alwaysAllowSaved")}</span>
        ) : offerAllow && !phone ? (
            <label
                htmlFor={checkboxId}
                className="flex cursor-pointer items-center gap-1.5 text-meta text-muted-foreground"
            >
                <Checkbox
                    id={checkboxId}
                    checked={allow}
                    onCheckedChange={(checked) => setAllow(checked === true)}
                />
                {allowLabel}
            </label>
        ) : undefined)
    const sheet: DockSheetItem[] | undefined = offerAllow
        ? [
              {
                  label: allowLabel,
                  checked: allow,
                  toggle: true,
                  sheetIcon: <ShieldCheck />,
                  description: t(
                      allow
                          ? "chat.approvalDock.alwaysAllowOn"
                          : "chat.approvalDock.alwaysAllowOff",
                  ),
                  onSelect: () => setAllow((value) => !value),
              },
          ]
        : undefined

    const name = asker ? asker.sessionName : identity.name
    const meta = asker
        ? t("chat.approvalDock.ownerSession", {owner: asker.ownerName})
        : identity.meta

    if (rows.length === 0) return null
    return (
        <DockShell
            mark={identity.mark}
            title={name}
            meta={meta}
            sheet={sheet}
            sheetTitle={
                asker
                    ? `${asker.sessionName} · ${t("chat.approvalDock.anotherSession")}`
                    : [name, meta].filter(Boolean).join(" · ")
            }
            ended={ended}
            banner={
                rowNotice && !slot.failure ? (
                    <DockBanner tone="warning">{rowNotice}</DockBanner>
                ) : undefined
            }
            footerStart={footerStart}
            actions={footer.actions}
            lock={footer.lock}
        >
            {untitled ? (
                <p className="m-0 [text-wrap:pretty]">{t("chat.approvalDock.untitled")}</p>
            ) : batched ? (
                <>
                    <DockTitle>
                        {t(
                            someAnswered
                                ? "chat.approvalDock.approveMoreSteps"
                                : "chat.approvalDock.approveSteps",
                            {count: pending.length},
                        )}
                    </DockTitle>
                    <div
                        className="ag-list-fade box-border flex max-h-44 flex-col gap-1 overflow-y-auto rounded-md bg-secondary p-1"
                        data-testid="approval-steps"
                    >
                        {rows.map((row, index) => (
                            <StepRow
                                key={row.approvalId}
                                approval={row}
                                preview={previews[index]}
                                entityId={entityId}
                                state={states[row.approvalId] ?? {}}
                                canAnswer={footer.canAnswer}
                                onAnswer={(approved) => void answerRow(row, approved)}
                            />
                        ))}
                    </div>
                </>
            ) : previews[0] ? (
                <ApprovalMessage sentence={previews[0].sentence} items={previews[0].items} />
            ) : null}
        </DockShell>
    )
}

/** What a step sends, under its name: cut at 2 lines until a press opens all of it, like the card. */
const StepText = ({id, items}: {id: string; items: ApprovalPreviewItem[]}) => {
    const {details} = useDockFeatures()
    const [open, setOpen] = useState(false)
    const [first, ...rest] = items
    const shown = details && open
    const text = (
        <span
            className={cn(
                "block min-w-0 whitespace-pre-wrap break-words text-left text-meta font-normal text-muted-foreground",
                !shown && "line-clamp-2",
            )}
        >
            <span id={id}>{first.detail}</span>
            {shown
                ? rest.map((item, index) => (
                      <span key={index} className="block">
                          {item.detail ? `${item.title}: ${item.detail}` : item.title}
                      </span>
                  ))
                : null}
        </span>
    )
    if (!details) return text
    return (
        <Button
            variant="ghost"
            data-dock-plain
            aria-expanded={shown}
            onClick={() => setOpen((value) => !value)}
            className="h-auto w-full min-w-0 justify-start whitespace-normal rounded-sm border-0 p-0"
        >
            {text}
        </Button>
    )
}

/** One step of a batch: its mark-md app Mark, the step and the app, and ✕ ✓ that answer it alone. */
const StepRow = ({
    approval,
    preview,
    entityId,
    state,
    canAnswer,
    onAnswer,
}: {
    approval: PendingApproval
    preview: ApprovalPreview | undefined
    entityId?: string
    state: RowState
    canAnswer: boolean
    onAnswer: (approved: boolean) => void
}) => {
    const t = useT(approvalDockCatalog)
    const phone = useDockPhone()
    const textId = useId()
    const source = useSourceIdentity(approvalSource(approval), entityId, 24)
    const display = resolveToolDisplay(approval.toolName, approval.input)
    // A call that names an agent (`start_session`) says so in its own sentence.
    const step = preview?.agentRef ? preview.sentence : display.activity.running || display.label
    const items = preview?.items[0]?.detail ? preview.items : null
    const rowState: DockRowState = state.answer ? "answered" : state.failed ? "error" : "idle"
    // A step answered elsewhere only dims: the board's row outcomes are Approved and Denied.
    const answered =
        state.answer && state.answer !== "elsewhere"
            ? t(
                  state.answer === "approved"
                      ? "chat.approvalDock.approved"
                      : "chat.approvalDock.denied",
              )
            : null
    const buttons =
        canAnswer && !state.answer ? (
            <>
                {state.failed ? (
                    <span className="text-meta text-destructive">
                        {t("chat.approvalDock.notSent")}
                    </span>
                ) : null}
                <span className="flex items-center gap-0.5">
                    <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("chat.approvalDock.denyStep", {step})}
                        aria-describedby={items ? textId : undefined}
                        onClick={() => onAnswer(false)}
                    >
                        <X />
                    </Button>
                    <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("chat.approvalDock.approveStep", {step})}
                        aria-describedby={items ? textId : undefined}
                        onClick={() => onAnswer(true)}
                    >
                        <CheckIcon />
                    </Button>
                </span>
            </>
        ) : null
    return (
        <DockRow
            mark={source.mark}
            label={step}
            note={items ? <StepText id={textId} items={items} /> : undefined}
            state={rowState}
            className="shrink-0 rounded-sm"
            end={answered ? <span className="text-meta">{answered}</span> : buttons}
            endOnHover={!phone && !answered && !state.failed}
        />
    )
}
