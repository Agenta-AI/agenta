/**
 * The connect step of an MCP server, as one form: the address checks itself once typing pauses, and
 * the sign-in the server turned out to want then shows under it.
 *
 * The consent window opens blank inside the press that asks for it and goes to the provider two
 * round trips later: WebKit refuses `window.open` once a promise has resolved. So everything that
 * can lead to consent opens it first and then starts the work.
 */
import {useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {
    connectionNameProblem,
    PROBE_RESPONSE_BODY_LIMIT,
    credentialBindingComplete,
    detectedAuthMode,
    hasUrlSecretPlaceholder,
    isBusy,
    MCP_URL_CREDENTIAL_BINDING,
    MCP_URL_SECRET_PLACEHOLDER,
    mcpChallengeScheme,
    DEFAULT_OAUTH_CLIENT_AUTH_METHOD,
    mcpDefaultCredentialBinding,
    needsOwnOauthApp,
    oauthConfigReady,
    urlMatchesCredentialBinding,
    urlSecretProblem,
    readMcpProbeResponse,
    type MCPAuthMode,
    type MCPCredentialBinding,
    type McpConnectJourney as McpConnectJourneyApi,
    type McpJourneyState,
    type McpReconnectTarget,
} from "@agenta/entities/mcpEndpoint"
import {customNamedSecretsAtom, vaultSecretsQueryAtom} from "@agenta/entities/secret"
import {createT, richText, useT, type CatalogKey} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import mcpJourneyCatalog from "@agenta/i18n/catalogs/entityUi.mcpJourney"
import {firstReadFailed} from "@agenta/shared/utils"
import {
    Banner,
    EmptyBlock,
    IconTile,
    InputAffix,
    ListGroup,
    ListGroupSkeleton,
    LoadErrorRow,
    ListRow,
} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {
    Button,
    cn,
    Field,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
    SkeletonBlock,
    Spinner,
} from "@agenta/ui/ui"
import {ViewStep} from "@agenta/ui/view-stack"
import {ArrowSquareOutIcon, CheckCircleIcon, KeyIcon, PlusIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {mcpSecretName} from "../secret/views/secretFormView"
import {consentPopupFeatures} from "../shared/consentPopupFeatures"
import {showPopupBlocked} from "../shared/popupBlocked"

import {
    AuthModeSelector,
    BasicCredentialHelper,
    CredentialBindingFields,
    OAuthAdvancedFields,
} from "./components"

// The helpers below run during render; they read the language when called.
const tNow = createT(mcpJourneyCatalog)
type JourneyKey = CatalogKey<typeof mcpJourneyCatalog>

const MONO = {code: (text: string) => <span className="font-mono">{text}</span>}

/** How long the address field waits after the last keystroke before it checks the address. */
const URL_CHECK_DELAY_MS = 700

/** The value of the select's last row, which opens the form and picks nothing. */
const CREATE_SECRET = "__create__"

/** The boxes that say why, which the refused fields point at. */
const URL_PROBLEM_ID = "mcp-url-problem"
const KEY_PROBLEM_ID = "mcp-key-problem"

/** What a failed check is told, by what the probe found rather than by what it returned. */
const FAILURE_HEADLINES: Record<string, JourneyKey> = {
    not_an_mcp_server: "entityUi.mcpJourney.notAnMcpServer",
    unsupported_transport: "entityUi.mcpJourney.unsupportedTransport",
}

const withStatus = (key: "keyRejected" | "refusedWithoutKey", status: number | null): string =>
    status ? tNow(`entityUi.mcpJourney.${key}Status`, {status}) : tNow(`entityUi.mcpJourney.${key}`)

/** The six screens the statuses render as. */
type Screen = "url" | "url_failed" | "oauth" | "api_key" | "no_auth" | "waiting"

/** The parts of the form in their order: what the address check showed, then the provider wait. */
const JOURNEY_STEPS = ["url", "checking", "url_failed", "form", "waiting"] as const
type JourneyStep = (typeof JOURNEY_STEPS)[number]

const SCREEN_FOR_AUTH_PATH: Record<MCPAuthMode, Screen> = {
    oauth: "oauth",
    api_key: "api_key",
    none: "no_auth",
}

const screenFor = (
    state: McpJourneyState,
    path: MCPAuthMode,
    consentRequested: boolean,
): Screen => {
    switch (state.status) {
        case "url_entry":
        case "checking_url":
            return "url"
        case "check_failed":
            return "url_failed"
        case "naming":
        case "create_failed":
            return SCREEN_FOR_AUTH_PATH[path]
        case "creating":
            // On the OAuth path the window is already open and waiting on us, so the screen
            // that explains an open window is the honest one from here.
            return path === "oauth" ? "waiting" : SCREEN_FOR_AUTH_PATH[path]
        case "discovering_scopes":
            // A reconnect enters HERE, with nobody having pressed anything. It shows what
            // it is about to do and waits for the press, because the window it ends at can
            // only be opened inside one.
            return consentRequested ? "waiting" : "oauth"
        case "choosing_scopes":
        case "awaiting_consent":
            return "waiting"
        case "scopes_failed":
        case "consent_cancelled":
        case "consent_failed":
            return "oauth"
        case "manual_auth":
        case "verify_failed":
            return path === "none" ? "no_auth" : "api_key"
        default:
            // `verifying` a key, `saving`, and `connected`, which draws nothing: success is the new row and
            // the sheet closes on it (decision 26). The wait is what is on screen for the
            // frame in between.
            return "waiting"
    }
}

/** The statuses in which a pre-opened consent window is still wanted. */
const CONSENT_FLOW: ReadonlySet<McpJourneyState["status"]> = new Set([
    "creating",
    "discovering_scopes",
    "choosing_scopes",
    "awaiting_consent",
    "saving",
])

/**
 * Whether the address is one the check can be pointed at.
 *
 * Parsed rather than pattern-matched, and http is allowed beside https: a server on a
 * private network is exactly what the failure copy tells people to make reachable, and the
 * product's own mock and acceptance stack are served over http. The check refuses what a
 * URL parser refuses, and nothing else.
 */
const isProbeableUrl = (value: string): boolean => {
    const trimmed = value.trim()
    if (!trimmed) return false
    try {
        const {protocol} = new URL(trimmed)
        return protocol === "https:" || protocol === "http:"
    } catch {
        return false
    }
}

/** The connect step: the screen, and its one action. */
export interface McpConnectScreens {
    /** The current screen, with its fields and messages. */
    body: ReactNode
    screen: Screen
    /** Something is in flight; the fields are disabled. */
    busy: boolean
    /** The credential is stored and only the refresh is left: leaving would lose it. */
    sealed: boolean
    /**
     * A wait of ours, with no window of the provider: from the press on a key until the server
     * answered about it, or `sealed`. It has no gap, so one save covers it.
     */
    settingUp: boolean
    /** The screen's action ("Connect", "Try again"), run inside the press; settles with its step. */
    confirm: () => Promise<void>
    canConfirm: boolean
    /** What is missing while the action is disabled, for its tooltip; null when nothing is. */
    confirmBlockedReason: string | null
    confirmLabel: string
    /** The action opens the provider's window. */
    confirmOpensWindow: boolean
    /** While the provider's window is open: Cancel goes back to the form. Null elsewhere. */
    cancelWait: (() => void) | null
    /**
     * Closes the window and drops the pending connection. Nothing is dropped while the credential
     * is stored and only the refresh is left.
     */
    abandon: () => void
}

export interface McpConnectScreensInput {
    /** The view leaves: a cancelled reconnect, which has no form behind its wait. */
    onClose: () => void
    journey: McpConnectJourneyApi
    /** Existing display names in the project, for the collision check. */
    existingNames?: (string | null | undefined)[]
    /** Reconnect a server that exists already instead of adding one. */
    reconnect?: McpReconnectTarget | null
    /** The "Who can use it" field, above the address. */
    ownerField?: ReactNode
    /** Opens the "New secret" form; it hands back the slug it saved. Absent where none can open. */
    onCreateSecret?: (seed: {name: string; value?: string}, onSaved: (slug: string) => void) => void
}

/** The six screens and their action, given a journey. */
export function useMcpConnectScreens({
    onClose,
    journey,
    existingNames = [],
    reconnect = null,
    ownerField,
    onCreateSecret,
}: McpConnectScreensInput): McpConnectScreens {
    const t = useT(mcpJourneyCatalog, mcpConnectCatalog, commonCatalog)
    const {state} = journey
    const namedSecrets = useAtomValue(customNamedSecretsAtom)
    const vault = useAtomValue(vaultSecretsQueryAtom)
    const toast = usePaneToast()

    /**
     * Where the key goes, as the person set it, or null while they have changed nothing.
     *
     * Null rather than a seeded binding, because the probe answers after this mounts and the
     * prefill depends on what it found. Seeding at mount would have to be corrected later,
     * which means deciding whether a correction is allowed to overwrite a typed value; not
     * seeding at all makes that question disappear.
     */
    const [bindingDraft, setBindingDraft] = useState<MCPCredentialBinding | null>(null)
    /**
     * The binding the screen shows: what was set, or the spec's C5 prefill.
     *
     * The scheme the challenge named picks `Authorization` with `Bearer`, because a scheme
     * travels in that header; a challenge that named none picks a bare `x-api-key`. Editable
     * either way.
     *
     * A reconnect starts from the binding the connection is already saved with, because it
     * repairs a credential and changes nothing else (decisions 10 and 34). Offering the
     * probe's default there put `Authorization` over a saved `X-Api-Key`, so accepting what
     * was on screen broke a working connection.
     *
     * An address with `{secret}` starts on "In the URL", the only binding that fills it.
     */
    const binding =
        bindingDraft ??
        reconnect?.credentialBinding ??
        (hasUrlSecretPlaceholder(state.url)
            ? MCP_URL_CREDENTIAL_BINDING
            : mcpDefaultCredentialBinding(state.probe))
    /** The secret as the person picked it, or null while they have picked none. */
    const [pickedSecretSlug, setSecretSlug] = useState<string | null>(null)
    // A reconnect starts on the secret the connection is saved with, for the same reason
    // its binding does.
    const savedSecretId = reconnect?.secretId
    const secretSlug =
        pickedSecretSlug ??
        (savedSecretId
            ? namedSecrets.find((secret) => secret.id === savedSecretId)?.slug
            : undefined) ??
        ""
    const keySecretId = namedSecrets.find((secret) => secret.slug === secretSlug)?.id ?? undefined
    /**
     * A secret just created for the OAuth app. The form hands back its slug, and the row
     * stores the id, which is known once the project's secrets have reloaded.
     */
    const [createdClientSecretSlug, setCreatedClientSecretSlug] = useState<string | null>(null)
    const {setOauthClient} = journey
    useEffect(() => {
        if (!createdClientSecretSlug) return
        const id = namedSecrets.find((secret) => secret.slug === createdClientSecretSlug)?.id
        if (!id) return
        setOauthClient({clientSecretId: id})
        setCreatedClientSecretSlug(null)
    }, [createdClientSecretSlug, namedSecrets, setOauthClient])
    const createSecret =
        onCreateSecret &&
        ((use: "key" | "oauth_client", value?: string) =>
            onCreateSecret(
                {
                    name: mcpSecretName({
                        serverName: state.name,
                        headerName: use === "key" ? (binding.name ?? undefined) : undefined,
                        use,
                    }),
                    value,
                },
                use === "key" ? setSecretSlug : setCreatedClientSecretSlug,
            ))

    /**
     * Whether someone has asked for the provider's window on this attempt.
     *
     * State rather than a ref because two effects wait on it: the chain from the press to
     * the provider runs across three statuses and has to restart from whichever one the
     * press happened on.
     */
    const [consentRequested, setConsentRequested] = useState(false)
    const consentPopupRef = useRef<Window | null>(null)
    /**
     * Which steps of the consent chain this press has already started.
     *
     * Reset by `requestConsent`, which is the one thing every press and every retry calls.
     */
    const consentSteps = useRef({discovery: false, scopes: false})
    /**
     * What the key screen's press asked for, to be done once the row exists.
     *
     * The row has to be created before a credential can be attached to it, so one press is
     * two steps. A reconnect opens ON this screen with nothing pressed and nothing typed,
     * which is why the screen submits nothing until this says someone asked.
     */
    const [afterCreate, setAfterCreate] = useState<"credential" | null>(null)

    /** How the connection authenticates: the person's choice, which the probe only suggested. */
    const path = state.authMode
    /**
     * What the probe found, which the card reports and the selector marks. A reconnect reads
     * its check of the saved address, so a server that answers without a key says so; until
     * that check answers, its card reports how the connection was saved.
     */
    const serverProbe = state.probe ?? state.savedUrlProbe
    const detected = serverProbe ? detectedAuthMode(serverProbe) : null
    const screen = screenFor(state, path, consentRequested)
    /**
     * Whether something is in flight: the machine's answer, corrected for the one status that
     * covers two situations.
     *
     * `discovering_scopes` is both "discovery is running" and, on a reconnect, "this screen is
     * waiting for the press that starts it" — a reconnect opens there because the window
     * discovery ends at can only be opened inside a gesture. `screenFor` knows that and draws
     * the OAuth screen; `isBusy` did not, so a reconnect opened with Connect AND Cancel
     * disabled and the only thing that could enable them was the press it had disabled. It
     * never resolved, and the close X was the only way out (round 6c, D-R6C-4). Two buttons
     * dead together is the shape: a validation rule would not disable Cancel.
     *
     * The same deadlock as D30, which `RETRY_TARGET` closed for `creating` and `verifying`.
     */
    const awaitingConsentPress = state.status === "discovering_scopes" && !consentRequested
    const busy = isBusy(state) && !awaitingConsentPress
    // The window in which the connection is real but this dialog has not caught up.
    const sealed = state.status === "saving"
    // The wait is ours and not a window of the provider: nothing to open again.
    const settingUp =
        sealed ||
        state.status === "verifying" ||
        (state.status === "creating" && path !== "oauth") ||
        // The row is made, and the effect below sends its key next.
        (state.status === "manual_auth" && afterCreate !== null && keySecretId !== undefined)

    const closeConsentPopup = useCallback(() => {
        consentPopupRef.current?.close()
        consentPopupRef.current = null
        setConsentRequested(false)
    }, [])

    /**
     * Open the window inside the gesture that asked for it, before any await.
     *
     * A blocked popup is not an error here: `driveConsent` falls back to a same-tab redirect,
     * which is the only path a mobile browser leaves open. The request is recorded either
     * way, because it is the request and not the window that the chain below waits on.
     */
    const requestConsent = useCallback(() => {
        const popup = window.open("", journey.popupName, consentPopupFeatures(window))
        try {
            const body = popup?.document.body
            if (body) body.textContent = tNow("entityUi.mcpJourney.openingName", {name: state.name})
        } catch {
            // A window reused from an earlier attempt can already be on the provider's
            // origin, and reading a cross-origin document throws.
        }
        if (!popup) showPopupBlocked(toast)
        consentPopupRef.current = popup
        consentSteps.current = {discovery: false, scopes: false}
        setConsentRequested(true)
    }, [journey.popupName, state.name, toast])

    // The consent popup reports back through the journey's watch, which outlives this
    // component's render; unmounting with the popup still open has to release it.
    // Not just the watch: work already in flight has to be disowned too, or a create or a
    // begin that resolves after this unmount installs itself on an attempt nobody is waiting
    // for (D34).
    useEffect(() => () => void journey.abandonAttempt(), [journey.abandonAttempt])

    // `saving` means credentials are persisted and only the local bookkeeping is left.
    useEffect(() => {
        if (state.status === "saving") void journey.finish()
    }, [journey, state.status])

    // The address checks itself once typing pauses, so there is no
    // step to press through before the fields that depend on the answer. Enter and leaving
    // the field check at once. A reconnect never edits its address.
    const submitUrlRef = useRef(journey.submitUrl)
    submitUrlRef.current = journey.submitUrl
    const urlReady = !reconnect && state.status === "url_entry" && isProbeableUrl(state.url)
    const checkUrlNow = useCallback(() => {
        if (urlReady) void submitUrlRef.current(state.url.trim())
    }, [state.url, urlReady])
    useEffect(() => {
        if (!urlReady) return
        const timer = window.setTimeout(checkUrlNow, URL_CHECK_DELAY_MS)
        return () => window.clearTimeout(timer)
    }, [checkUrlNow, urlReady])
    // "Change" on the checked address: its field is back, and the answer stays until it is edited.
    const [changingUrl, setChangingUrl] = useState(false)

    // A window opened for an attempt that is no longer going to the provider is a blank
    // popup nobody closes. The statuses that still want it are the ones between the press
    // and the callback.
    useEffect(() => {
        if (!consentRequested || CONSENT_FLOW.has(state.status)) return
        closeConsentPopup()
    }, [closeConsentPopup, consentRequested, state.status])

    // The chain from one press to the provider: read what the server offers, then ask for
    // all of it. Both steps are the component's because the window they end at was opened by
    // a gesture the component owns, and neither runs until that gesture has happened.
    //
    // Each runs ONCE per press. These effects depend on `journey`, whose identity changes
    // with every state change, so while a step was in flight any re-render re-entered it: a
    // single press was seen minting three authorization round trips against a real provider,
    // each with its own `state`, where the person asked for one (round 6d, live). A latch is
    // the smallest guard that survives a re-render, and every press and every retry goes
    // through `requestConsent`, which clears it.
    useEffect(() => {
        if (state.status !== "discovering_scopes" || !consentRequested) return
        if (consentSteps.current.discovery) return
        consentSteps.current.discovery = true
        void journey.startScopeDiscovery()
    }, [consentRequested, journey, state.status])

    useEffect(() => {
        if (state.status !== "choosing_scopes" || !consentRequested) return
        if (consentSteps.current.scopes) return
        consentSteps.current.scopes = true
        void journey.submitScopes(consentPopupRef.current)
    }, [consentRequested, journey, state.status])

    // The second half of the key screen's one press, once the row it needs exists.
    useEffect(() => {
        if (state.status !== "manual_auth" || !afterCreate) return
        if (!keySecretId) return
        void journey.submitManualCredential({binding, secretId: keySecretId})
    }, [afterCreate, binding, journey, keySecretId, state.status])

    const nameProblem =
        state.status === "naming"
            ? connectionNameProblem({
                  name: state.name,
                  existingNames,
                  currentName: reconnect?.name,
              })
            : null

    /** Drop the attempt: close the provider's window and the pending connection. */
    const abandon = useCallback(() => {
        // Whatever route a close arrives by, it must not cancel an attempt whose credential
        // the provider has already issued.
        if (state.status === "saving") return
        consentPopupRef.current?.close()
        consentPopupRef.current = null
        void journey.cancel()
    }, [journey, state.status])

    /** Everything a retry has to do, whichever refusal it is retrying. */
    const retryConsent = useCallback(() => {
        requestConsent()
        journey.retry()
    }, [journey, requestConsent])

    const confirm = async (): Promise<void> => {
        const keyBinding = path === "api_key" ? binding : undefined
        // `submitName` checks a `{secret}` address with it before the row is made.
        const boundSecretId = keyBinding && keySecretId
        switch (state.status) {
            case "url_entry":
            case "check_failed":
                return void (await journey.submitUrl(state.url.trim()))
            case "naming":
                if (nameProblem) return
                if (path === "oauth") requestConsent()
                if (path === "api_key") setAfterCreate("credential")
                return void (await journey.submitName(keyBinding, boundSecretId))
            case "create_failed":
                // The first attempt's window closed when this screen replaced the wait.
                if (path === "oauth") requestConsent()
                return void (await journey.submitName(keyBinding, boundSecretId))
            case "scopes_failed":
            case "consent_cancelled":
            case "consent_failed":
                return retryConsent()
            case "discovering_scopes":
                // A reconnect waiting for the press that opens the window.
                return requestConsent()
            case "manual_auth":
            case "verify_failed":
                // A refusal removed its row: trying again makes one, then sends the credential.
                if (!state.endpointId) {
                    if (path === "api_key") setAfterCreate("credential")
                    return void (await journey.submitName(keyBinding, boundSecretId))
                }
                // A connection that authorizes with nothing has no credential to submit.
                if (path === "none") return void (await journey.skipAuthentication())
                if (boundSecretId)
                    await journey.submitManualCredential({binding, secretId: boundSecretId})
        }
    }

    // Only the key screen has a secret to have chosen, and only it should be reading the
    // project's vault: every other screen would be asking a question it has no field for.
    const secretChosen = screen === "api_key" && !!keySecretId
    const probeResponse = readMcpProbeResponse(state.probe?.problem)
    const failureCause = state.probe?.problem?.cause
    const failureHeadlineKey = failureCause ? FAILURE_HEADLINES[failureCause] : undefined
    const failureText = probeResponse
        ? [probeResponse.status, probeResponse.body.slice(0, PROBE_RESPONSE_BODY_LIMIT)]
              .filter(Boolean)
              .join("\n")
        : state.error
    // What the server named when it refused the anonymous handshake. Named on a refusal even
    // when it is Bearer, because the key it was sent is the thing in question.
    const challengeScheme = mcpChallengeScheme(serverProbe)
    // The status of the request that carried the key, not the one that carried nothing.
    const refusedStatus = state.failureStatus

    // A server that registers no clients signs in only an app the person brings.
    const needsOwnApp = needsOwnOauthApp(serverProbe)

    // Why Connect is held for a `{secret}` address, said rather than only greyed out.
    const urlProblem = urlSecretProblem(state.url, path, binding)
    const urlError =
        binding.kind !== "url" && hasUrlSecretPlaceholder(state.url)
            ? richText(
                  t("entityUi.mcpJourney.urlSecretSetSendAs", {
                      placeholder: MCP_URL_SECRET_PLACEHOLDER,
                  }),
                  MONO,
              )
            : urlProblem

    /** The one error that belongs to a field rather than to the screen. */
    const nameError = state.status === "naming" ? (nameProblem ?? state.error) : null

    const confirmReady = canConfirm({
        screen,
        state,
        nameProblem,
        secretChosen,
        oauthClientReady:
            screen !== "oauth" ||
            (state.savedOauthConfig !== "loading" &&
                state.savedOauthConfig !== "failed" &&
                oauthConfigReady(state)),
        bindingReady:
            credentialBindingComplete(binding) && urlMatchesCredentialBinding(state.url, binding),
        busy,
    })
    const confirmBlockedReason = ((): string | null => {
        if (confirmReady || busy || screen === "waiting") return null
        if (screen === "url" || screen === "url_failed") {
            if (!state.url.trim()) return t("entityUi.mcpJourney.missingUrl")
            return isProbeableUrl(state.url) ? null : t("entityUi.mcpJourney.invalidUrl")
        }
        if (!state.name.trim()) return t("entityUi.mcpJourney.missingName")
        if (nameProblem) return t("entityUi.mcpJourney.nameTaken")
        if (screen === "api_key") {
            if (!credentialBindingComplete(binding)) return t("entityUi.mcpJourney.missingKeyName")
            if (!urlMatchesCredentialBinding(state.url, binding)) return urlProblem
            return secretChosen ? null : t("entityUi.mcpJourney.missingProjectSecret")
        }
        if (
            screen === "oauth" &&
            state.savedOauthConfig !== "loading" &&
            state.savedOauthConfig !== "failed" &&
            !oauthConfigReady(state)
        )
            return state.oauthClientId.trim()
                ? t("entityUi.mcpJourney.missingClientSecret")
                : t("entityUi.mcpJourney.missingClient")
        return hasUrlSecretPlaceholder(state.url) ? urlProblem : null
    })()
    // The key screen draws its own address field where the key goes into the address.
    const keyScreenUrl =
        screen === "api_key" && (binding.kind === "url" || hasUrlSecretPlaceholder(state.url))
    /** A saved key is renewed on its own fields, unless the check says the server wants another sign-in. */
    const savedKey =
        reconnect && screen === "api_key" && (!detected || detected === "api_key")
            ? reconnect
            : null
    const addressStep = screen === "url" || screen === "url_failed"
    const showUrlField = addressStep || (changingUrl && screen !== "waiting" && !keyScreenUrl)
    const formStep = screen === "oauth" || screen === "api_key" || screen === "no_auth"
    const journeyStep: JourneyStep =
        state.status === "checking_url"
            ? "checking"
            : screen === "url" || screen === "url_failed" || screen === "waiting"
              ? screen
              : "form"

    const failedKey = state.status === "verify_failed"
    const error = (text: ReactNode, details?: string | null, id?: string, open = false) => (
        <div id={id}>
            <Banner
                tone="destructive"
                details={
                    details
                        ? {
                              showLabel: t("entityUi.mcpConnect.showResponse"),
                              hideLabel: t("entityUi.mcpConnect.hideResponse"),
                              text: details,
                              open,
                          }
                        : undefined
                }
            >
                {text}
            </Banner>
        </div>
    )

    const secretSelect = (props: {
        value: string
        onChange: (slug: string) => void
        use: "key" | "oauth_client"
        canCreate: boolean
    }) =>
        firstReadFailed(vault) ? (
            <ListGroup aria-label={t("entityUi.mcpJourney.projectSecret")}>
                <LoadErrorRow
                    text={t("entityUi.mcpJourney.secretsUnavailable")}
                    onRetry={() => void vault.refetch()}
                    retrying={vault.isFetching}
                />
            </ListGroup>
        ) : (
            <SecretSelect
                value={props.value}
                onChange={props.onChange}
                secrets={namedSecrets}
                disabled={busy}
                invalid={props.use === "key" && failedKey}
                aria-describedby={props.use === "key" && failedKey ? KEY_PROBLEM_ID : undefined}
                canCreate={props.canCreate}
                onCreate={createSecret && (() => createSecret(props.use))}
            />
        )

    const body = (
        <div className="flex flex-1 flex-col gap-4" data-testid="mcp-connect-journey">
            {addressStep ? ownerField : null}
            {showUrlField ? (
                <Field
                    label={t("entityUi.mcpJourney.serverUrl")}
                    tooltip={t("entityUi.mcpJourney.urlHelp")}
                    reserveError
                >
                    <InputAffix
                        autoFocus
                        className="font-mono [&_input::placeholder]:font-sans"
                        // How an address starts, not words to translate.
                        // eslint-disable-next-line agenta-i18n/no-hardcoded-text
                        placeholder="https://"
                        value={state.url}
                        // No typing during a connect; typing during a check drops its answer.
                        readOnly={busy && state.status !== "checking_url"}
                        suffix={
                            state.status === "checking_url" ? <Spinner size="small" /> : undefined
                        }
                        aria-describedby={screen === "url_failed" ? URL_PROBLEM_ID : undefined}
                        // A new address drops what the last check said.
                        onChange={(event) => {
                            setChangingUrl(false)
                            journey.setUrl(event.target.value)
                        }}
                        onBlur={() => {
                            setChangingUrl(false)
                            checkUrlNow()
                        }}
                        // A key press that composes text in an input method is not a submit.
                        onKeyDown={(event) => {
                            if (event.key !== "Enter" || event.nativeEvent.isComposing) return
                            event.preventDefault()
                            if (screen === "url_failed") void confirm()
                            else if (changingUrl) setChangingUrl(false)
                            else checkUrlNow()
                        }}
                    />
                </Field>
            ) : null}

            <ViewStep
                step={journeyStep}
                index={JOURNEY_STEPS.indexOf(journeyStep)}
                className="flex flex-1 flex-col gap-4 empty:hidden"
            >
                {state.status === "checking_url" ? (
                    <ListGroupSkeleton rows={1} lines={2} mark end />
                ) : null}

                {screen === "url_failed"
                    ? error(
                          richText(
                              t(failureHeadlineKey ?? "entityUi.mcpJourney.unreachable"),
                              MONO,
                          ),
                          failureText,
                          URL_PROBLEM_ID,
                          // An unknown cause: the response is the only thing that says why.
                          !failureHeadlineKey,
                      )
                    : null}

                {/* A `{secret}` address is checked with its key, so it sits by the key. */}
                {formStep && !showUrlField && !savedKey && (state.probe || reconnect) ? (
                    <ListGroup aria-label={t("entityUi.mcpJourney.serverUrl")} lines={2}>
                        <ListRow
                            mark={
                                <IconTile>
                                    <CheckCircleIcon />
                                </IconTile>
                            }
                            title={reconnect?.url ?? state.url}
                            meta={serverProbe ? t("entityUi.mcpConnect.reachable") : undefined}
                            end={
                                // A reconnect never points a saved connection somewhere else.
                                reconnect || keyScreenUrl || busy
                                    ? undefined
                                    : {
                                          kind: "action",
                                          label: t("entityUi.mcpConnect.change"),
                                          onSelect: () => setChangingUrl(true),
                                      }
                            }
                        />
                    </ListGroup>
                ) : null}

                {(screen === "oauth" || screen === "api_key") &&
                state.probe?.legacy_transport_suspected ? (
                    <Banner tone="warning">
                        {richText(t("entityUi.mcpJourney.legacyTransportWarning"), MONO)}
                    </Banner>
                ) : null}

                {formStep ? (
                    <>
                        <Field label={t("entityUi.mcpJourney.name")} error={nameError}>
                            <Input
                                value={state.name}
                                // The label is what agents already call a saved connection.
                                disabled={!!reconnect || busy}
                                onChange={(event) => journey.setName(event.target.value)}
                            />
                        </Field>
                        {savedKey ? (
                            <Field label={t("entityUi.mcpJourney.serverUrl")}>
                                <Input className="font-mono" value={savedKey.url} disabled />
                            </Field>
                        ) : (
                            <AuthModeSelector
                                value={path}
                                detected={reconnect ? null : detected}
                                oauthSelectable={state.oauthOffered}
                                disabled={
                                    busy ||
                                    state.savedOauthConfig === "loading" ||
                                    state.savedOauthConfig === "failed"
                                }
                                onChange={journey.selectAuthMode}
                            />
                        )}
                    </>
                ) : null}

                {(screen === "oauth" || screen === "no_auth") && urlProblem
                    ? error(urlProblem)
                    : null}

                {screen === "oauth" && state.savedOauthConfig === "failed" ? (
                    <Banner
                        tone="destructive"
                        actions={[
                            {
                                label: t("common.retry"),
                                onSelect: journey.reloadSavedOauthConfig,
                            },
                        ]}
                    >
                        {t("entityUi.mcpJourney.savedOauthUnreadable")}
                    </Banner>
                ) : null}

                {screen === "oauth" && state.savedOauthConfig === "loading" ? (
                    <div aria-busy className="flex flex-col gap-4">
                        <Field label={t("entityUi.mcpConnect.clientId")}>
                            <SkeletonBlock className="h-control w-full rounded-control" />
                        </Field>
                        <Field label={t("entityUi.mcpConnect.clientSecret")}>
                            <SkeletonBlock className="h-control w-full rounded-control" />
                        </Field>
                    </div>
                ) : null}

                {screen === "oauth" &&
                state.savedOauthConfig !== "loading" &&
                state.savedOauthConfig !== "failed" ? (
                    <OAuthAdvancedFields
                        clientId={state.oauthClientId}
                        onClientIdChange={(clientId) => journey.setOauthClient({clientId})}
                        clientSecret={secretSelect({
                            value:
                                namedSecrets.find(
                                    (secret) => secret.id === state.oauthClientSecretId,
                                )?.slug ?? "",
                            onChange: (slug) =>
                                journey.setOauthClient({
                                    clientSecretId:
                                        namedSecrets.find((secret) => secret.slug === slug)?.id ??
                                        null,
                                }),
                            use: "oauth_client",
                            canCreate: true,
                        })}
                        authMethod={state.oauthClientAuthMethod ?? DEFAULT_OAUTH_CLIENT_AUTH_METHOD}
                        onAuthMethodChange={(authMethod) => journey.setOauthClient({authMethod})}
                        redirectUri={serverProbe?.auth.redirect_uri ?? null}
                        scopesOffered={state.scopesOffered}
                        scopesSelected={state.scopesSelected}
                        onToggleScope={journey.toggleScope}
                        needsOwnApp={needsOwnApp}
                        disabled={busy}
                    />
                ) : null}

                {screen === "api_key" ? (
                    <>
                        {keyScreenUrl && !savedKey ? (
                            <Field label={t("entityUi.mcpJourney.serverUrl")} error={urlError}>
                                <Input
                                    className="font-mono"
                                    value={state.url}
                                    // A reconnect never points a saved connection somewhere else.
                                    disabled={!!reconnect || busy}
                                    onChange={(event) => journey.editUrl(event.target.value)}
                                />
                            </Field>
                        ) : null}
                        <CredentialBindingFields
                            value={binding}
                            onChange={setBindingDraft}
                            probe={state.probe}
                            disabled={busy}
                            invalid={failedKey}
                            aria-describedby={failedKey ? KEY_PROBLEM_ID : undefined}
                        />
                        {binding.prefix === "Basic" && createSecret ? (
                            <BasicCredentialHelper
                                disabled={busy}
                                onCreateSecret={(value) => createSecret("key", value)}
                            />
                        ) : null}
                        <Field label={t("entityUi.mcpJourney.projectSecret")}>
                            {secretSelect({
                                value: secretSlug,
                                onChange: setSecretSlug,
                                use: "key",
                                canCreate: credentialBindingComplete(binding),
                            })}
                        </Field>
                    </>
                ) : null}

                {screen === "api_key" && failedKey
                    ? error(
                          <>
                              {withStatus("keyRejected", refusedStatus)}
                              {challengeScheme && binding.kind === "header" ? (
                                  <>
                                      {" "}
                                      {richText(t("entityUi.mcpJourney.keyExpected"), {
                                          code: () => (
                                              <span className="font-mono">
                                                  {`${challengeScheme} <key>`}
                                              </span>
                                          ),
                                      })}
                                  </>
                              ) : null}
                          </>,
                          null,
                          KEY_PROBLEM_ID,
                      )
                    : null}
                {screen === "no_auth" && failedKey
                    ? error(withStatus("refusedWithoutKey", refusedStatus))
                    : null}
                {screen === "oauth" && isConsentRefusal(state.status)
                    ? error(
                          state.status === "consent_cancelled"
                              ? t("entityUi.mcpJourney.consentCancelled", {name: state.name})
                              : state.error,
                      )
                    : null}
                {state.status === "create_failed" ? error(state.error) : null}

                {screen === "waiting" ? (
                    <div
                        role="status"
                        data-testid="mcp-connect-waiting"
                        className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center"
                    >
                        <IconTile size={40}>
                            <Spinner aria-hidden />
                        </IconTile>
                        <div className="flex flex-col gap-1">
                            <span className="text-body font-medium leading-5 text-foreground">
                                {settingUp
                                    ? t("entityUi.mcpJourney.savingBody")
                                    : t("entityUi.mcpJourney.waitingFor", {name: state.name})}
                            </span>
                            {settingUp ? null : (
                                <span className="text-label font-normal leading-5 text-muted-foreground">
                                    {t("entityUi.mcpJourney.waitingBody")}
                                </span>
                            )}
                        </div>
                        {settingUp ? null : (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => consentPopupRef.current?.focus()}
                            >
                                <ArrowSquareOutIcon data-icon="inline-start" />
                                {t("entityUi.mcpJourney.openWindowAgain")}
                            </Button>
                        )}
                    </div>
                ) : null}
            </ViewStep>
        </div>
    )
    return {
        body,
        screen,
        busy,
        sealed,
        settingUp,
        confirm,
        canConfirm: confirmReady,
        confirmBlockedReason,
        confirmLabel:
            screen === "url_failed" ||
            isConsentRefusal(state.status) ||
            state.status === "verify_failed" ||
            state.status === "create_failed"
                ? t("entityUi.mcpJourney.tryAgain")
                : reconnect
                  ? t("entityUi.mcpConnect.reconnect")
                  : t("entityUi.mcpJourney.connect"),
        confirmOpensWindow: screen === "oauth",
        cancelWait:
            screen === "waiting" && !settingUp
                ? () => {
                      closeConsentPopup()
                      // A reconnect has no form behind its wait.
                      if (state.probe) journey.cancelConsent()
                      else onClose()
                  }
                : null,
        abandon,
    }
}

const isConsentRefusal = (status: McpJourneyState["status"]) =>
    status === "consent_cancelled" || status === "consent_failed" || status === "scopes_failed"

const canConfirm = ({
    screen,
    state,
    nameProblem,
    secretChosen,
    oauthClientReady,
    bindingReady,
    busy,
}: {
    screen: Screen
    state: McpJourneyState
    nameProblem: string | null
    secretChosen: boolean
    /** The OAuth settings on screen can be saved. See `oauthConfigReady`. */
    oauthClientReady: boolean
    /** Says where the key goes, and agrees with the address about `{secret}`. */
    bindingReady: boolean
    busy: boolean
}): boolean => {
    if (busy && screen !== "waiting") return false
    // Nothing to connect until the check has answered; it runs by itself.
    if (screen === "url") return false
    if (screen === "url_failed") return isProbeableUrl(state.url)
    if (nameProblem) return false
    if (screen === "api_key") return !!state.name.trim() && secretChosen && bindingReady
    if (!oauthClientReady) return false
    // Only a key sent in the URL can fill `{secret}`, so no other mode can connect it.
    if (hasUrlSecretPlaceholder(state.url)) return false
    return !!state.name.trim()
}

/** The project-secret picker. Its last row creates a secret, so an empty vault is no dead end. */
const SecretSelect = ({
    value,
    onChange,
    secrets,
    invalid,
    disabled,
    canCreate,
    onCreate,
    id,
    "aria-describedby": describedBy,
}: {
    value: string
    onChange: (slug: string) => void
    secrets: {id?: string | null; slug?: string | null; name?: string | null}[]
    invalid?: boolean
    disabled?: boolean
    canCreate: boolean
    onCreate?: () => void
    /** From `Field`, which points its label at it. */
    id?: string
    "aria-describedby"?: string
}) => {
    const t = useT(mcpJourneyCatalog)
    const options = secrets.flatMap(({slug, name}) => (slug ? [{slug, name}] : []))
    return (
        <Select
            value={value}
            onValueChange={(next) => (next === CREATE_SECRET ? onCreate?.() : onChange(next))}
        >
            <SelectTrigger
                id={id}
                className={cn("w-full aria-[invalid=true]:text-foreground", value && "font-mono")}
                disabled={disabled}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
            >
                <SelectValue placeholder={t("entityUi.mcpJourney.selectProjectSecret")} />
            </SelectTrigger>
            <SelectContent>
                {options.length === 0 ? (
                    <EmptyBlock
                        icon={<KeyIcon />}
                        title={t("entityUi.mcpJourney.noProjectSecrets")}
                        description={onCreate && t("entityUi.mcpJourney.noProjectSecretsHint")}
                    />
                ) : (
                    options.map(({slug, name}) => (
                        <SelectItem key={slug} value={slug} className="font-mono">
                            {name || t("entityUi.mcpJourney.unnamedSecret")}
                        </SelectItem>
                    ))
                )}
                {onCreate ? (
                    <>
                        <SelectSeparator />
                        <SelectItem value={CREATE_SECRET} disabled={!canCreate}>
                            <span className="flex items-center gap-2">
                                <PlusIcon aria-hidden />
                                {t("entityUi.mcpJourney.createSecret")}
                            </span>
                        </SelectItem>
                    </>
                ) : null}
            </SelectContent>
        </Select>
    )
}
