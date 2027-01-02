import {useEffect, useMemo, useRef, useState, type ReactNode} from "react"

import {userItemKey} from "@agenta/entities/accountChoice"
import {
    isUserSecretBinding,
    personalAccountsAccessAtom,
    personalNamedSecretsAtom,
    useVaultSecret,
    type AgentSecretBinding,
} from "@agenta/entities/secret"
import {
    commitAgentCredentialsAtom,
    commitWorkflowRevisionAtom,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {
    AgentSecretAttachmentModal,
    envBindingError,
    newSecretOwners,
    useAccountChoice,
    useItemAccount,
    useSecretForm,
    type AgentSecretRequestSeed,
    type SavedSecret,
    type SecretOwner,
} from "@agenta/entity-ui/secret"
import {richText, useT} from "@agenta/i18n"
import secretDockCatalog from "@agenta/i18n/catalogs/chat.secretDock"
import dockCatalog from "@agenta/i18n/catalogs/ui.dock"
import {SecretField} from "@agenta/ui/composed"
import {
    DockBanner,
    ScopeSegment,
    defaultDockScope,
    scopeSheetItems,
    useDockPhone,
    useDockPhoneWindow,
    type DockScope,
} from "@agenta/ui/dock"
import {hasCoarsePointer} from "@agenta/ui/hooks"
import {PencilSimpleIcon, VaultIcon} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/styles"
import {Badge, Button, Input} from "@agenta/ui/ui"
import {useAtomValue, useSetAtom} from "jotai"

import type {ClientToolOutputHandler} from "../../clientTools/ClientToolPart"
import type {ClientToolMeta} from "../../skin"
import {useAccessFooter} from "../access"
import {DockShell, type DockAction, type DockSheetItem} from "../DockShell"
import {useDockFeatures} from "../features"
import {useDockSlot} from "../slot"
import {REQUEST_TEXT} from "../text"
import type {DockAccess} from "../types"

import {EndedSecretDock, SecretDockSkeleton, SecretMark, useSkipAction} from "./parts"
import {
    replaceableRow,
    resolveSecretDockSubject,
    type SecretDockRequest,
    type VaultRead,
} from "./secretDockState"

type Secret = AgentSecretBinding["secret"]

/** The step a failure left unfinished; Try again resumes it instead of starting over. */
type Retry =
    | {kind: "choice"; secretId?: string; justSaved: boolean}
    | {kind: "attach"; secret: Secret; justSaved: boolean}
    | {kind: "settle"; secret: Secret; envName: string; revisionId: string}

/** A failure the user must act on, shown as the dock's banner. */
type Problem =
    | "save-failed"
    | "not-attached"
    | "not-attached-existing"
    | "choice-failed"
    | "draft-failed"

const READ_TIMEOUT_MS = 3000
const PERSONAL_SECRET: Secret = {account_source: "user"} as Secret

/** Text already typed in the focused field, which a new dock must not take the keys from. */
const typingElsewhere = () => {
    const active = document.activeElement
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        return active.value.trim().length > 0
    }
    return active instanceof HTMLElement && active.isContentEditable
        ? (active.textContent ?? "").trim().length > 0
        : false
}

/** The next free slug after a clash: `name` → `name-2` → `name-3`. */
const nextSlug = (slug: string) => {
    const match = slug.match(/^(.*)-(\d+)$/)
    return match ? `${match[1]}-${Number(match[2]) + 1}` : `${slug}-2`
}

export interface SecretDockBodyProps {
    meta: ClientToolMeta
    request: SecretDockRequest
    title: string
    headerMeta?: string
    settle: ClientToolOutputHandler
    revisionId: string
    onAdoptRevision: (revisionId: string) => void
    canEditSecrets: boolean
    agentShared: boolean
    openNewSecret: (seed: AgentSecretRequestSeed, owner: SecretOwner) => void
    access: DockAccess
    /** The secret is for another agent (the Builder names it): the answer names it too. */
    forOtherAgent?: boolean
}

