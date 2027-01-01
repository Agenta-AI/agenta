/**
 * The form of one provider connection: Name, the credential, "Who can use it" where the host
 * offers it, Active models, Harnesses. The host draws Cancel and Save from `onSaveStateChange`.
 *
 * The key check runs by itself: on a paste, a moment after the last keystroke, on a blur after an
 * edit, when a saved connection opens (with the stored key, which the browser never sends), and on
 * "Check again" or "Update". "Stop" or a new edit drops the running check. The models show after
 * the check passes, and at once for a saved connection.
 */
import {useCallback, useEffect, useId, useMemo, useRef, useState} from "react"

import {
    buildModelOptions,
    connectionPolicyForSave,
    credentialFieldsForKind,
    credentialValuesFor,
    DEFAULT_ENDPOINT_PROTOCOL,
    defaultNamePreview,
    doneState,
    endpointProtocolFieldForKind,
    harnessSupportsProviderKind,
    hasRequiredCredential,
    initialEndpointProtocol,
    modelDisplayOrder,
    nextConnectionName,
    probeRequestFor,
    providerModelCatalog,
    providerTitleForKind,
    saveProviderConnectionAtom,
    secretKindForProviderKind,
    SecretKind,
    storedCredentialFields,
    type CredentialValues,
    type LlmEndpointProtocol,
    type OrganizationSecretProjects,
    type ProbeProviderResponse,
    type ProviderConnection,
} from "@agenta/entities/secret"
import {harnessCapabilitiesAtomFamily} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"
import {projectIdAtom} from "@agenta/shared/state"
import {
    Banner,
    GroupLabel,
    PASSWORD_MANAGER_OPT_OUT,
    ScopeChip,
    ScopeSwitch,
    Segmented,
} from "@agenta/ui/composed"
import {HeightCollapse} from "@agenta/ui/layout"
import {usePaneToast} from "@agenta/ui/pane"
import {Field, Input} from "@agenta/ui/ui"
import type {ViewSaveResult} from "@agenta/ui/view-stack"
import {useAtomValue, useSetAtom} from "jotai"

import {harnessMetaFor, selectableHarnesses} from "../DrillInView/SchemaControls/harnessMeta"

import ActiveModelsSection, {type ModelListStatus} from "./ActiveModelsSection"
import {DEFAULT_AWS_REGION} from "./AwsRegionSelect"
import {CredentialField, isSecretField} from "./CredentialField"
import HarnessesSection, {type HarnessChoice} from "./HarnessesSection"
import {KeyCheckLine} from "./KeyCheckLine"
import OrganizationProjectsSection, {
    type OrganizationConnectionScope,
} from "./OrganizationProjectsSection"
import {manualModelPlaceholder} from "./providerCardText"
import {providerDisplayTitle, translateProtocolField} from "./providerFieldText"
import {saveBlocked} from "./saveGate"
import {useKeyCheck, type KeyCheckRequest} from "./useKeyCheck"
import {
    organizationSavedToast,
    organizationSaveError,
    sameProjects,
} from "./useOrganizationProjectsDraft"
import {DEFAULT_KEY_HARNESS as DEFAULT_HARNESS} from "./useSaveProviderKey"

/** The capability map is global; the key only records which surface asked for it. */
const HARNESS_CATALOG_KEY = "agenta:settings:ai-providers"

/** How long the form waits after the last keystroke before it checks by itself. */
const SETTLE_MS = 800

/** What the host needs from the form to draw Cancel and Save for it. */
export interface ProviderCardSaveState {
    /** Why Save cannot run, or null. */
    blocked: string | null
    /** The form differs from what it opened with. */
    dirty: boolean
    /** Saves the connection. "stay": the form shows why the organization refused it. */
    submit: () => Promise<ViewSaveResult>
}

