import {useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent} from "react"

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
    retrievedWorkflowRevisionFamilyKey,
    retrievedWorkflowRevisionQueryAtomFamily,
    retrievedWorkflowRevisionQueryKey,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {richText, useT} from "@agenta/i18n"
import clientToolsCatalog from "@agenta/i18n/catalogs/entityUi.clientTools"
import type {ClientToolMeta} from "@agenta/shared/clientTools"
import {projectIdAtom} from "@agenta/shared/state"
import {isValidUUID} from "@agenta/shared/utils"
import {LoadingButton} from "@agenta/ui/composed"
import {DotsIcon} from "@agenta/ui/icons"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    Textarea,
} from "@agenta/ui/ui"
import {PencilSimple, Robot} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"

import {ACCOUNT_COPY} from "../accounts/copy"
import {useAccountChoice} from "../accounts/useAccountChoice"
import {useItemAccount} from "../accounts/useItemAccount"
import {
    AgentSecretAttachmentModal,
    envBindingError,
    newSecretOwners,
    PASSWORD_MANAGER_OPT_OUT,
    useSecretForm,
    type SavedSecret,
} from "../secret"

import {
    parseSecretRequest,
    replaceableRow,
    resolveSecretDockSubject,
    type VaultRead,
} from "./secretRequestDockState"

interface SecretRequestDockProps {
    meta: ClientToolMeta
    /** The chat's own agent. A request that names another agent targets that agent instead. */
    revisionId: string
    canEditSecrets?: boolean
    /** Moves the chat to the agent's new version; not called for another agent's secret. */
    onAdoptRevision: (revisionId: string) => void
    /** Settle channel; resolving `false` means the write did not land, so the buttons come back. */
    onOutput: (args: {
        toolName: string
        toolCallId: string
        output: Record<string, unknown>
    }) => void | boolean | Promise<void | boolean>
}

type Secret = AgentSecretBinding["secret"]

/** The step a failure left unfinished; Continue resumes it instead of starting over. */
type Retry =
    | {kind: "choice"; secretId?: string}
    | {kind: "attach"; secret: Secret}
    | {kind: "settle"; secret: Secret; envName: string; revisionId: string}

const READ_TIMEOUT_MS = 3000
const PERSONAL_SECRET: Secret = {account_source: "user"} as Secret

/** Text already typed in the focused field, which a new card must not take the keys from. */
const typingElsewhere = () => {
    const active = document.activeElement
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        return active.value.trim().length > 0
    }
    return active instanceof HTMLElement && active.isContentEditable
        ? (active.textContent ?? "").trim().length > 0
        : false
}

/** The card's frame, for the states before the request has an agent to bind to. */
const DockFrame = ({
    title,
    detail,
    alert = false,
    onNotNow,
}: {
    title: string
    detail: string
    alert?: boolean
    onNotNow?: () => void
}) => {
    const t = useT(clientToolsCatalog)
    return (
        <div
            className="rounded-lg border border-solid border-border-muted bg-background p-3 text-foreground"
            role="region"
            aria-label={t("entityUi.clientTools.secretRequestAria")}
        >
            <p className="m-0 truncate text-body font-medium">{title}</p>
            <p
                className={`m-0 mt-0.5 line-clamp-2 text-meta ${alert ? "text-destructive" : "text-muted-foreground"}`}
            >
                {detail}
            </p>
            {onNotNow ? (
                <div className="mt-2 flex justify-end">
                    <Button variant="ghost" size="sm" onClick={onNotNow}>
                        {t("entityUi.clientTools.notNow")}
                    </Button>
                </div>
            ) : null}
        </div>
    )
}

/**
 * The builder asks a secret for the agent it builds (`agent` on the request): the card binds it to
 * that agent's latest version, never to the builder's own. An agent the reader cannot find
 * answers the call with an error, so the builder does not wait on a card that cannot work.
 */