export const SecretDockBody = ({
    meta,
    request,
    title,
    headerMeta: givenMeta,
    settle,
    revisionId,
    onAdoptRevision,
    canEditSecrets,
    agentShared,
    openNewSecret,
    access,
    forOtherAgent = false,
}: SecretDockBodyProps) => {
    const t = useT(secretDockCatalog, dockCatalog)
    const slot = useDockSlot()
    const phone = useDockPhone()
    const phoneWindow = useDockPhoneWindow()
    const features = useDockFeatures()

    const [targetId, setTargetId] = useState(revisionId)
    const [typing, setTyping] = useState(false)
    // The dock outlives a revision switch, so it follows the prop when it moves.
    const [seenRevisionId, setSeenRevisionId] = useState(revisionId)
    if (seenRevisionId !== revisionId) {
        setSeenRevisionId(revisionId)
        setTargetId(revisionId)
        setTyping(false)
    }
    const [modalOpen, setModalOpen] = useState(false)
    const [retry, setRetry] = useState<Retry | null>(null)
    const [problem, setProblem] = useState<Problem | null>(null)
    // Null follows the request; Change value and Keep saved value override it.
    const [entryChoice, setEntryChoice] = useState<boolean | null>(null)
    const entryAsked = useRef(false)
    const [editingEnv, setEditingEnv] = useState(false)
    const [envVar, setEnvVar] = useState(request.envVar)
    const [scope, setScope] = useState<DockScope>(() => defaultDockScope(agentShared))
    const [resave, setResave] = useState(false)
    const [vault, setVault] = useState<VaultRead>("checking")
    const [timedOut, setTimedOut] = useState(false)
    const valueRef = useRef<HTMLTextAreaElement>(null)
    // This dock attached the secret itself, so a binding that appears is not "added elsewhere".
    const selfCommit = useRef(false)
    const sawUnattached = useRef(false)

    const commitCredentials = useSetAtom(commitAgentCredentialsAtom)
    const commitDraft = useSetAtom(commitWorkflowRevisionAtom)
    const configuration = useAtomValue(workflowMolecule.selectors.configuration(targetId))
    const dirty = useAtomValue(workflowMolecule.selectors.isDirty(targetId))
    const artifactName = useAtomValue(workflowMolecule.selectors.artifactName(targetId))
    const entity = useAtomValue(workflowMolecule.selectors.data(targetId))
    const workflowId = useAtomValue(workflowMolecule.selectors.workflowId(targetId)) ?? ""
    const personalAccess = useAtomValue(personalAccountsAccessAtom)
    const personalSecrets = useAtomValue(personalNamedSecretsAtom)
    const {namedSecrets, mutate: refetchVault} = useVaultSecret()

    // Another agent's dock names it once its name is known.
    const headerMeta =
        givenMeta ??
        (forOtherAgent
            ? t("chat.secretDock.forAgent", {agent: artifactName || request.agent || ""})
            : undefined)

    const agent = configuration?.agent as
        | {sandbox?: {credentials?: AgentSecretBinding[]}}
        | undefined
    const bindings = agent?.sandbox?.credentials ?? []

    // The vault query never refetches itself; `refetchVault` changes identity, so it is not a dep.
    useEffect(() => {
        let mounted = true
        // A slow read must not leave the dock without an action; a late answer still lands.
        const timer = setTimeout(() => setTimedOut(true), READ_TIMEOUT_MS)
        Promise.resolve(refetchVault()).then(
            (result) => {
                if (mounted)
                    setVault((result as {isError?: boolean})?.isError ? "failed" : "loaded")
            },
            () => {
                if (mounted) setVault("failed")
            },
        )
        return () => {
            mounted = false
            clearTimeout(timer)
        }
    }, [])

    // The owner of a new secret depends on the personal read, so the dock waits for both.
    const waiting = !timedOut && (vault === "checking" || personalAccess === "loading")
    const read: VaultRead =
        !entity || waiting ? "checking" : vault === "checking" ? "failed" : vault
    const resolved = resolveSecretDockSubject({
        request,
        bindings,
        secrets: [...namedSecrets, ...personalSecrets],
        vault: read,
    })
    // A late answer must not swap the dock, and clear the value, under a person typing.
    const heldSubject = useRef(resolved)
    if (!typing) heldSubject.current = resolved
    const subject = heldSubject.current
    if (subject.kind === "empty" || subject.kind === "saved") sawUnattached.current = true

    const attachment =
        subject.kind === "attached" || subject.kind === "missing" ? subject : undefined
    const replaceable = replaceableRow(subject)
    const hasSaved = subject.kind === "saved" || subject.kind === "attached"
    const ready = subject.kind !== "checking"
    const rejected = request.rejected

    const envName = envVar.trim()
    const envChanged = envName !== attachment?.binding.binding.name
    const owners = newSecretOwners(personalAccess === "on", canEditSecrets)
    const owner: SecretOwner = owners ? (owners.includes(scope) ? scope : owners[0]) : "project"

    const {choose: storeChoice} = useAccountChoice(workflowId, userItemKey("secret", envName))
    const itemContext = useMemo(
        () => ({revisionId: targetId, agent: agent ?? {}}),
        [targetId, agent],
    )
    const {account: ownAccount} = useItemAccount(
        itemContext,
        userItemKey("secret", attachment?.binding.binding.name ?? envName),
    )

    // The agent takes each person's own key and this person has none: they add theirs.
    const memberSlot =
        !canEditSecrets &&
        personalAccess === "on" &&
        subject.kind === "attached" &&
        isUserSecretBinding(subject.binding) &&
        !ownAccount?.match
    const readOnlyAccess = access.kind === "read-only"
    const inlineValue =
        !readOnlyAccess && ((canEditSecrets && ready && (!hasSaved || !!replaceable)) || memberSlot)
    const entry = inlineValue && !retry && (entryChoice ?? (!hasSaved || rejected || memberSlot))
    const replacing = entry && !!replaceable && !memberSlot
    const savesPersonal =
        memberSlot || (replacing ? replaceable?.ownerKind === "user" : owner === "user")
    // The value replaces the record the agent already reads: no new agent version.
    const inPlace = subject.kind === "attached" && !envChanged
    const choosesScope = entry && !replacing && !memberSlot && (owners?.length ?? 0) > 1

    const envError =
        retry?.kind === "settle" ? null : envBindingError(envName, bindings, attachment?.index)
    const envErrorText =
        envError === "invalid"
            ? t("chat.secretDock.envInvalid")
            : envError === "duplicate"
              ? t("chat.secretDock.envDuplicate")
              : null

    const form = useSecretForm({
        open: entry,
        // The vault returns the stored value on some records; a replacement never shows it.
        initialSecret:
            replacing && replaceable ? {...replaceable, content: undefined, writeOnly: true} : null,
        initialName: request.name,
        initialDefaultEnvVar: request.envVar,
        ownerKind: savesPersonal ? "user" : undefined,
    })
    const conflict = problem === "save-failed" && !!form.slugError

    // A phone keyboard would cover the dock as it arrives, so there the field waits for a tap;
    // Change value is one, and its button leaves with the answer.
    useEffect(() => {
        if (!entry) return
        if (!entryAsked.current && (typingElsewhere() || hasCoarsePointer())) return
        valueRef.current?.focus()
    }, [entry])

    useEffect(() => {
        slot.setWorking(typing)
    }, [slot, typing])

    // ---- answers -------------------------------------------------------------------------

    const answer = (run: () => Promise<boolean>, outcome: string) => {
        setProblem(null)
        return slot.answer(run, {outcome})
    }

    /** A "user" secret reports `{account_source: "user"}` in place of a slug. */
    const configured = async (secret: Secret, name: string, nextRevisionId: string) => {
        // If the answer does not land, the primary resends it rather than resolving the dock again.
        setRetry({kind: "settle", secret, envName: name, revisionId: nextRevisionId})
        if (nextRevisionId !== revisionId) onAdoptRevision(nextRevisionId)
        const landed = await settle({
            toolName: meta.toolName,
            toolCallId: meta.toolCallId,
            output: {
                status: "configured",
                secret,
                env_var: name,
                revision_id: nextRevisionId,
                ...(forOtherAgent ? {agent: {id: workflowId, name: artifactName ?? ""}} : {}),
            },
        })
        return landed !== false
    }

    /** Saves the agent's open edits first when the attach needs a new version. */
    const baseRevision = async (): Promise<string | null> => {
        if (!dirty) return targetId
        const result = await commitDraft({revisionId: targetId})
        if (!result.success) {
            setProblem("draft-failed")
            return null
        }
        setTargetId(result.newRevisionId)
        onAdoptRevision(result.newRevisionId)
        return result.newRevisionId
    }

    const attach = async (secret: Secret, justSaved: boolean, base = targetId) => {
        try {
            const nextBindings =
                attachment === undefined
                    ? [...bindings, {secret, binding: {type: "env" as const, name: envName}}]
                    : bindings.map((item, index) =>
                          index === attachment.index
                              ? {secret, binding: {type: "env" as const, name: envName}}
                              : item,
                      )
            selfCommit.current = true
            const result = await commitCredentials({revisionId: base, bindings: nextBindings})
            setTargetId(result.revisionId)
            return configured(secret, envName, result.revisionId)
        } catch {
            selfCommit.current = false
            setRetry({kind: "attach", secret, justSaved})
            setProblem(justSaved ? "not-attached" : "not-attached-existing")
            return false
        }
    }

    // "Only you": a run reads the value through the stored choice, so it comes before the commit.
    const attachPersonal = async (
        secretId: string | undefined,
        justSaved: boolean,
        base = targetId,
    ) => {
        const stored = secretId ? await storeChoice({secretId}) : false
        if (stored !== true) {
            setRetry({kind: "choice", secretId, justSaved})
            setProblem("choice-failed")
            return false
        }
        if (inPlace && attachment) return configured(attachment.binding.secret, envName, base)
        return attach(PERSONAL_SECRET, justSaved, base)
    }

    const afterSave = (saved: SavedSecret, base: string) => {
        if (savesPersonal) return attachPersonal(saved.id, true, base)
        if (inPlace && attachment) return configured(attachment.binding.secret, envName, base)
        return attach({slug: saved.slug}, true, base)
    }

    const saveSecret = () =>
        answer(async () => {
            const base = inPlace ? targetId : await baseRevision()
            if (!base) return false
            const saved = await form.submit()
            if (saved.kind !== "saved") {
                setProblem("save-failed")
                return false
            }
            setEntryChoice(false)
            setTyping(false)
            return afterSave(saved.secret, base)
        }, t("chat.secretDock.outcomeAdded"))

    // "Save under a new name" changes the slug; the save runs once the form holds it.
    useEffect(() => {
        if (!resave) return
        setResave(false)
        void saveSecret()
    }, [resave])

    const resume = (step: Retry) =>
        answer(async () => {
            if (step.kind === "choice") return attachPersonal(step.secretId, step.justSaved)
            if (step.kind === "attach") return attach(step.secret, step.justSaved)
            return configured(step.secret, step.envName, step.revisionId)
        }, t("chat.secretDock.outcomeAdded"))

    const continueWithSaved = () =>
        answer(async () => {
            if (subject.kind === "saved") {
                const base = await baseRevision()
                if (!base) return false
                if (subject.row.ownerKind === "user")
                    return attachPersonal(subject.row.id, false, base)
                return attach({slug: subject.row.slug ?? ""}, false, base)
            }
            if (subject.kind !== "attached") return false
            if (!envChanged) return configured(subject.binding.secret, envName, targetId)
            const base = await baseRevision()
            if (!base) return false
            // A person's choice is stored per variable, so a rename carries it to the new name.
            if (isUserSecretBinding(subject.binding) && ownAccount?.match) {
                return attachPersonal(ownAccount.secret_id ?? undefined, false, base)
            }
            return attach(subject.binding.secret, false, base)
        }, t("chat.secretDock.outcomeAdded"))

    const attachConflicting = () =>
        answer(async () => {
            const base = await baseRevision()
            if (!base) return false
            return attach({slug: form.slug}, false, base)
        }, t("chat.secretDock.outcomeAdded"))

    // ---- what the dock offers -----------------------------------------------------------

    const changeValue = (next: string) => {
        form.setTextValue(next)
        setTyping(!!next.trim())
    }
    const changeEnv = (next: string) => {
        setEnvVar(next)
        // A rename belongs to this agent's binding; a replaced record keeps its own default.
        if (!replaceable) form.setDefaultEnvVar(next.trim())
    }
    const openEntry = (open: boolean) => {
        entryAsked.current = open
        setEntryChoice(open)
        setTyping(false)
    }

    // A refused value must not be resent as-is: Use secret needs a new value or an explicit keep.
    const offersSavedValue = !rejected || entryChoice === false
    const canUseSaved =
        offersSavedValue &&
        (subject.kind === "attached" || (subject.kind === "saved" && canEditSecrets))
    // Without an inline field (a person's own or a JSON secret), the dialog changes the value.
    const changeInDialog = canEditSecrets && ready && hasSaved && !replaceable
    const canChange = canEditSecrets && ready && hasSaved && !retry
    const changeValueAction = () => (changeInDialog ? setModalOpen(true) : openEntry(true))
    const withChanges = dirty && !inPlace && !!entity

    const savedName =
        subject.kind === "saved"
            ? (subject.row.name ?? subject.row.slug ?? envName)
            : subject.kind === "attached"
              ? (subject.row?.name ?? subject.binding.secret.slug ?? envName)
              : envName
    const savedLine = richText(t("chat.secretDock.usesSaved", {name: savedName}), {
        name: (text) => <span className="font-medium">{text}</span>,
    })

    // ---- read-only and access ------------------------------------------------------------

    const lockedOut = ready && !canEditSecrets && !memberSlot && !readOnlyAccess
    const readOnlyOk = lockedOut && subject.kind === "attached" && offersSavedValue

    // ---- the primary ---------------------------------------------------------------------

    const blocked = !entity || (!!envError && !inPlace)
    const primary: DockAction | null = (() => {
        if (retry?.kind === "settle") {
            return {
                label: t("chat.secretDock.use"),
                role: "primary",
                onPress: () => void resume(retry),
            }
        }
        if (retry) {
            return {
                label: t("chat.secretDock.tryAgain"),
                role: "primary",
                onPress: () => void resume(retry),
            }
        }
        if (entry) {
            return {
                label: conflict
                    ? t("chat.secretDock.saveUnderNewName")
                    : withChanges
                      ? t("chat.secretDock.saveWithChanges")
                      : t("chat.secretDock.save"),
                role: "primary",
                disabled: blocked || !form.textValue.trim(),
                onPress: () => {
                    if (!conflict) return void saveSecret()
                    form.onChangeSlug(nextSlug(form.slug))
                    setResave(true)
                },
            }
        }
        if (rejected && changeInDialog && entryChoice === null) {
            return {
                label: t("chat.secretDock.changeValue"),
                role: "primary",
                onPress: () => setModalOpen(true),
            }
        }
        if (ready && canUseSaved) {
            return {
                label: withChanges ? t("chat.secretDock.useWithChanges") : t("chat.secretDock.use"),
                role: "primary",
                disabled: blocked,
                onPress: () => void continueWithSaved(),
            }
        }
        return null
    })()

    const skipAction = useSkipAction(meta, settle, () => setProblem(null))

    // ---- k-lost: someone attached it while the dock waited --------------------------------

    const lost =
        sawUnattached.current && subject.kind === "attached" && !selfCommit.current && !typing

    // ---- banner --------------------------------------------------------------------------

    const bannerActions = !phone
    const banner: ReactNode = (() => {
        if (conflict) {
            return (
                <DockBanner
                    tone="warning"
                    actions={
                        <Button size="sm" variant="ghost" onClick={() => void attachConflicting()}>
                            {t("chat.secretDock.useSaved")}
                        </Button>
                    }
                >
                    {t("chat.secretDock.conflict", {name: form.name})}
                </DockBanner>
            )
        }
        if (problem) {
            const text = {
                "save-failed": t("chat.secretDock.saveFailed"),
                "not-attached": t("chat.secretDock.notAttached"),
                "not-attached-existing": t("chat.secretDock.notAttachedExisting"),
                "choice-failed": t("chat.secretDock.choiceFailed"),
                "draft-failed": t("chat.secretDock.draftFailed"),
            }[problem]
            return <DockBanner tone="error">{text}</DockBanner>
        }
        // The stack's banner for an answer that did not go through.
        if (slot.failure) return undefined
        if (!ready || lockedOut || readOnlyAccess) return undefined
        if (rejected && hasSaved && entryChoice !== false) {
            return (
                <DockBanner
                    tone="error"
                    actions={
                        entry && replaceable ? (
                            <Button size="sm" variant="ghost" onClick={() => openEntry(false)}>
                                {t("chat.secretDock.keepSaved")}
                            </Button>
                        ) : undefined
                    }
                >
                    {t("chat.secretDock.rejected")}
                </DockBanner>
            )
        }
        if (subject.kind === "missing") {
            return <DockBanner tone="warning">{t("chat.secretDock.missing")}</DockBanner>
        }
        if (withChanges && (entry || canUseSaved)) {
            return <DockBanner tone="warning">{t("chat.secretDock.unsavedAgent")}</DockBanner>
        }
        if (replacing && !savesPersonal) {
            return <DockBanner tone="warning">{t("chat.secretDock.sharedValue")}</DockBanner>
        }
        if (!entry && hasSaved && canChange) {
            return (
                <DockBanner
                    tone="info"
                    actions={
                        bannerActions ? (
                            <>
                                <Button size="sm" variant="ghost" onClick={changeValueAction}>
                                    {t("chat.secretDock.changeValue")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setModalOpen(true)}
                                >
                                    {t("chat.secretDock.useAnother")}
                                </Button>
                            </>
                        ) : undefined
                    }
                >
                    <span className={cn(phone && "block truncate")}>{savedLine}</span>
                </DockBanner>
            )
        }
        return undefined
    })()

    // ---- phone sheet ---------------------------------------------------------------------

    const sheet: DockSheetItem[] = [
        ...(choosesScope && features.scopeSegment
            ? scopeSheetItems(owner, setScope, "secret")
            : []),
        ...(!entry && hasSaved && canChange && !lockedOut && !(rejected && entryChoice !== false)
            ? [
                  {
                      label: t("chat.secretDock.changeValue"),
                      sheetIcon: <PencilSimpleIcon />,
                      onSelect: changeValueAction,
                  },
                  {
                      label: t("chat.secretDock.useAnother"),
                      sheetIcon: <VaultIcon />,
                      onSelect: () => setModalOpen(true),
                  },
              ]
            : []),
    ]

    // ---- footer --------------------------------------------------------------------------

    const footer = useAccessFooter(access, [skipAction, ...(primary ? [primary] : [])])

    const headerEnd =
        choosesScope && features.scopeSegment ? (
            <ScopeSegment value={owner} onChange={setScope} />
        ) : undefined

    // ---- render --------------------------------------------------------------------------

    if (lost && subject.kind === "attached") {
        const binding = subject.binding
        return (
            <EndedSecretDock
                canAnswer={access.kind === "can-answer"}
                title={title}
                meta={headerMeta}
                tag={t("chat.secretDock.tagAddedElsewhere")}
                line={t("chat.secretDock.addedElsewhere")}
                outcome={t("chat.secretDock.outcomeAdded")}
                answer={() => configured(binding.secret, binding.binding.name, targetId)}
            />
        )
    }

    if (!ready) {
        return (
            <SecretDockSkeleton
                title={title}
                meta={headerMeta}
                headerEnd={
                    features.scopeSegment && owners && owners.length > 1 ? (
                        <ScopeSegment value={owner} onChange={setScope} disabled />
                    ) : undefined
                }
                actions={[
                    skipAction,
                    {
                        label: t("chat.secretDock.save"),
                        role: "primary",
                        disabled: true,
                        onPress: () => undefined,
                    },
                ]}
            />
        )
    }

    const agentName = artifactName || request.agent || t("chat.secretDock.thisAgent")
    const sentenceVars = {
        name: request.name,
        envVar: envName || request.envVar,
        reason: withLinks(asSentence(request.reason)),
    }
    const sentence = richText(
        memberSlot
            ? t("chat.secretDock.memberSlot", sentenceVars)
            : forOtherAgent
              ? t("chat.secretDock.sentenceForAgent", {...sentenceVars, agent: agentName})
              : entry && agentShared && !replacing
                ? t("chat.secretDock.sentenceShared", {...sentenceVars, agent: agentName})
                : t("chat.secretDock.sentence", sentenceVars),
        {
            link: (url) => (
                <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={url}
                    className="break-words text-link underline"
                >
                    {shortUrl(url)}
                </a>
            ),
            env: (text) =>
                canEditSecrets && entity && !retry && !readOnlyAccess ? (
                    <Button
                        variant="secondary"
                        data-dock-plain="code"
                        aria-label={t("chat.secretDock.renameVariable", {envVar: text})}
                        onClick={() => setEditingEnv(true)}
                        className="h-auto whitespace-normal break-words rounded-sm px-1 align-baseline font-mono text-code-sm font-medium text-foreground"
                    >
                        {text}
                    </Button>
                ) : (
                    <code className="break-words rounded-sm bg-secondary px-1 pb-[0.62px] pt-[1.38px] font-mono text-code-sm font-medium in-data-[phone-scale]:text-(length:--text-meta) in-data-[phone-scale]:leading-4.5">
                        {text}
                    </code>
                ),
            agent: (text) => <span className="font-medium">{text}</span>,
        },
    )

    // A member's own value needs no scope word: the sentence above already says it is theirs.
    const scopeWord =
        phone && choosesScope && !memberSlot
            ? t(owner === "user" ? "ui.dock.scopeUser" : "ui.dock.scopeProject")
            : null

    return (
        <>
            <DockShell
                mark={<SecretMark />}
                title={title}
                meta={headerMeta}
                headerEnd={headerEnd}
                sheet={sheet}
                sheetTitle={headerMeta ? `${title} · ${headerMeta}` : title}
                banner={banner}
                footerStart={
                    footer.footerStart ??
                    (entry && !phone ? t("chat.secretDock.cannotSeeAgain") : null)
                }
                actions={readOnlyAccess || lockedOut ? [] : footer.actions}
                lock={
                    footer.lock ??
                    (readOnlyOk
                        ? {line: t("chat.secretDock.readOnlyOk"), action: primary ?? undefined}
                        : lockedOut
                          ? {line: t("chat.secretDock.readOnly"), action: skipAction}
                          : undefined)
                }
            >
                <p className={cn("m-0 [text-wrap:pretty]", REQUEST_TEXT)}>{sentence}</p>
                {editingEnv ? (
                    <label className="flex flex-col gap-1">
                        <span className="text-label text-foreground">
                            {t("chat.secretDock.variable")}
                        </span>
                        <Input
                            autoFocus
                            className="font-mono text-code-sm"
                            value={envVar}
                            onChange={(event) => changeEnv(event.target.value)}
                            onBlur={() => {
                                if (!envError) setEditingEnv(false)
                            }}
                            onKeyDown={(event) => {
                                if (event.key !== "Enter" || envError) return
                                event.preventDefault()
                                setEditingEnv(false)
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-invalid={!!envError || undefined}
                        />
                        {envErrorText ? (
                            <span role="alert" className="text-meta text-destructive">
                                {envErrorText}
                            </span>
                        ) : null}
                    </label>
                ) : envErrorText && !inPlace ? (
                    <p role="alert" className="m-0 text-meta text-destructive">
                        {envErrorText}
                    </p>
                ) : null}
                {entry ? (
                    <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2 text-label text-foreground in-data-[phone-scale]:justify-start in-data-[phone-scale]:gap-1.5 in-data-[phone-scale]:font-medium">
                            <span>{t("chat.secretDock.value")}</span>
                            {scopeWord && phoneWindow ? <Badge>{scopeWord}</Badge> : null}
                            {scopeWord && !phoneWindow ? (
                                <span className="text-meta text-muted-foreground">{scopeWord}</span>
                            ) : null}
                        </div>
                        <SecretField
                            aria-label={t("chat.secretDock.valueLabel")}
                            fieldRef={valueRef}
                            value={form.textValue}
                            onChange={changeValue}
                            placeholder={
                                replacing
                                    ? t("chat.secretDock.pasteNewValue")
                                    : t("chat.secretDock.pasteValue")
                            }
                            disabled={form.saving}
                        />
                    </div>
                ) : null}
            </DockShell>
            {canEditSecrets ? (
                <AgentSecretAttachmentModal
                    open={modalOpen}
                    onClose={() => setModalOpen(false)}
                    agentName={agentName}
                    request={{...request, envVar: envName}}
                    bindings={bindings}
                    baseRevisionId={targetId}
                    editingBinding={
                        attachment
                            ? {index: attachment.index, value: attachment.binding}
                            : undefined
                    }
                    defaultOwner={owner}
                    onCreateNew={() => {
                        setModalOpen(false)
                        openNewSecret(
                            {name: request.name, envVar: envName, reason: request.reason},
                            owner,
                        )
                    }}
                    dirty={dirty}
                    disabled={!entity}
                    canCreateSecret
                    commitBinding={async ({baseRevisionId, credential, editIndex}) => {
                        const next =
                            editIndex === undefined
                                ? [...bindings, credential]
                                : bindings.map((item, index) =>
                                      index === editIndex ? credential : item,
                                  )
                        selfCommit.current = true
                        const result = await commitCredentials({
                            revisionId: baseRevisionId,
                            bindings: next,
                        })
                        setTargetId(result.revisionId)
                        return result
                    }}
                    onAttached={({credential, revisionId: next}) =>
                        void answer(
                            () => configured(credential.secret, credential.binding.name, next),
                            t("chat.secretDock.outcomeAdded"),
                        )
                    }
                />
            ) : null}
        </>
    )
}

/** A web address the agent wrote, without sentence punctuation that follows it. */
const URL_PATTERN = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g

/** Marks each web address in the reason, so the sentence draws it as a link. */
const withLinks = (text: string): string =>
    text.replace(URL_PATTERN, (url) => `<link>${url}</link>`)

/** The address as a reader scans it: no scheme, no www, no trailing slash. */
export const shortUrl = (url: string): string =>
    url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")

/** The request's free-text reason as one sentence: capital first letter, end punctuation. */
const asSentence = (reason: string): string => {
    const text = reason.trim()
    if (!text) return ""
    const capital = text[0].toUpperCase() + text.slice(1)
    return /[.!?。！？]$/.test(capital) ? capital : `${capital}.`
}