export interface ProviderConnectionCardProps {
    /** The vault provider kind this card configures. */
    kind: string
    /** The saved connection being edited, or null for a new one. */
    connection?: ProviderConnection | null
    /** Every connection in the project — the default-name preview reads them. */
    connections: ProviderConnection[]
    /** Called after a successful save, so the host can refetch and close. */
    onSaved: (savedConnectionId?: string) => void
    /** Publishes the save wiring so the host can draw Cancel and Save outside the form. */
    onSaveStateChange?: (state: ProviderCardSaveState) => void
    /**
     * Set for an organization connection: it saves to the organization and ends with
     * "Projects that can use it". Read-only for a
     * member, for whom the form checks the stored key as saved.
     */
    organization?: OrganizationConnectionScope
    /**
     * A new connection in Settings, for someone who may manage the organization's connections:
     * "Who can use it" after the credential, the project (the default) or the organization.
     * Choosing the organization saves as `organization` would.
     */
    ownerChoice?: ProviderOwnerChoice
}

/** The two owners a new Settings connection can have. */
export interface ProviderOwnerChoice {
    /** The organization's scope, as the organization's own connections get it. */
    organization: OrganizationConnectionScope
    /** The organization's connections, for the default-name preview. */
    connections: ProviderConnection[]
    /** The owner chosen when the card opens; absent, the project (the narrower one). */
    defaultOwner?: ProviderOwner
}

/** A provider key is never personal: the project's or the organization's. */
type ProviderOwner = "project" | "organization"
const PROVIDER_OWNERS: readonly ProviderOwner[] = ["project", "organization"]

/** Who a saved organization connection reaches, or null for a project connection. */
const savedProjectsOf = (
    connection: ProviderConnection | null | undefined,
): OrganizationSecretProjects | null =>
    connection?.availability
        ? {
              availability: connection.availability,
              projectIds: connection.selectedProjectIds ?? [],
          }
        : null

const ALL_PROJECTS: OrganizationSecretProjects = {availability: "all_projects", projectIds: []}

