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
    personalSecretsQueryAtom,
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
    type AgentRequirementItem,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import accountsCatalog from "@agenta/i18n/catalogs/entityUi.accounts"
import secretAttachmentCatalog from "@agenta/i18n/catalogs/entityUi.secretAttachment"
import settingsSecretsCatalog from "@agenta/i18n/catalogs/settings.secrets"
import type {OwnerKind} from "@agenta/shared/types"
import {firstReadFailed} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"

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
import {credentialsErrorText} from "../credentialsErrorText"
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
    /** The level its chip names. */
    ownerKind: OwnerKind
}

/** Why the last submit saved no attachment. */
export type SecretAttachFailure =
    /** The new secret is not in the vault. */
    | {kind: "create"}
    /** `saved`: this submit put a new secret in the vault, and a retry attaches that one. */
    | {kind: "attach"; reason: string; saved: boolean}

/** "field-error": a field says what is wrong, so the host adds nothing. */
export type SecretAttachOutcome = "attached" | "failed" | "field-error"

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

/** The list could not load: nothing of it ("all"), or only the person's own secrets ("own"). */
export interface SecretListFailure {
    missing: "all" | "own"
    retrying: boolean
    onRetry: () => void
}

/** Why the edited attachment gives the agent nothing, for the notice at the top of the form. */
export interface SecretSetup {
    reason: "missing" | "not_shared"
    name: string
    envVar: string
    requirement: AgentRequirementItem
}

