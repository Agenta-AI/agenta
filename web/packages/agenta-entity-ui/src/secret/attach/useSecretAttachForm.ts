/**
 * The state of "Attach a secret", shared by the attach view of the Agent tab and the modal of the
 * chat's secret request dock. The chrome (view or modal) owns the buttons and calls `submit`.
 *
 * The list holds the project's and organization's secrets and the person's own secrets, each
 * with its owner chip, then "Create new secret". An own secret is attached as `{account_source: "user"}`: each
 * person who runs the agent gives their own value, and this person's account choice for the
 * variable points at the picked secret.
 */
import {useEffect, useMemo, useRef, useState} from "react"

import {userItemKey} from "@agenta/entities/accountChoice"
import {
    CustomSecretFormat,
    isUserSecretBinding,
    personalAccountsAccessAtom,
    personalNamedSecretsAtom,
    useVaultSecret,
    vaultSecretsWithOrganizationQueryAtom,
    type AgentSecretBinding,
    type NamedSecretRow,
} from "@agenta/entities/secret"
import {
    agentRequirementsAtomFamily,
    invalidateAgentRequirements,
    requirementForItem,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import type {OwnerKind} from "@agenta/shared/types"
import {useAtomValue} from "jotai"

import {ACCOUNT_COPY} from "../../accounts/copy"
import {personalTextSecrets} from "../../accounts/personalAccounts"
import {useAccountChoice} from "../../accounts/useAccountChoice"
import {useItemAccount} from "../../accounts/useItemAccount"
import {
    ENV_NAME,
    matchRequestedSecret,
    newSecretOwners,
    preserveAgentSecretEnvOverride,
    type SecretOwner,
    suggestedAgentSecretEnv,
    type AgentSecretRequestSeed,
} from "../agentSecretRules"
import {useSecretForm, type SavedSecret, type SecretFormController} from "../SecretForm"

import {
    NEW_SECRET,
    userSecretValue,
    sharedSecretValue,
    readSecretChoice,
    type SecretChoice,
} from "./secretChoice"

/** One entry of the "Secret" select: its value, its name, and whose it is. */
export interface SecretListEntry {
    value: string
    name: string
    /** "shared": every run uses it. "user": each person picks their own. */
    owner: "shared" | "user"
    /** The owner its chip names: Personal, Project or Organization. */
    ownerKind: OwnerKind
}

export interface SecretAttachFormOptions {
    /** The form is on screen. Each opening starts from the attachment, or empty. */
    open: boolean
    /** The revision the attach builds on. */
    revisionId: string
    request?: AgentSecretRequestSeed
    bindings: AgentSecretBinding[]
    editingBinding?: {index: number; value: AgentSecretBinding}
    initialMode?: "existing" | "create"
    /** Who owns a new secret until the person picks: the dock's scope, which follows the agent. */
    defaultOwner: SecretOwner
    /** The agent has a change that is not saved yet: the production rule blocks the attach. */
    dirty?: boolean
    disabled?: boolean
    canCreateSecret?: boolean
    /** Saves the agent with the attachment (a new version), and resolves its revision. */
    commitBinding: (input: {
        baseRevisionId: string
        credential: AgentSecretBinding
        editIndex?: number
    }) => Promise<{revisionId: string}>
    onAttached?: (result: {credential: AgentSecretBinding; revisionId: string}) => void
}

/** Why the edited attachment gives the agent nothing, for the notice at the top of the form. */
export interface SecretSetup {
    reason: "missing" | "not_shared"
    name: string
    envVar: string
    /** The role that can fix it, when the viewer cannot. */
    askRole?: string | null
}

export interface SecretAttachForm {
    /** Set while the attachment names a secret the project cannot use. */
    setup: SecretSetup | null
    entries: SecretListEntry[]
    loading: boolean
    /** The opening choice waits for the vault: the skeleton to draw meanwhile, else null. */
    skeleton: {creating: boolean; owner: boolean; newSecret: boolean} | null
    selected: string
    choice: SecretChoice
    select: (value: string) => void
    canCreate: boolean
    envVar: string
    setEnvVar: (next: string) => void
    /** The line under the variable, or null for the production hint. */
    envError: "invalid" | "duplicate" | null
    /** "Who can use it" for a new secret, when the person has two choices. */
    owners: SecretOwner[] | undefined
    owner: SecretOwner
    setOwner: (next: SecretOwner) => void
    createController: SecretFormController
    /** Called when the new secret's name changes, to suggest the variable. */
    onNewSecretName: (name: string) => void
    error: string | null
    /** The person changed something since the form opened. */
    dirty: boolean
    canSubmit: boolean
    submitting: boolean
    submitLabel: string
    /** Attach (after saving a new secret first). Resolves true when the agent saved the version. */
    submit: () => Promise<boolean>
}

export const useSecretAttachForm = ({
    open,
    revisionId,
    request,
    bindings,
    editingBinding,
    initialMode = "existing",
    defaultOwner,
    dirty: agentDirty = false,
    disabled = false,
    canCreateSecret = true,
    commitBinding,
    onAttached,
}: SecretAttachFormOptions): SecretAttachForm => {
    const t = useT(secretAttachmentCatalog)
    const {namedSecrets, loading, mutate: refetchVault} = useVaultSecret()
    const access = useAtomValue(personalAccountsAccessAtom)
    const ownRows = useAtomValue(personalNamedSecretsAtom)
    const agentRows = useAtomValue(vaultSecretsWithOrganizationQueryAtom).data
    const projectSecrets = useMemo(
        () =>
            namedSecrets.filter(
                (secret) =>
                    secret.format === CustomSecretFormat.Text && secret.ownerKind !== "user",
            ),
        [namedSecrets],
    )
    // The organization's secrets the project may use, which only an agent can name.
    const organizationSecrets = useMemo(
        () =>
            ((agentRows ?? []) as NamedSecretRow[]).filter(
                (row) =>
                    row.ownerKind === "organization" &&
                    row.type === "custom_secret" &&
                    row.format === CustomSecretFormat.Text,
            ),
        [agentRows],
    )
    const ownSecrets = useMemo(
        () => (access === "on" ? personalTextSecrets(ownRows) : []),
        [access, ownRows],
    )
    const [selected, setSelected] = useState("")
    // A secret saved by "Save & attach" whose attach failed: it stays picked so Attach retries.
    const [createdSecret, setCreatedSecret] = useState<SavedSecret | null>(null)
    const [envVar, setEnvVarState] = useState("")
    const [envTouched, setEnvTouched] = useState(false)
    // The variable the form opened with: a change from it is an edit.
    const [initialEnv, setInitialEnv] = useState("")
    const [picked, setPicked] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const owners = newSecretOwners(access === "on", canCreateSecret)
    const canCreate = canCreateSecret || access === "on"
    const [chosenOwner, setOwner] = useState<SecretOwner>(defaultOwner)
    const owner = owners?.includes(chosenOwner) ? chosenOwner : (owners?.[0] ?? "project")
    // Set once the form has its opening choice, or the person picked one.
    const choiceMade = useRef(false)
    // Cached rows can predate a secret made elsewhere; the opening choice waits for the refetch.
    const [vaultFresh, setVaultFresh] = useState(false)

    const allProjectSecrets = useMemo(() => {
        if (!createdSecret || createdSecret.id === undefined) return projectSecrets
        if (projectSecrets.some((secret) => secret.slug === createdSecret.slug))
            return projectSecrets
        return [...projectSecrets, {...createdSecret, type: "custom_secret"} as NamedSecretRow]
    }, [createdSecret, projectSecrets])

    const entries = useMemo<SecretListEntry[]>(
        () => [
            ...allProjectSecrets.map((secret) => ({
                value: sharedSecretValue(secret.slug ?? ""),
                name: secret.name ?? secret.slug ?? "",
                owner: "shared" as const,
                ownerKind: "project" as OwnerKind,
            })),
            ...organizationSecrets.map((secret) => ({
                value: sharedSecretValue(secret.slug ?? "", "organization"),
                name: secret.name ?? secret.slug ?? "",
                owner: "shared" as const,
                ownerKind: "organization" as OwnerKind,
            })),
            ...ownSecrets.map((secret) => ({
                value: userSecretValue(secret.id as string),
                name: secret.name ?? "",
                owner: "user" as const,
                ownerKind: "user" as OwnerKind,
            })),
        ],
        [allProjectSecrets, organizationSecrets, ownSecrets],
    )

    // The server's needs-setup check of the edited attachment, as its row reads it.
    const original = editingBinding?.value
    const originalSlug = original?.secret.slug
    const originalValue = originalSlug
        ? sharedSecretValue(originalSlug, original?.secret.namespace)
        : ""
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId))
    const requirement = requirementForItem(requirements ?? [], {
        kinds: ["secret"],
        slug: originalSlug,
        namespace: original?.secret.namespace ?? null,
    })
    const setupReason = !requirement
        ? null
        : requirement.reason === "not_shared"
          ? "not_shared"
          : "missing"
    // The check can answer late, and answers again when the revision changes under the open form.
    // An opening is taken as "missing" once, and only while the person has changed nothing.
    const [missingAt, setMissingAt] = useState<number | null>(null)
    const opensMissing = editingBinding !== undefined && missingAt === editingBinding.index
    const untouched = !picked && envVar === initialEnv
    useEffect(() => {
        if (!open) setMissingAt(null)
        else if (editingBinding && setupReason === "missing" && untouched)
            setMissingAt(editingBinding.index)
    }, [open, editingBinding?.index, setupReason, untouched])
    // A missing secret is asked for as the chat's request does: its name and variable are filled
    // in. Under the same name a new project secret also repairs the other agents that name it.
    const seedRequest = useMemo<AgentSecretRequestSeed | undefined>(
        () =>
            request ??
            (opensMissing && originalSlug && original
                ? {name: originalSlug, envVar: original.binding.name}
                : undefined),
        [request, opensMissing, originalSlug, original?.binding.name],
    )

    const suggestion = (secret?: Pick<NamedSecretRow, "name" | "defaultEnvVar">) =>
        suggestedAgentSecretEnv({
            requestEnv: request?.envVar,
            defaultEnvVar: secret?.defaultEnvVar,
            name: secret?.name || request?.name || "",
        })

    useEffect(() => {
        // Reset on close too, so a reopen never reads the last cycle's freshness.
        setVaultFresh(false)
        if (!open) return
        // The vault query keeps a live subscriber for the whole page, so nothing refetches it on
        // its own; a secret created in Settings or another tab stays invisible until a reload.
        // `refetchVault` changes identity on every fetch, so it stays out of the deps.
        let current = true
        void Promise.resolve(refetchVault()).finally(() => {
            if (current) setVaultFresh(true)
        })
        return () => {
            current = false
        }
    }, [open])

    useEffect(() => {
        if (!open) return
        const initialSecret = projectSecrets.find(
            (secret) => sharedSecretValue(secret.slug ?? "") === originalValue,
        )
        const startNew = canCreate && !original && initialMode === "create"
        // A missing secret leaves the choice open: a match or a new one, once the vault loaded.
        choiceMade.current = (Boolean(originalValue) && !opensMissing) || startNew
        setSelected(startNew ? NEW_SECRET : originalValue)
        setCreatedSecret(null)
        // A shared secret is replaced by a shared one, unless the person picks another owner.
        setOwner(opensMissing ? "project" : defaultOwner)
        const openingEnv = original?.binding.name ?? suggestion(initialSecret)
        setEnvVarState(openingEnv)
        setInitialEnv(openingEnv)
        setEnvTouched(Boolean(original))
        setPicked(false)
        setSubmitting(false)
        setError(null)
        // An opening is the open flag and the edited attachment. A new revision under the open
        // form (auto-save, a builder save) and query refreshes keep what the person typed.
    }, [open, editingBinding?.index, initialMode, canCreate, opensMissing])

    const selectValue = (value: string, byPerson: boolean, keepEnv = envTouched) => {
        choiceMade.current = true
        if (byPerson) setPicked(true)
        setSelected(value)
        setError(null)
        const next = readSecretChoice(value)
        if (keepEnv) return
        // A new secret has no name yet: the variable starts from the request, else empty, and
        // follows the name as it is typed. It must not keep the variable of an earlier pick.
        if (next.kind === "new") {
            setEnvVarState(suggestion())
            return
        }
        if (next.kind !== "shared" && next.kind !== "user") return
        // The variable follows the picked secret, a shared one or the person's own.
        const secret =
            next.kind === "shared"
                ? (next.namespace ? organizationSecrets : allProjectSecrets).find(
                      (candidate) => candidate.slug === next.slug,
                  )
                : ownSecrets.find((candidate) => candidate.id === next.secretId)
        setEnvVarState(
            preserveAgentSecretEnvOverride({
                current: envVar,
                touched: envTouched,
                requestEnv: request?.envVar,
                defaultEnvVar: secret?.defaultEnvVar,
                name: secret?.name || request?.name || "",
            }),
        )
    }

    // An attachment that takes each person's own value opens on this person's chosen secret.
    const editingOwn = Boolean(editingBinding && isUserSecretBinding(editingBinding.value))
    // Read only for such an attachment while the form is open: with no "user" item the read
    // sends nothing.
    const accountContext = useMemo(
        () => ({
            revisionId,
            agent: open && editingOwn ? {sandbox: {credentials: bindings}} : {},
        }),
        [bindings, revisionId, open, editingOwn],
    )
    const ownAccount = useItemAccount(
        accountContext,
        userItemKey("secret", editingOwn ? (editingBinding?.value.binding.name ?? "") : ""),
    )
    const ownChoiceId = editingOwn && ownAccount.account?.match ? ownAccount.account.secret_id : ""
    useEffect(() => {
        if (!open || !ownChoiceId || choiceMade.current) return
        if (ownSecrets.some((secret) => secret.id === ownChoiceId))
            selectValue(userSecretValue(ownChoiceId), false)
    }, [open, ownChoiceId, ownSecrets])

    // Opening choice, once the vault has loaded: the matching secret, else a new one when there
    // is nothing to pick from.
    useEffect(() => {
        if (!open || loading || !vaultFresh || choiceMade.current || editingOwn) return
        const match = matchRequestedSecret(projectSecrets, seedRequest)
        if (match?.slug) selectValue(sharedSecretValue(match.slug), false)
        else if (
            canCreate &&
            (opensMissing ||
                (projectSecrets.length === 0 &&
                    organizationSecrets.length === 0 &&
                    ownSecrets.length === 0))
        )
            selectValue(NEW_SECRET, false)
        else choiceMade.current = true
    }, [open, loading, vaultFresh, projectSecrets, organizationSecrets, ownSecrets, opensMissing])

    const choice = readSecretChoice(selected)
    const creating = choice.kind === "new"

    const trimmedEnv = envVar.trim()
    const duplicate = bindings.some(
        (candidate, index) =>
            index !== editingBinding?.index && candidate.binding.name === trimmedEnv,
    )
    const envInvalid = envVar.length > 0 && !ENV_NAME.test(envVar)
    const envError = envInvalid ? "invalid" : duplicate ? "duplicate" : null
    const envOk = !!trimmedEnv && !envError

    const workflowId = useAtomValue(workflowMolecule.selectors.workflowId(revisionId)) ?? ""
    const {choose: storeChoice} = useAccountChoice(workflowId, userItemKey("secret", trimmedEnv))

    /** Saves the agent with one attachment. `saved` is a secret this submit just made. */
    const attach = async (
        secret: AgentSecretBinding["secret"],
        saved?: SavedSecret,
    ): Promise<boolean> => {
        const credential: AgentSecretBinding = {secret, binding: {type: "env", name: trimmedEnv}}
        try {
            const result = await commitBinding({
                baseRevisionId: revisionId,
                credential,
                editIndex: editingBinding?.index,
            })
            onAttached?.({credential, revisionId: result.revisionId})
            return true
        } catch (cause) {
            const reason =
                cause instanceof Error
                    ? cause.message
                    : t("entityUi.secretAttachment.couldNotAttach")
            setError(saved ? t("entityUi.secretAttachment.savedNotAttached", {reason}) : reason)
            return false
        }
    }

    /** "Only me": the run reads the value through the choice, so the choice is stored first. */
    const attachOwn = async (secretId: string | undefined, saved?: SavedSecret) => {
        const stored = secretId ? await storeChoice({secretId}) : false
        if (stored !== true) {
            setError(ACCOUNT_COPY.choiceFailed)
            return false
        }
        return attach({account_source: "user"}, saved)
    }

    const createController = useSecretForm({
        open: open && creating,
        initialName: seedRequest?.name,
        initialDefaultEnvVar: seedRequest?.envVar,
        ownerKind: owner === "user" ? "user" : undefined,
    })

    const canSubmit =
        !disabled &&
        !agentDirty &&
        envOk &&
        !submitting &&
        (creating
            ? !!createController.name.trim() &&
              !!createController.textValue.trim() &&
              !createController.okDisabled
            : choice.kind !== "none" &&
              // A secret this form just saved can be attached before the check reads it again.
              !(setupReason && !createdSecret && selected === originalValue))

    const submit = async (): Promise<boolean> => {
        if (!canSubmit) return false
        setSubmitting(true)
        setError(null)
        try {
            if (choice.kind === "shared")
                return await attach({
                    slug: choice.slug,
                    ...(choice.namespace ? {namespace: choice.namespace} : {}),
                })
            if (choice.kind === "user") return await attachOwn(choice.secretId)
            if (choice.kind !== "new") return false
            const saved = await createController.submit()
            if (!saved) return false
            // From here a retry attaches the saved secret: it stays picked, and the form stays
            // dirty so its Save can retry.
            setPicked(true)
            // The variable was chosen with the new secret; the pick below must not replace it.
            setEnvTouched(true)
            if (owner === "user") {
                if (saved.id) selectValue(userSecretValue(saved.id), false, true)
                return await attachOwn(saved.id, saved)
            }
            setCreatedSecret(saved)
            // Other agents can name the same secret; their checks read again.
            void invalidateAgentRequirements()
            selectValue(sharedSecretValue(saved.slug), false, true)
            return await attach({slug: saved.slug}, saved)
        } finally {
            setSubmitting(false)
        }
    }

    const formDirty =
        picked ||
        (envTouched && envVar !== initialEnv) ||
        (creating && Boolean(createController.name.trim() || createController.textValue.trim()))

    // With nothing cached to pick from, the opening choice is most likely a new secret.
    const guessCreating = canCreate && entries.length === 0
    const skeleton =
        open && !choiceMade.current && !editingOwn && (loading || !vaultFresh)
            ? {
                  creating: guessCreating,
                  owner: guessCreating && (owners?.length ?? 0) > 1,
                  newSecret: canCreate,
              }
            : null

    return {
        setup:
            setupReason && originalSlug && original
                ? {
                      reason: setupReason,
                      name: originalSlug,
                      envVar: original.binding.name,
                      askRole: requirement?.fix?.ask?.role,
                  }
                : null,
        entries,
        loading,
        skeleton,
        selected,
        choice,
        select: (value) => selectValue(value, true),
        canCreate,
        envVar,
        setEnvVar: (next) => {
            setEnvTouched(true)
            setEnvVarState(next)
            setError(null)
        },
        envError,
        owners: creating && (owners?.length ?? 0) > 1 ? owners : undefined,
        owner,
        setOwner,
        createController,
        onNewSecretName: (name) => {
            if (!envTouched) setEnvVarState(suggestion({name}))
        },
        error,
        dirty: formDirty,
        canSubmit,
        submitting: submitting || createController.saving,
        submitLabel: editingBinding
            ? t("entityUi.secretAttachment.save")
            : creating
              ? t("entityUi.secretAttachment.saveAndAttach")
              : t("entityUi.secretAttachment.attach"),
        submit,
    }
}