const OtherAgentSecretDock = ({
    agentRef,
    ...props
}: SecretRequestDockProps & {agentRef: string}) => {
    const t = useT(clientToolsCatalog)
    const {meta, onOutput} = props
    const key = retrievedWorkflowRevisionFamilyKey({
        workflow: isValidUUID(agentRef) ? {id: agentRef} : {slug: agentRef},
    })
    const revision = useAtomValue(retrievedWorkflowRevisionQueryAtomFamily(key))
    const queryClient = useAtomValue(queryClientAtom)
    const projectId = useAtomValue(projectIdAtom)
    const revisionId = revision.data?.workflowId ? revision.data.id : undefined
    // Only an answer that names no agent, or a 404, says the agent does not exist; a failed read
    // leaves the call open, so the builder is not told a false fact.
    const status = (revision.error as {statusCode?: number} | null | undefined)?.statusCode
    const missing = (revision.isSuccess && !revisionId) || status === 404
    const answered = useRef(false)
    useEffect(() => {
        if (!missing || meta.settled || answered.current) return
        answered.current = true
        // Read by the builder, not shown: English, like the other tool results.
        void onOutput({
            toolName: meta.toolName,
            toolCallId: meta.toolCallId,
            output: {
                status: "error",
                error: "agent_not_found",
                agent: agentRef,
                message: `No agent matches "${agentRef}". Use a slug or id from list_agents.`,
            },
        })
    }, [missing, meta.settled, meta.toolName, meta.toolCallId, agentRef, onOutput])

    // The person can skip a card that cannot work, also when the answer did not land.
    const notNow = () =>
        void onOutput({
            toolName: meta.toolName,
            toolCallId: meta.toolCallId,
            output: {status: "cancelled"},
        })
    const name = parseSecretRequest(meta.input)?.name ?? ""
    if (missing) {
        return (
            <DockFrame
                title={t("entityUi.clientTools.secretSetupUnavailable")}
                detail={t("entityUi.clientTools.agentNotFound", {agent: agentRef})}
                alert
                onNotNow={notNow}
            />
        )
    }
    if (revision.isError) {
        // The read failed: the person can skip, so the builder does not wait for a reload.
        return (
            <DockFrame
                title={t("entityUi.clientTools.secretSetupUnavailable")}
                detail={name}
                onNotNow={notNow}
            />
        )
    }
    if (!revisionId) {
        return <DockFrame title={name} detail={t("entityUi.clientTools.checking")} />
    }
    return (
        <SecretRequestCard
            {...props}
            revisionId={revisionId}
            // The agent's latest version moved. The next request for it must bind on the new
            // version at once, or its commit conflicts with this one.
            onAdoptRevision={(next) => {
                const queryKey = retrievedWorkflowRevisionQueryKey(projectId, key)
                queryClient.setQueryData(queryKey, (old: typeof revision.data) =>
                    old ? {...old, id: next} : old,
                )
                void queryClient.invalidateQueries({queryKey, exact: true})
            }}
            forOtherAgent
        />
    )
}

export const SecretRequestDock = (props: SecretRequestDockProps) => {
    const agentRef = parseSecretRequest(props.meta.input)?.agent
    return agentRef ? (
        <OtherAgentSecretDock {...props} agentRef={agentRef} />
    ) : (
        <SecretRequestCard {...props} />
    )
}