export interface SecretAttachForm {
    /** Set while the attachment names a secret the project cannot use. */
    setup: SecretSetup | null
    entries: SecretListEntry[]
    loading: boolean
    listFailure: SecretListFailure | null
    /** The opening choice waits for the vault: a skeleton stands for the form. */
    opening: boolean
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
    failure: SecretAttachFailure | null
    /** The person changed something since the form opened. */
    dirty: boolean
    /** What the form still needs, or null. The agent's own unsaved change is not named here. */
    missing: string | null
    canSubmit: boolean
    submitting: boolean
    submitLabel: string
    /** Attach, after saving a new secret first. */
    submit: () => Promise<SecretAttachOutcome>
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
    const t = useT(secretAttachmentCatalog, accountsCatalog, commonCatalog, settingsSecretsCatalog)
    const {namedSecrets, loading, loadFailed, fetching, mutate: refetchVault} = useVaultSecret()
    const access = useAtomValue(personalAccountsAccessAtom)
    const ownRows = useAtomValue(personalNamedSecretsAtom)
    const ownQuery = useAtomValue(personalSecretsQueryAtom)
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
    const [failure, setFailure] = useState<SecretAttachFailure | null>(null)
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
        setFailure(null)
        // An opening is the open flag and the edited attachment. A new revision under the open
        // form (auto-save, a builder save) and query refreshes keep what the person typed.
    }, [open, editingBinding?.index, initialMode, canCreate, opensMissing])

    const selectValue = (value: string, byPerson: boolean, keepEnv = envTouched) => {
        choiceMade.current = true
        if (byPerson) setPicked(true)
        setSelected(value)
        setFailure(null)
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
        if (!open || loading || loadFailed || !vaultFresh || choiceMade.current || editingOwn)
            return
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
    }, [
        open,
        loading,
        loadFailed,
        vaultFresh,
        projectSecrets,
        organizationSecrets,
        ownSecrets,
        opensMissing,
    ])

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
        saved = false,
    ): Promise<SecretAttachOutcome> => {
        const credential: AgentSecretBinding = {secret, binding: {type: "env", name: trimmedEnv}}
        try {
            const result = await commitBinding({
                baseRevisionId: revisionId,
                credential,
                editIndex: editingBinding?.index,
            })
            onAttached?.({credential, revisionId: result.revisionId})
            return "attached"
        } catch (cause) {
            const reason = credentialsErrorText(cause) ?? t("entityUi.accounts.notSaved")
            setFailure({kind: "attach", reason, saved})
            return "failed"
        }
    }

    /** "Only me": the run reads the value through the choice, so the choice is stored first. */
    const attachOwn = async (secretId: string | undefined, saved = false) => {
        const stored = secretId ? await storeChoice({secretId}) : false
        if (stored !== true) {
            const reason = t("entityUi.accounts.choiceFailed")
            setFailure({kind: "attach", reason, saved})
            return "failed"
        }
        return attach({account_source: "user"}, saved)
    }

    const createController = useSecretForm({
        open: open && creating,
        initialName: seedRequest?.name,
        initialDefaultEnvVar: seedRequest?.envVar,
        ownerKind: owner === "user" ? "user" : undefined,
    })

    const missingReason = (): string | null => {
        if (loadFailed) return t("settings.secrets.loadFailed")
        if (creating && createController.blocked !== null) return createController.blocked
        // The saved secret is the one the project cannot use. One this form just saved can be
        // attached before the check reads it again.
        const unusable = setupReason && !createdSecret && selected === originalValue
        if (choice.kind === "none" || unusable) return t("entityUi.secretAttachment.selectSecret")
        if (envError === "invalid") return t("entityUi.secretAttachment.envInvalid")
        if (envError === "duplicate") return t("entityUi.secretAttachment.alreadyAttached")
        return envOk ? null : t("entityUi.secretAttachment.missingVariable")
    }
    const missing = missingReason()
    const canSubmit = !disabled && !agentDirty && !submitting && missing === null

    const submit = async (): Promise<SecretAttachOutcome> => {
        if (!canSubmit) return "failed"
        setSubmitting(true)
        try {
            if (choice.kind === "shared")
                return await attach({
                    slug: choice.slug,
                    ...(choice.namespace ? {namespace: choice.namespace} : {}),
                })
            if (choice.kind === "user") return await attachOwn(choice.secretId)
            if (choice.kind !== "new") return "failed"
            const result = await createController.submit()
            if (result.kind === "slug-taken") {
                setFailure(null)
                return "field-error"
            }
            if (result.kind === "failed") {
                setFailure({kind: "create"})
                return "failed"
            }
            const saved = result.secret
            // From here a retry attaches the saved secret: it stays picked, and the form stays
            // dirty so its Save can retry.
            setPicked(true)
            // The variable was chosen with the new secret; the pick below must not replace it.
            setEnvTouched(true)
            if (owner === "user") {
                if (saved.id) selectValue(userSecretValue(saved.id), false, true)
                return await attachOwn(saved.id, true)
            }
            setCreatedSecret(saved)
            // Other agents can name the same secret; their checks read again.
            void invalidateAgentRequirements()
            selectValue(sharedSecretValue(saved.slug), false, true)
            return await attach({slug: saved.slug}, true)
        } finally {
            setSubmitting(false)
        }
    }

    const formDirty =
        picked || (envTouched && envVar !== initialEnv) || (creating && createController.dirty)

    const opening =
        open && !loadFailed && !choiceMade.current && !editingOwn && (loading || !vaultFresh)

    const listFailure = (): SecretListFailure | null => {
        if (loadFailed)
            return {missing: "all", retrying: fetching, onRetry: () => void refetchVault()}
        // With no right to own secrets the read is refused, which is not a failure.
        if (access === "error" || (access === "loading" && firstReadFailed(ownQuery)))
            return {
                missing: "own",
                retrying: ownQuery.isFetching,
                onRetry: () => void ownQuery.refetch(),
            }
        return null
    }

    return {
        setup:
            requirement && setupReason && originalSlug && original
                ? {
                      reason: setupReason,
                      name: originalSlug,
                      envVar: original.binding.name,
                      requirement,
                  }
                : null,
        entries,
        loading,
        listFailure: listFailure(),
        opening,
        selected,
        choice,
        select: (value) => selectValue(value, true),
        canCreate,
        envVar,
        setEnvVar: (next) => {
            setEnvTouched(true)
            setEnvVarState(next)
            setFailure(null)
        },
        envError,
        owners: creating && (owners?.length ?? 0) > 1 ? owners : undefined,
        owner,
        setOwner,
        createController,
        onNewSecretName: (name) => {
            if (!envTouched) setEnvVarState(suggestion({name}))
        },
        failure,
        dirty: formDirty,
        missing,
        canSubmit,
        submitting: submitting || createController.saving,
        submitLabel: editingBinding
            ? t("common.save")
            : creating
              ? t("entityUi.secretAttachment.saveAndAttach")
              : t("entityUi.secretAttachment.attach"),
        submit,
    }
}