const ProviderConnectionCard = ({
    kind,
    connection,
    connections,
    onSaved,
    onSaveStateChange,
    organization: organizationScope,
    ownerChoice: ownerChoiceProp,
}: ProviderConnectionCardProps) => {
    const t = useT(providerConnectionCatalog, providerKeyFormCatalog)
    // Only a new connection asks; a saved one keeps its owner.
    const ownerChoice = connection ? undefined : ownerChoiceProp
    const [owner, setOwner] = useState<ProviderOwner>(ownerChoice?.defaultOwner ?? "project")
    const organization =
        ownerChoice && owner === "organization" ? ownerChoice.organization : organizationScope
    const readOnly = !!organization?.readOnly
    const projectId = useAtomValue(projectIdAtom)
    const capabilities = useAtomValue(harnessCapabilitiesAtomFamily(HARNESS_CATALOG_KEY))
    const saveConnection = useSetAtom(saveProviderConnectionAtom)
    const keyCheck = useKeyCheck()

    const fields = useMemo(() => credentialFieldsForKind(kind), [kind])
    const title = providerTitleForKind(kind)
    // Shown in the active language; the default connection name keeps `title`, since it is saved.
    const displayTitle = providerDisplayTitle(kind, title)
    // Mid-sentence name: the OpenAI-compatible kind takes an article ("reach the … endpoint").
    const sentenceTitle =
        kind === "custom" ? t("entityUi.providerKeyForm.theCustomEndpoint") : displayTitle
    const toast = usePaneToast()
    const isStandard = secretKindForProviderKind(kind) === SecretKind.ProviderKey
    const takesBaseUrl = fields.some((field) => field.key === "apiBaseUrl")

    const storedCredential = useMemo<CredentialValues>(
        () =>
            connection
                ? credentialValuesFor(connection)
                : Object.fromEntries(
                      fields.map((field) => [
                          field.key,
                          field.key === "region" ? DEFAULT_AWS_REGION : "",
                      ]),
                  ),
        [connection, fields],
    )

    const [credential, setCredential] = useState<CredentialValues>(storedCredential)
    // `null` is "not typed": the field shows the default name, and a save stores it.
    const [name, setName] = useState<string | null>(connection?.name ?? null)
    // Why the organization refused the save; another failure is the host's toast.
    const [refusal, setRefusal] = useState<string | null>(null)
    const [manualModels, setManualModels] = useState<string[]>([])
    // `null` means "not chosen yet" — the defaults apply until the user touches the list.
    const [checkedModels, setCheckedModels] = useState<string[] | null>(connection?.models ?? null)
    const [harnesses, setHarnesses] = useState<string[] | null>(connection?.harnesses ?? null)
    // Only the kinds that declare one carry it. `null` is "this record declares none", which a
    // save leaves alone: a new connection declares the default, an existing one declares what it
    // already did, and nothing but the control itself turns silence into a declaration.
    const protocolField = useMemo(() => endpointProtocolFieldForKind(kind), [kind])
    const [protocol, setProtocol] = useState<LlmEndpointProtocol | null>(
        initialEndpointProtocol(connection),
    )
    // A new organization connection starts with every project.
    const savedProjects = useMemo(() => savedProjectsOf(connection), [connection])
    const [projects, setProjects] = useState<OrganizationSecretProjects>(
        savedProjects ?? ALL_PROJECTS,
    )

    // What the form opened with, to tell the host whether it has edits.
    const snapshot = JSON.stringify({
        credential,
        name,
        manualModels,
        checkedModels,
        harnesses,
        protocol,
        owner,
        projects,
    })
    const openedWith = useRef(snapshot)

    // The saved connection the list was last fetched for, when it opened.
    const refreshedFor = useRef<string | null>(null)

    // The hosts key the card by the connection id, so another connection mounts a new card.
    const dirty = !readOnly && snapshot !== openedWith.current

    // A saved write-only record returns no values, so its secret fields arrive empty every time.
    // They still count as filled — otherwise editing only the model list would demand the key again.
    const storedFields = useMemo(() => storedCredentialFields(connection), [connection])
    const credentialFilled = hasRequiredCredential(kind, credential, storedFields)
    /** A saved connection whose credential fields hold what it opened with. */
    const unchangedFromStored = useCallback(
        (values: CredentialValues) =>
            !!connection &&
            fields.every(
                (field) => (values[field.key] ?? "") === (storedCredential[field.key] ?? ""),
            ),
        [connection, fields, storedCredential],
    )
    const storedCredentialUnchanged = unchangedFromStored(credential)

    const readyToCheck = useCallback(
        (values: CredentialValues) => hasRequiredCredential(kind, values, storedFields),
        [kind, storedFields],
    )

    // A member checks the organization connection exactly as saved: any field sent would be an
    // edit, which only an owner or admin may make.
    const requestFor = useCallback(
        (values: CredentialValues): KeyCheckRequest => {
            const request =
                readOnly && connection
                    ? {kind: undefined, provider: {}, secret_id: connection.id}
                    : probeRequestFor(kind, values, connection)
            return organization && request.secret_id
                ? {...request, secretScope: "organization"}
                : request
        },
        [readOnly, connection, kind, organization],
    )
    // A member's check of the stored organization row runs through the current project, so only
    // where the project may use it. An owner or admin reads the row from any project, and a
    // typed key is checked on its own.
    const testableFor = (request: KeyCheckRequest) =>
        !request.secretScope ||
        !readOnly ||
        connection?.availability !== "selected_projects" ||
        (!!projectId && (connection.selectedProjectIds ?? []).includes(projectId))

    // "key": an edited credential is checked, and the line under the field follows it.
    // "refresh": a saved connection's stored credential fetches the list again, and the line
    // under the list follows it.
    const [checkMode, setCheckMode] = useState<"key" | "refresh">("key")
    // The last answer that listed models. "Update" keeps the form on it until a new list arrives.
    const [listed, setListed] = useState<ProbeProviderResponse | null>(null)
    const runCheck = (
        values: CredentialValues,
        mode: "key" | "refresh" = unchangedFromStored(values) ? "refresh" : "key",
    ) => {
        const request = requestFor(values)
        if (!testableFor(request)) return
        setCheckMode(mode)
        setRefusal(null)
        if (mode === "key") setListed(null)
        void keyCheck.check(request, {force: true}).then((answer) => {
            if (answer?.phase === "done" && answer.result.discovery.status === "fetched")
                setListed(answer.result)
        })
    }

    /**
     * Starts the check by itself when the credential is complete and changed since the last
     * check. A paste always checks.
     */
    const autoCheck = (values: CredentialValues, pasted = false) => {
        if (readOnly || !keyCheck.ready) return
        if (!readyToCheck(values)) return
        // A saved connection with nothing edited refreshes when it opens and on "Update" only.
        if (unchangedFromStored(values)) return
        // A blur with the credential of the last check, as a press on "Update" gives, is no new check.
        if (!pasted && keyCheck.covers(requestFor(values))) return
        runCheck(values)
    }

    // The refresh belongs to this mounted card. An unmount (React's StrictMode replay, a view that
    // hides and shows again) aborts the running check, so the next mount must start it again;
    // otherwise "Updating the list…" waits on an answer that is ignored.
    useEffect(
        () => () => {
            refreshedFor.current = null
        },
        [],
    )

    // A saved connection fetches its list again when it opens, with the stored key.
    useEffect(() => {
        if (!connection || !keyCheck.ready || refreshedFor.current === connection.id) return
        if (!connection.hasStoredCredential && !readyToCheck(storedCredential)) return
        refreshedFor.current = connection.id
        runCheck(storedCredential)
        // Once per opened connection; the request reads the form as it opened.
    }, [connection, keyCheck.ready])

    const checkState = keyCheck.state
    const answered = checkState.phase === "done" ? checkState.result : null
    const keyRejected = answered?.credential.status === "invalid"
    const probe =
        keyRejected || answered?.discovery.status === "fetched" ? answered : (listed ?? answered)
    const checking = checkState.phase === "checking"
    const checkFailed = checkState.phase === "failed"
    const credentialStatus = probe?.credential.status ?? null
    const discovered = probe?.discovery.status === "fetched"
    // A key that works, or one Agenta cannot prove: the models come next.
    const passed = credentialStatus === "valid" || credentialStatus === "unknown"

    // Standard providers name a family the harness catalog knows; the credential-set kinds carry
    // whatever the endpoint serves, so their list comes from discovery and manual entry alone.
    const catalog = useMemo(
        () => providerModelCatalog(capabilities, isStandard ? kind : ""),
        [capabilities, isStandard, kind],
    )

    const available = useMemo(
        () => (discovered ? (probe?.discovery.models ?? []) : catalog.models),
        [discovered, probe, catalog.models],
    )

    const availableNames = useMemo(
        () => ({...(connection?.modelNames ?? {}), ...(probe?.discovery.model_names ?? {})}),
        [connection?.modelNames, probe?.discovery.model_names],
    )

    const effectiveChecked = useMemo(() => {
        if (checkedModels) return checkedModels
        // Untouched: Agenta's defaults, narrowed to what a live fetch actually offered.
        return discovered
            ? catalog.defaults.filter((id) => available.includes(id))
            : catalog.defaults
    }, [checkedModels, catalog.defaults, discovered, available])

    // Fixed for as long as the fetch is: the saved selection and Agenta's defaults lead, the rest
    // follow in provider order. Deliberately not derived from `effectiveChecked` — re-sorting on
    // every tick would move the next row out from under the cursor.
    const modelOrder = useMemo(
        () =>
            modelDisplayOrder({
                available,
                prioritized: [...catalog.defaults, ...(connection?.models ?? [])],
                manual: manualModels,
            }),
        [available, catalog.defaults, connection?.models, manualModels],
    )

    const modelOptions = useMemo(
        () =>
            buildModelOptions({
                available,
                checked: effectiveChecked,
                manual: manualModels,
                defaults: catalog.defaults,
                discovered,
                order: modelOrder,
                names: availableNames,
            }),
        [
            available,
            effectiveChecked,
            manualModels,
            catalog.defaults,
            discovered,
            modelOrder,
            availableNames,
        ],
    )

    const harnessChoices = useMemo<HarnessChoice[]>(
        () =>
            selectableHarnesses(Object.keys(capabilities ?? {})).map((id) => ({
                id,
                label: harnessMetaFor(id).label,
                supported: harnessSupportsProviderKind(capabilities, id, kind, protocol),
            })),
        [capabilities, kind, protocol],
    )

    // Null when no harness declares this deployment: the card checks nothing, and the save leaves
    // the policy out rather than storing "no harness may use this". Bedrock has no default either:
    // Claude Code is its main harness, and Pi reaches it only through the LLM gateway.
    const defaultHarness = useMemo(
        () =>
            kind !== "bedrock" &&
            harnessChoices.find((choice) => choice.id === DEFAULT_HARNESS)?.supported
                ? DEFAULT_HARNESS
                : null,
        [harnessChoices, kind],
    )

    const effectiveHarnesses = useMemo(
        () => harnesses ?? (defaultHarness ? [defaultHarness] : []),
        [harnesses, defaultHarness],
    )

    const showModels = passed || !!connection
    // A form with several credential fields shows its harnesses from the start.
    const showHarnesses = !readOnly && (showModels || !isStandard)

    const done = doneState({
        credentialFilled,
        status: credentialStatus,
        storedCredentialUnchanged,
        transportFailed: checkFailed,
    })

    // What an empty name would become. A connection being edited keeps its own name out of the
    // count, so the preview never names it after itself.
    const previewPool =
        ownerChoice && owner === "organization" ? ownerChoice.connections : connections
    const otherConnections = previewPool.filter((candidate) => candidate.id !== connection?.id)
    // No owner in the name: the Owner field and the group already say whose it is.
    const namePreview = organization
        ? nextConnectionName(
              title,
              otherConnections.map((candidate) => candidate.name),
          )
        : defaultNamePreview(kind, otherConnections)
    const nameValue = name ?? namePreview
    const checkedCount = modelOptions.filter((option) => option.checked).length

    const blocked = saveBlocked({
        done,
        credentialFilled,
        keyOnly: isStandard,
        checking: checking && checkMode === "key",
        name: nameValue,
        models: {total: modelOptions.length, checked: checkedCount},
        savedChoiceKept: !!connection && checkedModels === (connection.models ?? null),
    })

    // The form checks by itself a moment after the last keystroke, even when the focus stays in
    // the field.
    const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => clearTimeout(settleTimer.current ?? undefined), [])

    const setField = (key: string, value: string, pasted = false) => {
        const next = {...credential, [key]: value}
        setCredential(next)
        // The last answer belonged to the previous credential; keep it and Save would store an
        // untested key under a stale "works".
        keyCheck.drop()
        setListed(null)
        clearTimeout(settleTimer.current ?? undefined)
        if (pasted) autoCheck(next, true)
        else settleTimer.current = setTimeout(() => autoCheck(next), SETTLE_MS)
    }

    // A harness the new protocol cannot reach leaves the saved list rather than staying in it as
    // policy no run can honour. Only the chosen set is pruned; an untouched card has chosen none.
    const changeProtocol = (next: LlmEndpointProtocol) => {
        setProtocol(next)
        setHarnesses(
            (previous) =>
                previous?.filter((id) =>
                    harnessSupportsProviderKind(capabilities, id, kind, next),
                ) ?? null,
        )
    }

    const toggleModel = (id: string, checked: boolean) =>
        setCheckedModels(
            checked
                ? [...effectiveChecked.filter((model) => model !== id), id]
                : effectiveChecked.filter((model) => model !== id),
        )

    const onSave = async (): Promise<ViewSaveResult> => {
        setRefusal(null)
        const draft = {
            kind,
            name: nameValue.trim(),
            credential,
            // Omitted for a record that declares no protocol, which keeps it undeclared:
            // sending the control's displayed default would narrow a gateway nobody
            // described, and an Anthropic-compatible one would lose every Claude Code row.
            ...(protocolField && protocol ? {protocol} : {}),
            modelNames: Object.fromEntries(
                modelOptions.flatMap((option) =>
                    option.checked && option.name ? [[option.id, option.name]] : [],
                ),
            ),
            ...connectionPolicyForSave({
                checkedModels,
                modelIds: modelOptions
                    .filter((option) => option.checked)
                    .map((option) => option.id),
                harnesses,
                defaultHarness,
            }),
        }
        const savedName = nameValue.trim() || namePreview
        try {
            const savedConnectionId = await saveConnection({
                draft,
                fallbackName: namePreview,
                connectionId: connection?.id,
                ...(organization
                    ? {
                          organization: {
                              projects,
                              projectsChanged:
                                  !savedProjects || !sameProjects(savedProjects, projects),
                          },
                      }
                    : {}),
            })
            if (organization)
                toast.show({kind: "success", text: organizationSavedToast(savedName, projects)})
            onSaved(savedConnectionId ?? undefined)
            return true
        } catch (error) {
            const refused = organization
                ? organizationSaveError(error, organization.name, savedName)
                : null
            setRefusal(refused)
            return refused ? "stay" : false
        }
    }

    // The host draws Save, so the card hands it a stable submit and the flags behind it.
    const saveRef = useRef(onSave)
    saveRef.current = onSave
    const submit = useCallback(() => saveRef.current(), [])

    useEffect(() => {
        onSaveStateChange?.({blocked, dirty, submit})
    }, [onSaveStateChange, blocked, dirty, submit])

    // The status line explains a rejected key; the rejected fields point to it.
    const statusId = useId()

    // A refresh with the stored key that did not come back: the saved list stays.
    const notRefreshed =
        checkMode === "refresh" &&
        (checkFailed || (!keyRejected && answered?.discovery.status === "failed"))
    const listStatus: ModelListStatus =
        checking && checkMode === "refresh"
            ? {kind: "updating"}
            : notRefreshed
              ? {
                    kind: "unreachable",
                    note: t("entityUi.providerKeyForm.unreachable", {provider: sentenceTitle}),
                }
              : discovered && probe?.fetched_at
                ? {kind: "fetched", at: probe.fetched_at}
                : {kind: "none"}

    const lockedReason = readOnly ? t("entityUi.providerConnection.organizationLocked") : undefined
    const protocolText = protocolField ? translateProtocolField(protocolField) : null
    const firstSecretField = fields.find(isSecretField)?.key
    // The first required field takes the focus: the base URL where the key is optional.
    const focusField =
        kind === "custom"
            ? (fields.find((field) => field.key === "apiBaseUrl")?.key ?? firstSecretField)
            : firstSecretField

    return (
        <>
            {refusal ? <Banner tone="destructive">{refusal}</Banner> : null}
            <div className="flex flex-col gap-3">
                {/* A member cannot rename an organization connection, so the field is not offered. */}
                {readOnly ? (
                    <span className="flex">
                        <ScopeChip value="organization" tooltip={lockedReason} />
                    </span>
                ) : (
                    <Field label={t("entityUi.providerKeyForm.name")}>
                        <Input
                            autoComplete="off"
                            {...PASSWORD_MANAGER_OPT_OUT}
                            value={nameValue}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                )}

                {fields.map((field) => (
                    <CredentialField
                        key={field.key}
                        field={field}
                        kind={kind}
                        title={displayTitle}
                        isStandard={isStandard}
                        value={credential[field.key] ?? ""}
                        openedWith={storedCredential[field.key] ?? ""}
                        onChange={(next, pasted) => setField(field.key, next, pasted)}
                        onSettled={() => {
                            clearTimeout(settleTimer.current ?? undefined)
                            autoCheck(credential)
                        }}
                        stored={storedFields.includes(field.key)}
                        keyPreview={connection?.keyPreview}
                        rejectedBy={keyRejected && isSecretField(field) ? statusId : undefined}
                        disabled={readOnly}
                        autoFocus={!connection && field.key === focusField}
                    />
                ))}
            </div>

            {protocolText ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                    <GroupLabel tone="field">{protocolText.label}</GroupLabel>
                    <Segmented
                        aria-label={protocolText.label}
                        block
                        size="compact"
                        className="shadow-none in-data-[part-size=phone]:h-[var(--phone-field)]"
                        disabled={readOnly}
                        options={protocolText.options}
                        // An undeclared record shows the default without having declared it;
                        // pressing an option is what makes the statement.
                        value={protocol ?? DEFAULT_ENDPOINT_PROTOCOL}
                        onChange={(next) => changeProtocol(next as LlmEndpointProtocol)}
                    />
                </div>
            ) : null}

            <KeyCheckLine
                state={
                    // A new key that passed keeps its line while the list updates.
                    checkMode === "refresh" && listed && !storedCredentialUnchanged && !keyRejected
                        ? {phase: "done", signature: "", result: listed}
                        : checkState
                }
                mode={storedCredentialUnchanged ? "refresh" : "key"}
                onStop={keyCheck.stop}
                kind={kind}
                title={displayTitle}
                sentenceTitle={sentenceTitle}
                takesBaseUrl={takesBaseUrl}
                keyTyped={Boolean((credential.apiKey ?? "").trim())}
                onCheckAgain={() => runCheck(credential)}
                textId={statusId}
            />

            {ownerChoice ? (
                <ScopeSwitch value={owner} levels={PROVIDER_OWNERS} onChange={setOwner} />
            ) : null}

            {/* Closed, it gives back the gap that the pane body puts around it. */}
            <HeightCollapse
                open={showModels}
                lazy
                fade
                className={showModels ? undefined : "-mt-4"}
            >
                <ActiveModelsSection
                    lockedReason={lockedReason}
                    options={modelOptions}
                    manualPlaceholder={manualModelPlaceholder(kind)}
                    onToggle={toggleModel}
                    onSelectAll={() => setCheckedModels(modelOptions.map((option) => option.id))}
                    onAddManual={(id) => {
                        setManualModels((previous) =>
                            previous.includes(id) ? previous : [...previous, id],
                        )
                        setCheckedModels([...effectiveChecked.filter((model) => model !== id), id])
                    }}
                    status={listStatus}
                    onRefresh={() => runCheck(credential, "refresh")}
                />
            </HeightCollapse>

            {showHarnesses ? (
                <HarnessesSection
                    choices={harnessChoices}
                    selected={effectiveHarnesses}
                    onToggle={(id, checked) =>
                        setHarnesses(
                            checked
                                ? [...effectiveHarnesses.filter((harness) => harness !== id), id]
                                : effectiveHarnesses.filter((harness) => harness !== id),
                        )
                    }
                />
            ) : null}

            {organization && !readOnly ? (
                <OrganizationProjectsSection
                    scope={organization}
                    value={projects}
                    onChange={setProjects}
                    saved={savedProjects}
                />
            ) : null}
        </>
    )
}

export default ProviderConnectionCard