const SecretRequestCard = ({
    meta,
    revisionId,
    canEditSecrets = false,
    onAdoptRevision,
    onOutput,
    forOtherAgent = false,
}: Omit<SecretRequestDockProps, "onAdoptRevision"> & {
    onAdoptRevision?: (revisionId: string) => void
    /** The secret is for another agent: the card names it, and the answer names it too. */
    forOtherAgent?: boolean
}) => {
    const t = useT(clientToolsCatalog)
    const [targetId, setTargetId] = useState(revisionId)
    const [typing, setTyping] = useState(false)
    // The dock outlives a revision switch on both hosts, so it follows the prop when it moves.
    const [seenRevisionId, setSeenRevisionId] = useState(revisionId)
    if (seenRevisionId !== revisionId) {
        setSeenRevisionId(revisionId)
        setTargetId(revisionId)
        setTyping(false)
    }
    const [modalOpen, setModalOpen] = useState(false)
    const [settling, setSettling] = useState(false)
    const [committing, setCommitting] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [retry, setRetry] = useState<Retry | null>(null)
    // Null follows the request; "Change value" and "Keep saved value" override it.
    const [entryChoice, setEntryChoice] = useState<boolean | null>(null)
    const [editingEnv, setEditingEnv] = useState(false)
    const [vault, setVault] = useState<VaultRead>("checking")
    const [timedOut, setTimedOut] = useState(false)
    const valueRef = useRef<HTMLTextAreaElement>(null)

    const commit = useSetAtom(commitAgentCredentialsAtom)
    const configuration = useAtomValue(workflowMolecule.selectors.configuration(targetId))
    const dirty = useAtomValue(workflowMolecule.selectors.isDirty(targetId))
    const artifactName = useAtomValue(workflowMolecule.selectors.artifactName(targetId))
    const entity = useAtomValue(workflowMolecule.selectors.data(targetId))
    const workflowId = useAtomValue(workflowMolecule.selectors.workflowId(targetId)) ?? ""
    const access = useAtomValue(personalAccountsAccessAtom)
    const personalSecrets = useAtomValue(personalNamedSecretsAtom)
    const {namedSecrets, mutate: refetchVault} = useVaultSecret()

    const agent = configuration?.agent as
        | {sandbox?: {credentials?: AgentSecretBinding[]}}
        | undefined
    const bindings = agent?.sandbox?.credentials ?? []
    const request = parseSecretRequest(meta.input)
    const label = artifactName || request?.agent || t("entityUi.clientTools.thisAgent")

    // The vault query never refetches itself; `refetchVault` changes identity, so it is not a dep.
    useEffect(() => {
        let mounted = true
        // A slow read must not leave the card without an action; a late answer still lands.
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

    // The owner of a new secret depends on the personal read, so the card waits for both.
    const waiting = !timedOut && (vault === "checking" || access === "loading")
    const read: VaultRead =
        !entity || waiting ? "checking" : vault === "checking" ? "failed" : vault
    const resolved = request
        ? resolveSecretDockSubject({
              request,
              bindings,
              secrets: [...namedSecrets, ...personalSecrets],
              vault: read,
          })
        : undefined
    // A late answer must not swap the card, and clear the value, under a person typing.
    const heldSubject = useRef(resolved)
    if (!typing) heldSubject.current = resolved
    const subject = heldSubject.current
    const attachment =
        subject?.kind === "attached" || subject?.kind === "missing" ? subject : undefined
    const replaceable = subject ? replaceableRow(subject) : undefined
    const hasSaved = subject?.kind === "saved" || subject?.kind === "attached"
    const ready = !!subject && subject.kind !== "checking"
    const inlineValue = canEditSecrets && ready && (!hasSaved || !!replaceable)
    const rejected = request?.rejected === true
    const entry = inlineValue && !retry && (entryChoice ?? (!hasSaved || rejected))

    const [envVar, setEnvVar] = useState(request?.envVar ?? "")
    const envName = envVar.trim()
    // Once committed, the binding owns the name, so only a pending answer is left to send.
    const envError =
        retry?.kind === "settle" ? null : envBindingError(envName, bindings, attachment?.index)
    const envChanged = envName !== attachment?.binding.binding.name

    const owners = newSecretOwners(access === "on", canEditSecrets)
    const replacing = entry && !!replaceable
    const savesPersonal = replacing
        ? replaceable?.ownerKind === "user"
        : (owners?.[0] ?? "project") === "user"
    const {choose: storeChoice} = useAccountChoice(workflowId, userItemKey("secret", envName))
    const itemContext = useMemo(
        () => ({revisionId: targetId, agent: agent ?? {}}),
        [targetId, agent],
    )
    const {account: ownAccount} = useItemAccount(
        itemContext,
        userItemKey("secret", attachment?.binding.binding.name ?? envName),
    )

    const settle = (output: Record<string, unknown>) => {
        if (settling || meta.settled) return
        setSettling(true)
        void Promise.resolve(
            onOutput({toolName: meta.toolName, toolCallId: meta.toolCallId, output}),
        ).then(
            (landed) => {
                if (landed === false) setSettling(false)
            },
            () => setSettling(false),
        )
    }
    /** A "user" secret reports `{account_source: "user"}` in place of a slug. */
    const configured = (secret: Secret, name: string, nextRevisionId: string) => {
        // If the answer does not land, Continue resends it rather than resolving the card again.
        setRetry({kind: "settle", secret, envName: name, revisionId: nextRevisionId})
        onAdoptRevision?.(nextRevisionId)
        settle({
            status: "configured",
            secret,
            env_var: name,
            revision_id: nextRevisionId,
            ...(forOtherAgent ? {agent: {id: workflowId, name: artifactName ?? ""}} : {}),
        })
    }

    const commitBinding = async ({
        baseRevisionId,
        credential,
        editIndex,
    }: {
        baseRevisionId: string
        credential: AgentSecretBinding
        editIndex?: number
    }) => {
        const nextBindings =
            editIndex === undefined
                ? [...bindings, credential]
                : bindings.map((item, index) => (index === editIndex ? credential : item))
        const result = await commit({revisionId: baseRevisionId, bindings: nextBindings})
        setTargetId(result.revisionId)
        return result
    }

    const attach = async (secret: Secret, justSaved: boolean) => {
        setCommitting(true)
        setError(null)
        try {
            const result = await commitBinding({
                baseRevisionId: targetId,
                credential: {secret, binding: {type: "env", name: envName}},
                editIndex: attachment?.index,
            })
            configured(secret, envName, result.revisionId)
        } catch (cause) {
            setRetry({kind: "attach", secret})
            setError(
                `${justSaved ? "Saved in the vault, not attached. " : ""}${
                    cause instanceof Error ? cause.message : "The secret could not be attached."
                }`,
            )
        } finally {
            setCommitting(false)
        }
    }

    // "Only me": a run reads the value through the stored choice, so it comes before the commit.
    const attachPersonal = async (secretId: string | undefined, justSaved: boolean) => {
        setCommitting(true)
        setError(null)
        const stored = secretId ? await storeChoice({secretId}) : false
        if (stored !== true) {
            setCommitting(false)
            setRetry({kind: "choice", secretId})
            setError(ACCOUNT_COPY.choiceFailed)
            return
        }
        await attach(PERSONAL_SECRET, justSaved)
    }

    const handleSaved = async (saved: SavedSecret) => {
        // The form has cleared the field, so the card falls back to Continue.
        setEntryChoice(false)
        setTyping(false)
        if (subject?.kind === "attached" && !envChanged) {
            configured(subject.binding.secret, envName, targetId)
            return
        }
        if (savesPersonal) {
            await attachPersonal(saved.id, true)
            return
        }
        await attach({slug: saved.slug}, true)
    }

    const form = useSecretForm({
        open: entry,
        // The vault returns the stored value on some records; a replacement never shows it.
        initialSecret: replaceable ? {...replaceable, content: undefined, writeOnly: true} : null,
        initialName: request?.name,
        initialDefaultEnvVar: request?.envVar,
        ownerKind: savesPersonal ? "user" : undefined,
        onSaved: (saved) => void handleSaved(saved),
    })

    // A phone keyboard would cover the card as it arrives, so there the field waits for a tap.
    useEffect(() => {
        if (!entry || typingElsewhere()) return
        if (window.matchMedia?.("(pointer: coarse)").matches) return
        valueRef.current?.focus()
    }, [entry])

    const busy = settling || committing || form.saving
    const blocked = busy || dirty || !entity || !!envError
    const canSubmit = !blocked && !!form.textValue.trim()

    const resume = (step: Retry) => {
        if (step.kind === "choice") void attachPersonal(step.secretId, false)
        else if (step.kind === "attach") void attach(step.secret, false)
        else configured(step.secret, step.envName, step.revisionId)
    }

    const continueWithSaved = () => {
        if (retry) return resume(retry)
        if (subject?.kind === "saved") {
            if (subject.row.ownerKind === "user") void attachPersonal(subject.row.id, false)
            else void attach({slug: subject.row.slug ?? ""}, false)
            return
        }
        if (subject?.kind !== "attached") return
        if (!envChanged) configured(subject.binding.secret, envName, targetId)
        // A person's choice is stored per variable, so a rename carries it to the new name.
        else if (isUserSecretBinding(subject.binding) && ownAccount?.match) {
            void attachPersonal(ownAccount.secret_id ?? undefined, false)
        } else void attach(subject.binding.secret, false)
    }

    const submitOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (canSubmit) void form.submit()
    }

    const changeValue = (next: string) => {
        form.setTextValue(next)
        setTyping(!!next.trim())
    }

    // A copied value often carries the terminal's newline, which would become part of the secret.
    const pasteTrimmed = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        if (form.textValue) return
        event.preventDefault()
        changeValue(event.clipboardData.getData("text").trim())
    }

    const changeEnv = (next: string) => {
        setEnvVar(next)
        setError(null)
        // A rename belongs to this agent's binding; a replaced record keeps its own default.
        if (!replaceable) form.setDefaultEnvVar(next.trim())
    }

    const toggleEntry = () => {
        setEntryChoice(!entry)
        setTyping(false)
    }

    // A refused value must not be resent as-is: Continue needs a new value or an explicit keep.
    const offersSavedValue = !rejected || entryChoice === false
    const canContinue =
        !!retry ||
        (offersSavedValue &&
            (subject?.kind === "attached" || (subject?.kind === "saved" && canEditSecrets)))
    const showContinue = ready && !entry && canContinue
    const canRename = canEditSecrets && !!entity
    const canToggleEntry = inlineValue && hasSaved && !retry
    // Without an inline field (a person's own or a JSON secret), the dialog changes the value.
    const changeInDialog = canEditSecrets && ready && hasSaved && !replaceable
    const hasOptions =
        canEditSecrets &&
        ready &&
        (changeInDialog || namedSecrets.length > 0 || (owners?.length ?? 0) > 1)
    const matchedName =
        subject?.kind === "saved" &&
        subject.row.name?.trim().toLowerCase() !== request?.name.trim().toLowerCase()
            ? subject.row.name
            : undefined

    const notice = (() => {
        if (!request) return "This request is missing its setup details."
        if (dirty) return "Save or discard your agent changes first."
        if (ready && !canEditSecrets) {
            return canContinue
                ? "You do not have permission to change this secret."
                : "You do not have permission to add this secret. Ask a project admin."
        }
        if (subject?.kind === "missing") return "The saved secret was deleted. Add its value again."
        if (replacing && !savesPersonal && !rejected) {
            return "This replaces the saved value for every agent that uses it."
        }
        if (matchedName && !entry) return `Uses your saved secret “${matchedName}”.`
        return null
    })()
    const alert = error ?? (request ? envError : null)
    const detail = alert ?? notice ?? request?.reason
    const title = request
        ? rejected
            ? `${request.name} did not work`
            : request.name
        : "Secret setup unavailable"

    return (
        <>
            <div
                className="rounded-lg border border-solid border-border-muted bg-background p-3 text-foreground"
                role="region"
                aria-label={t("entityUi.clientTools.secretRequestAria")}
            >
                {forOtherAgent ? (
                    <p className="m-0 mb-1 flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
                        <Robot size={12} className="shrink-0" aria-hidden />
                        <span className="truncate">
                            {richText(t("entityUi.clientTools.forAgent", {agent: label}), {
                                agent: (text: string) => (
                                    <strong className="font-medium text-foreground">{text}</strong>
                                ),
                            })}
                        </span>
                    </p>
                ) : null}
                <p className="m-0 truncate text-body font-medium">{title}</p>
                <p
                    className={`m-0 mt-0.5 line-clamp-2 text-meta ${alert ? "text-destructive" : "text-muted-foreground"}`}
                    title={detail}
                >
                    {detail}
                </p>

                {entry ? (
                    <div className="ph-no-capture mt-3 flex items-start gap-2">
                        <Textarea
                            ref={valueRef}
                            {...PASSWORD_MANAGER_OPT_OUT}
                            aria-label={t("entityUi.clientTools.secretValue")}
                            rows={1}
                            className="max-h-24 min-h-8 flex-1 resize-none font-mono [-webkit-text-security:disc] [field-sizing:content]"
                            placeholder={
                                replacing
                                    ? t("entityUi.clientTools.pasteNewValue")
                                    : t("entityUi.clientTools.pasteValue")
                            }
                            value={form.textValue}
                            onChange={(event) => changeValue(event.target.value)}
                            onKeyDown={submitOnEnter}
                            onPaste={pasteTrimmed}
                            autoComplete="off"
                            autoCorrect="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            disabled={busy}
                        />
                        <LoadingButton
                            loading={form.saving || committing}
                            disabled={!canSubmit}
                            onClick={() => void form.submit()}
                        >
                            {t("entityUi.clientTools.save")}
                        </LoadingButton>
                    </div>
                ) : null}

                <div className="mt-2 flex items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 text-meta text-muted-foreground">
                        {request ? (
                            editingEnv ? (
                                <Input
                                    aria-label={t("entityUi.clientTools.environmentVariable")}
                                    autoFocus
                                    size="sm"
                                    className="h-6 w-full max-w-72 text-code-sm"
                                    value={envVar}
                                    onChange={(event) => changeEnv(event.target.value)}
                                    onBlur={() => {
                                        if (!envError) setEditingEnv(false)
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key !== "Enter" && event.key !== "Escape") return
                                        event.preventDefault()
                                        if (event.key === "Escape") {
                                            changeEnv(
                                                attachment?.binding.binding.name ?? request.envVar,
                                            )
                                            setEditingEnv(false)
                                        } else if (!envError) {
                                            setEditingEnv(false)
                                        }
                                    }}
                                    autoComplete="off"
                                    spellCheck={false}
                                    aria-invalid={!!envError || undefined}
                                />
                            ) : (
                                <button
                                    type="button"
                                    className="group inline-flex min-w-0 items-center gap-1.5 border-0 bg-transparent p-0 text-code-sm text-muted-foreground enabled:cursor-pointer enabled:hover:text-foreground"
                                    aria-label={`Change environment variable ${envName}`}
                                    title={envName}
                                    disabled={!canRename || busy}
                                    onClick={() => setEditingEnv(true)}
                                >
                                    <span className="truncate">{envName}</span>
                                    {canRename ? (
                                        <PencilSimple
                                            size={11}
                                            className="shrink-0 opacity-60 group-hover:opacity-100"
                                        />
                                    ) : null}
                                </button>
                            )
                        ) : null}
                        {entry && !replacing && savesPersonal && !editingEnv ? (
                            <span className="shrink-0">{t("entityUi.clientTools.onlyYou")}</span>
                        ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {!ready && request ? (
                            <span className="px-2 text-meta text-muted-foreground">
                                {t("entityUi.clientTools.checking")}
                            </span>
                        ) : null}
                        {canToggleEntry || hasOptions ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("entityUi.clientTools.secretOptions")}
                                        disabled={busy}
                                    >
                                        <DotsIcon />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    {canToggleEntry ? (
                                        <DropdownMenuItem onSelect={toggleEntry}>
                                            {entry
                                                ? t("entityUi.clientTools.keepSavedValue")
                                                : t("entityUi.clientTools.changeValue")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    {hasOptions ? (
                                        <DropdownMenuItem
                                            disabled={dirty}
                                            onSelect={() => setModalOpen(true)}
                                        >
                                            {changeInDialog
                                                ? t("entityUi.clientTools.changeValue")
                                                : t("entityUi.clientTools.moreOptions")}
                                        </DropdownMenuItem>
                                    ) : null}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => settle({status: "cancelled"})}
                        >
                            {t("entityUi.clientTools.notNow")}
                        </Button>
                        {showContinue ? (
                            <LoadingButton
                                size="sm"
                                loading={committing}
                                disabled={blocked}
                                onClick={continueWithSaved}
                            >
                                {t("entityUi.clientTools.continue")}
                            </LoadingButton>
                        ) : rejected && changeInDialog && !retry ? (
                            <Button
                                size="sm"
                                disabled={busy || dirty}
                                onClick={() => setModalOpen(true)}
                            >
                                {t("entityUi.clientTools.changeValue")}
                            </Button>
                        ) : null}
                    </div>
                </div>
            </div>
            <AgentSecretAttachmentModal
                open={modalOpen}
                onClose={() => setModalOpen(false)}
                target={{revisionId: targetId, label}}
                request={request ? {...request, envVar: envName} : undefined}
                bindings={bindings}
                baseRevisionId={targetId}
                editingBinding={
                    attachment ? {index: attachment.index, value: attachment.binding} : undefined
                }
                dirty={dirty}
                disabled={!entity || !canEditSecrets}
                canCreateSecret={canEditSecrets}
                commitBinding={commitBinding}
                onAttached={({credential, revisionId: next}) =>
                    configured(credential.secret, credential.binding.name, next)
                }
            />
        </>
    )
}
