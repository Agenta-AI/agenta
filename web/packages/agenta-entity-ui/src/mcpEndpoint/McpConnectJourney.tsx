/**
 * One Connect journey for an MCP server, as one form: the address checks itself once typing
 * pauses, and the authorization the server turned out to want and the name then show under it.
 *
 * It replaces a register-then-connect sequence that took seven actions across two dialogs
 * and a row menu, and that asked a person for a slug and an authentication mode before
 * anything had looked at the server. Here the server is asked first and the answers are
 * filled in from what it said.
 *
 * Every entry point mounts this same component — settings, agent configuration, and the
 * in-chat connect request — so the flow cannot drift between them.
 *
 * The journey's statuses render as six screens. The mapping is `screenFor` below and
 * nothing else in here branches on a status where a screen would do, because the statuses
 * are about what is in flight and the screens are about what a person is looking at.
 *
 * There is no screen for success. The sheet closes the moment the connection is real, and
 * what says so is the row it left behind, or the permission drawer the agent surface opens
 * on it (decision 26).
 *
 * Two mechanics are load-bearing:
 *
 * The consent window is opened blank and synchronously inside the tap that asks for it, and
 * pointed at the provider two round trips later. WebKit refuses `window.open` once a promise
 * has resolved, so there is no second chance to open one after the row exists. Everything
 * that can lead to consent — Connect on the OAuth screen, Try again on a refusal — opens it
 * first and then starts the work.
 *
 * The scopes are a checklist under Advanced on the OAuth screen, all checked, filled from what
 * the probe found. There is no separate scope step: Connect asks for whatever is checked.
 */
import {useCallback, useEffect, useRef, useState, type ReactNode} from "react"

import {
    connectionNameProblem,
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
    useMcpConnectJourney,
    type MCPAuthMode,
    type MCPCredentialBinding,
    type McpConnectJourney as McpConnectJourneyApi,
    type McpJourneyState,
    type McpReconnectTarget,
} from "@agenta/entities/mcpEndpoint"
import {customNamedSecretsAtom} from "@agenta/entities/secret"
import {createT, richText, useT, type CatalogKey} from "@agenta/i18n"
import mcpJourneyCatalog from "@agenta/i18n/catalogs/entityUi.mcpJourney"
import {LoadingButton, SimpleTooltip} from "@agenta/ui/composed"
import {
    Alert,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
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
import {ArrowSquareOut, Plus, WarningCircle} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {CreateSecretDrawer} from "../secret"
import {consentPopupFeatures} from "../shared/consentPopupFeatures"

import {
    AuthModeSelector,
    BasicCredentialHelper,
    CredentialBindingFields,
    headerSchemeHint,
    HintedField,
    NewSecretButton,
    OAuthAdvancedFields,
    ProbeResultCard,
    ShowResponsePanel,
    SkeletonChoiceSwitch,
    SkeletonField,
} from "./components"

export interface McpConnectJourneyProps {
    open: boolean
    onClose: () => void
    /** Existing display names in the project, for the suggestion and the collision check. */
    existingNames?: (string | null | undefined)[]
    /** Reconnect an endpoint that already exists instead of adding one. */
    reconnect?: McpReconnectTarget | null
    /** The connection, once it is real. Agents reference it by `slug`. */
    onConnected?: (endpoint: {id: string; slug: string; name: string}) => void
    /** A drawer panel to open inside, masking only that drawer. Absent = the page. */
    container?: HTMLElement | null
}

// The helpers below run during render; they read the language when called.
const tNow = createT(mcpJourneyCatalog)
type JourneyKey = CatalogKey<typeof mcpJourneyCatalog>

/** How long the address field waits after the last keystroke before it checks the address. */
const URL_CHECK_DELAY_MS = 700

/** The box the address field is described by once the check has failed. */
const URL_PROBLEM_ID = "mcp-url-problem"

/**
 * The box that says why a key was refused, which both refused fields point at.
 *
 * `Field` announces an error it was given, and this one is given to neither field: it is a box
 * below them, because one refusal covers the pair. So the pairing has to be made by hand, and
 * it was not — both controls said they were invalid and neither said why (round 4, D106).
 */
const KEY_PROBLEM_ID = "mcp-key-problem"

/**
 * The prefix help text the server form already carries, reused rather than rewritten: it is
 * the same rule being explained, and two wordings for one rule is how they drift.
 */
const SECRET_HELP: Record<MCPCredentialBinding["kind"], JourneyKey> = {
    header: "entityUi.mcpJourney.secretHelpHeader",
    query: "entityUi.mcpJourney.secretHelpQuery",
    url: "entityUi.mcpJourney.secretHelpUrl",
}
const secretHelpFor = (kind: MCPCredentialBinding["kind"]): string => tNow(SECRET_HELP[kind])

/** Under the address on the key screen, by whether the binding fills its `{secret}`. */
const urlSecretHint = (binding: MCPCredentialBinding) =>
    richText(
        tNow(
            binding.kind === "url"
                ? "entityUi.mcpJourney.urlSecretReplaces"
                : "entityUi.mcpJourney.urlSecretSetSendAs",
            {placeholder: MCP_URL_SECRET_PLACEHOLDER},
        ),
        {code: (text) => <span className="font-mono">{text}</span>},
    )

/** What a failed check is told, by what the probe found rather than by what it returned. */
const FAILURE_HEADLINES: Record<string, JourneyKey> = {
    not_an_mcp_server: "entityUi.mcpJourney.notAnMcpServer",
    unsupported_transport: "entityUi.mcpJourney.unsupportedTransport",
}

/**
 * The same sentence, naming the status the spec's C6 copy names.
 *
 * The spec writes "The server rejected this key (401)." and the status code is the one part
 * of that screen a person can act on or paste to a provider's support desk. It was dropped
 * for want of a number to put there, and what stood in its place was the relayed sentence
 * our own MCP client writes when it cannot read an answer, which says less (round 6c,
 * D-R6C-1).
 *
 * The number is the credentialed request's own: the specification's transition is one
 * authenticated call whose 401 or 403 lands here, and this sentence is about that call. It
 * was taken from the anonymous probe's challenge instead, which is a real number about a
 * different request, so an anonymous 401 followed by a 403 read "(401)" and a timeout read
 * "(401)" as well (round 4, D133 reopened). Only a status that answered about the credential
 * reaches this screen now, so the clause is never a guess and never absent when it is owed.
 */
const keyRejectedHeadlineFor = (status: number | null): string =>
    status
        ? tNow("entityUi.mcpJourney.keyRejectedStatus", {status})
        : tNow("entityUi.mcpJourney.keyRejected")
/**
 * The same advice, preceded by what the server asked for where it said so.
 *
 * The spec's sentence had this clause and the implementation dropped it, because the probe
 * returned nothing to put in it. It returns the challenge now. Decision 27 asks for the
 * spec's em dashes to become a period or a colon, not for the clause to go.
 *
 * What the challenge names is a scheme, not a header: `Bearer` means `Authorization: Bearer
 * <token>`. Reading it into "the header the server expects" told the reader to type `Bearer`
 * into the Header field, which is the one thing that cannot be right. The sentence the Prefix
 * field's own hint already uses says the same fact correctly, so it says it here too.
 */
const keyRejectedAdviceFor = (scheme: string | null, binding: MCPCredentialBinding): string => {
    // A key in the address has no header to check and no scheme to name.
    if (binding.kind === "url") return tNow("entityUi.mcpJourney.urlKeyRejectedAdvice")
    // A key in the query has no header and no scheme either; naming the header sent the
    // reader to a field this binding does not have.
    if (binding.kind === "query") return tNow("entityUi.mcpJourney.queryKeyRejectedAdvice")
    const advice = tNow("entityUi.mcpJourney.keyRejectedAdvice")
    return scheme ? `${headerSchemeHint(scheme)} ${advice}` : advice
}

/** None was chosen over what the server or the saved row suggested, and the server refused. */
const keyRefusedWithoutKeyFor = (status: number | null): string =>
    status
        ? tNow("entityUi.mcpJourney.refusedWithoutKeyStatus", {status})
        : tNow("entityUi.mcpJourney.refusedWithoutKey")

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
        case "verifying":
        case "verify_failed":
            return path === "none" ? "no_auth" : "api_key"
        default:
            // `saving`, and `connected`, which draws nothing: success is the new row and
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

/**
 * Mounts the journey only while it is open, so each opening starts a new one.
 *
 * The state lives in a hook inside the body. A host that keeps this rendered and toggles
 * `open` would otherwise reopen onto the previous journey's final screen, with no URL field
 * in sight — which is exactly what happened before this wrapper existed.
 */
export default function McpConnectJourney(props: McpConnectJourneyProps) {
    if (!props.open) return null
    return <McpConnectJourneyBody {...props} />
}

function McpConnectJourneyBody({
    existingNames = [],
    reconnect = null,
    onConnected,
    ...rest
}: McpConnectJourneyProps) {
    const journey = useMcpConnectJourney({existingNames, reconnect, onConnected})
    return (
        <McpConnectSheet
            {...rest}
            journey={journey}
            existingNames={existingNames}
            reconnect={reconnect}
        />
    )
}

export interface McpConnectSheetProps extends Omit<
    McpConnectJourneyProps,
    "existingNames" | "reconnect" | "onConnected"
> {
    /** The journey this sheet is a rendering of. */
    journey: McpConnectJourneyApi
    existingNames?: (string | null | undefined)[]
    reconnect?: McpConnectJourneyProps["reconnect"]
}

/**
 * The six screens, given a journey.
 *
 * Separated from the hook so that every state can be held still: a story and a rendered
 * test both need to look at `consent_cancelled` without a provider refusing anything.
 */
export function McpConnectSheet({open, container = null, ...input}: McpConnectSheetProps) {
    const t = useT(mcpJourneyCatalog)
    const screens = useMcpConnectScreens(input)
    const confirmButton = (
        <LoadingButton
            loading={screens.busy}
            disabled={!screens.canConfirm}
            onClick={screens.confirm}
        >
            {screens.confirmLabel}
            {screens.confirmOpensWindow ? (
                <ArrowSquareOut size={14} data-icon="inline-end" />
            ) : null}
        </LoadingButton>
    )
    return (
        // Contained runs non-modal: the host drawer already traps focus.
        <Dialog
            open={open}
            onOpenChange={(next) => !next && screens.handleClose()}
            modal={!container}
        >
            <DialogContent
                container={container ?? undefined}
                contained={!!container}
                className="max-w-[480px]"
                showCloseButton={!screens.sealed}
                // Runs when no field took the focus: the dialog does, not its first info icon.
                onOpenAutoFocus={(e) => {
                    if (!(e.currentTarget instanceof HTMLElement)) return
                    e.preventDefault()
                    e.currentTarget.focus()
                }}
                // Sealed: the grant exists server-side, so a close would orphan it (D29).
                onEscapeKeyDown={(e) => {
                    if (screens.sealed) e.preventDefault()
                }}
                onPointerDownOutside={(e) => {
                    if (screens.sealed) e.preventDefault()
                }}
                onInteractOutside={(e) => {
                    if (screens.sealed) e.preventDefault()
                }}
            >
                <DialogHeader>
                    <DialogTitle>{screens.title}</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-4">{screens.body}</div>
                {screens.screen === "waiting" ? null : (
                    <DialogFooter className="flex-row justify-end border-t-0">
                        <Button
                            variant="outline"
                            onClick={screens.handleClose}
                            disabled={screens.busy}
                        >
                            {t("entityUi.mcpJourney.cancel")}
                        </Button>
                        {/* A disabled button takes no pointer, so the tooltip sits on a wrapper. */}
                        {screens.confirmBlockedReason ? (
                            <SimpleTooltip title={screens.confirmBlockedReason}>
                                <span className="inline-flex" tabIndex={0}>
                                    {confirmButton}
                                </span>
                            </SimpleTooltip>
                        ) : (
                            confirmButton
                        )}
                    </DialogFooter>
                )}
            </DialogContent>
        </Dialog>
    )
}

/** What a container needs to show the connect step: the screen, and its one action. */
export interface McpConnectScreens {
    title: string
    /** The current screen, with its fields and messages. */
    body: ReactNode
    screen: Screen
    /** Something is in flight; the fields are disabled. */
    busy: boolean
    /** The credential is stored and only the refresh is left: leaving would lose it. */
    sealed: boolean
    /** The screen's action ("Connect", "Try again"), opened inside the press. */
    confirm: () => void
    canConfirm: boolean
    /** What is missing while the action is disabled, for its tooltip; null when nothing is. */
    confirmBlockedReason: string | null
    confirmLabel: string
    /** The action opens the provider's window. */
    confirmOpensWindow: boolean
    /** Cancel: closes the window and drops the pending connection, then calls `onClose`. */
    handleClose: () => void
    /**
     * The same drop without `onClose`, for a container that is already leaving. False while the
     * credential is stored and only the refresh is left: nothing is dropped then.
     */
    abandon: () => boolean
}

export interface McpConnectScreensInput {
    /** Called when the person cancels, and when the connection is made. */
    onClose: () => void
    journey: McpConnectJourneyApi
    existingNames?: (string | null | undefined)[]
    reconnect?: McpConnectJourneyProps["reconnect"]
    /** The "Who can use it" field, which the OAuth screen shows under the name. */
    ownerField?: ReactNode
    /** Draw the fields at the canvas scale (fields at control height, radius 6, 12 px gaps). */
    canvas?: boolean
}

/**
 * The six screens and their action, given a journey. The modal above and the connect view both
 * show them, so the step cannot drift between a dialog and a view.
 */
export function useMcpConnectScreens({
    onClose,
    journey,
    existingNames = [],
    reconnect = null,
    ownerField,
    canvas = false,
}: McpConnectScreensInput): McpConnectScreens {
    const t = useT(mcpJourneyCatalog)
    const {state} = journey
    const namedSecrets = useAtomValue(customNamedSecretsAtom)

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
    const [creatingSecret, setCreatingSecret] = useState(false)
    /** The Basic helper's encoded value, which the create drawer opens with. */
    const [secretSeed, setSecretSeed] = useState<string | undefined>(undefined)
    /** Which field a secret created in the drawer fills: the key, or the OAuth app's. */
    const [secretFor, setSecretFor] = useState<"key" | "oauth_client">("key")
    const openSecretDrawer = useCallback(
        (seed?: string, target: "key" | "oauth_client" = "key") => {
            setSecretSeed(seed)
            setSecretFor(target)
            setSecretDrawerMounted(true)
            setCreatingSecret(true)
        },
        [],
    )
    /**
     * A secret just created for the OAuth app. The drawer hands back its slug, and the row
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
    // Latches on first open so the create drawer's hooks stay unmounted until needed.
    const [secretDrawerMounted, setSecretDrawerMounted] = useState(false)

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
        consentPopupRef.current = popup
        consentSteps.current = {discovery: false, scopes: false}
        setConsentRequested(true)
    }, [journey.popupName, state.name])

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

    // And `connected` means that bookkeeping is done: the grant is stored, the list has been
    // refreshed and the caller has been told. There is nothing left to show, so the sheet
    // goes (decision 26). Latched, because a host that passes a fresh `onClose` on every
    // render would otherwise be asked to close on every render after this.
    const closedOnConnect = useRef(false)
    useEffect(() => {
        if (state.status !== "connected" || closedOnConnect.current) return
        closedOnConnect.current = true
        onClose()
    }, [onClose, state.status])

    // One form (canvas F03 f5): the address checks itself once typing pauses, so there is no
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
    const urlInputRef = useRef<HTMLInputElement>(null)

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
        const secretId = namedSecrets.find((secret) => secret.slug === secretSlug)?.id
        if (!secretId) return
        void journey.submitManualCredential({binding, secretId})
    }, [afterCreate, binding, journey, namedSecrets, secretSlug, state.status])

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
        if (state.status === "saving") return false
        consentPopupRef.current?.close()
        consentPopupRef.current = null
        void journey.cancel()
        return true
    }, [journey, state.status])

    const handleClose = useCallback(() => {
        if (abandon()) onClose()
    }, [abandon, onClose])

    const selectedSecretId = useCallback(
        () => namedSecrets.find((secret) => secret.slug === secretSlug)?.id ?? "",
        [namedSecrets, secretSlug],
    )

    /** Everything a retry has to do, whichever refusal it is retrying. */
    const retryConsent = useCallback(() => {
        requestConsent()
        journey.retry()
    }, [journey, requestConsent])

    const submitCredential = useCallback(() => {
        const secretId = selectedSecretId()
        if (!secretId) return
        void journey.submitManualCredential({binding, secretId})
    }, [binding, journey, selectedSecretId])

    const confirm = useCallback(() => {
        if (screen === "oauth" && state.savedOauthConfig === "failed") {
            journey.reloadSavedOauthConfig()
            return
        }
        const keyBinding = path === "api_key" ? binding : undefined
        // `submitName` checks a `{secret}` address with it before the row is made.
        const keySecretId = keyBinding ? selectedSecretId() : undefined
        switch (state.status) {
            case "url_entry":
            case "check_failed":
                void journey.submitUrl(state.url.trim())
                return
            case "naming":
                if (nameProblem) return
                if (path === "oauth") requestConsent()
                if (path === "api_key") setAfterCreate("credential")
                void journey.submitName(keyBinding, keySecretId)
                return
            case "create_failed":
                // The window opened for the first attempt was closed when this screen
                // replaced the wait, so the retry needs one of its own, opened in this tap.
                if (path === "oauth") requestConsent()
                void journey.submitName(keyBinding, keySecretId)
                return
            case "scopes_failed":
            case "consent_cancelled":
            case "consent_failed":
                retryConsent()
                return
            case "discovering_scopes":
                // A reconnect waiting for the press that opens the window.
                requestConsent()
                return
            case "manual_auth":
            case "verify_failed":
                // A refusal took its row with it, so trying again makes one, and the
                // credential follows as soon as it exists — the same two steps this
                // screen's first press takes.
                if (!state.endpointId) {
                    if (path === "api_key") setAfterCreate("credential")
                    void journey.submitName(keyBinding, keySecretId)
                    return
                }
                // A connection that authorizes with nothing is repaired by saying so; there
                // is no credential on this screen to submit.
                if (path === "none") {
                    void journey.skipAuthentication()
                    return
                }
                submitCredential()
                return
            default:
                // A finished journey has nothing left to confirm but its own closing, which
                // the effect above has already asked for.
                onClose()
        }
    }, [
        binding,
        journey,
        nameProblem,
        onClose,
        path,
        requestConsent,
        retryConsent,
        screen,
        selectedSecretId,
        state.endpointId,
        state.savedOauthConfig,
        state.status,
        state.url,
        submitCredential,
    ])

    // Only the key screen has a secret to have chosen, and only it should be reading the
    // project's vault: every other screen would be asking a question it has no field for.
    const secretChosen = screen === "api_key" && !!selectedSecretId()
    const probeResponse = readMcpProbeResponse(state.probe?.problem)
    const failureCause = state.probe?.problem?.cause
    const failureHeadlineKey = failureCause ? FAILURE_HEADLINES[failureCause] : undefined
    const failureHeadline = t(failureHeadlineKey ?? "entityUi.mcpJourney.unreachable")
    // The probe's sentence repeats the SSE headline, so only the advice goes under it.
    // Reachability advice is wrong wherever the address answered.
    const failureBody =
        failureCause === "unsupported_transport" ? (
            t("entityUi.mcpJourney.newerTransportAdvice")
        ) : (
            <>
                {state.error || null}{" "}
                {failureCause === "not_an_mcp_server"
                    ? null
                    : t("entityUi.mcpJourney.unreachableAdvice")}
            </>
        )
    // What the server named when it refused the anonymous handshake. Named on a refusal even
    // when it is Bearer, because the key it was sent is the thing in question.
    const challengeScheme = mcpChallengeScheme(serverProbe)
    // The status of the request that carried the key, not the one that carried nothing.
    const refusedStatus = state.failureStatus

    // A server that registers no clients signs in only an app the person brings.
    const needsOwnApp = needsOwnOauthApp(serverProbe)

    // Why Connect is held for a `{secret}` address, said rather than only greyed out.
    const urlProblem = urlSecretProblem(state.url, path, binding)

    /** The one error that belongs to a field rather than to the screen. */
    const nameError = state.status === "naming" ? (nameProblem ?? state.error) : null

    const title = reconnect
        ? t("entityUi.mcpJourney.reconnectTitle")
        : t("entityUi.mcpJourney.connectTitle")

    const confirmReady = canConfirm({
        screen,
        state,
        nameProblem,
        secretChosen,
        oauthClientReady:
            screen !== "oauth" ||
            state.savedOauthConfig === "failed" ||
            (state.savedOauthConfig !== "loading" && oauthConfigReady(state)),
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
        if (screen === "oauth" && state.savedOauthConfig !== "loading" && !oauthConfigReady(state))
            return state.oauthClientId.trim()
                ? t("entityUi.mcpJourney.missingClientSecret")
                : t("entityUi.mcpJourney.missingClient")
        return hasUrlSecretPlaceholder(state.url) ? urlProblem : null
    })()
    // The key screen draws its own address field where the key goes into the address.
    const keyScreenUrl =
        screen === "api_key" && (binding.kind === "url" || hasUrlSecretPlaceholder(state.url))
    const showUrlField = screen !== "waiting" && !keyScreenUrl
    // The canvas field: control-md (44 on touch), radius 6, 13 px text.
    const fieldClass = canvas ? "h-control rounded-md text-label" : undefined
    const journeyStep: JourneyStep =
        state.status === "checking_url"
            ? "checking"
            : screen === "url" || screen === "url_failed" || screen === "waiting"
              ? screen
              : "form"

    const body = (
        <div
            className={cn(
                // One gap at every width (SIZE-02): 12 px on the canvas, 16 px in the dialog.
                "flex flex-col",
                canvas ? "gap-3" : "gap-4",
            )}
            data-testid="mcp-connect-journey"
        >
            {showUrlField ? (
                <HintedField
                    label={t("entityUi.mcpJourney.serverUrl")}
                    tooltip={t("entityUi.mcpJourney.urlHelp")}
                >
                    <Input
                        ref={urlInputRef}
                        autoFocus={!reconnect}
                        className={cn("font-mono text-label", fieldClass)}
                        placeholder="https://mcp.example.com/mcp"
                        value={reconnect?.url ?? state.url}
                        // A reconnect repairs one address and never points a saved connection
                        // somewhere else. While a connect runs, the field keeps the cursor but
                        // takes no typing. A check does not lock it: typing drops that check's
                        // answer and the next pause checks the new address.
                        disabled={!!reconnect}
                        readOnly={busy && state.status !== "checking_url"}
                        aria-label={t("entityUi.mcpJourney.serverUrl")}
                        // The failure box, when the check has failed. The help line
                        // is `HintedField`'s to name, and it names it only while it
                        // is rendered, so the refused field describes the box that
                        // replaced it rather than a line that is gone (round 4, P2).
                        aria-describedby={screen === "url_failed" ? URL_PROBLEM_ID : undefined}
                        aria-invalid={screen === "url_failed" || undefined}
                        // A new address drops what the last check said; the check runs again
                        // once typing pauses.
                        onChange={(event) => journey.setUrl(event.target.value)}
                        onBlur={checkUrlNow}
                        // Enter checks at once. A key press that composes text in an input
                        // method is not a submit.
                        onKeyDown={(event) => {
                            if (event.key !== "Enter" || event.nativeEvent.isComposing) return
                            event.preventDefault()
                            if (screen === "url_failed") confirm()
                            else checkUrlNow()
                        }}
                    />
                </HintedField>
            ) : null}

            {/* What the check found swaps in with the view motion (MOTION-01); the address stays. */}
            <ViewStep
                step={journeyStep}
                index={JOURNEY_STEPS.indexOf(journeyStep)}
                className={cn("flex flex-col empty:hidden", canvas ? "gap-3" : "gap-4")}
            >
                {state.status === "checking_url" ? (
                    <ProbeSkeleton owner={Boolean(ownerField)} inputClass={fieldClass} />
                ) : null}

                {screen === "url_failed" ? (
                    <>
                        <InlineError id={URL_PROBLEM_ID} headline={failureHeadline}>
                            {failureBody}
                        </InlineError>
                        {/* Outside the red card; only when the check carried an answer. */}
                        {probeResponse ? (
                            <ShowResponsePanel
                                statusLine={probeResponse.status}
                                body={probeResponse.body}
                            />
                        ) : null}
                    </>
                ) : null}

                {screen === "oauth" || screen === "api_key" || screen === "no_auth" ? (
                    <>
                        {/* A `{secret}` address is checked only with its key, so on a
                                    first connect there is no finding to report yet, and the
                                    address is on the key screen instead. */}
                        {state.probe || reconnect ? (
                            <ProbeResultCard
                                mode={detected ?? reconnect?.authMode ?? path}
                                // A reconnect is repairing one address. Offering to change it
                                // would offer to point a saved connection somewhere else.
                                onChange={
                                    reconnect || !showUrlField
                                        ? undefined
                                        : () => {
                                              urlInputRef.current?.focus()
                                              urlInputRef.current?.select()
                                          }
                                }
                            />
                        ) : null}
                    </>
                ) : null}

                {(screen === "oauth" || screen === "api_key") &&
                state.probe?.legacy_transport_suspected ? (
                    <Alert
                        type="warning"
                        showIcon
                        icon={<WarningCircle size={16} />}
                        className="items-start border-warning/30 bg-warning/10 px-3 py-2.5"
                        message={
                            <span className="text-meta font-normal leading-normal text-foreground">
                                {t("entityUi.mcpJourney.legacyTransportWarning")}
                            </span>
                        }
                    />
                ) : null}

                {screen === "oauth" || screen === "api_key" || screen === "no_auth" ? (
                    <HintedField
                        label={t("entityUi.mcpJourney.name")}
                        error={nameError ?? undefined}
                    >
                        <Input
                            className={fieldClass}
                            value={state.name}
                            // A reconnect repairs a credential. The label is what agents
                            // and people already call this connection.
                            disabled={!!reconnect || busy}
                            aria-label={t("entityUi.mcpJourney.name")}
                            onChange={(event) => journey.setName(event.target.value)}
                        />
                    </HintedField>
                ) : null}

                {screen === "oauth" ? ownerField : null}

                {/* The fields of the chosen mode follow it directly, and Advanced comes last. */}
                {screen === "oauth" || screen === "api_key" || screen === "no_auth" ? (
                    <AuthModeSelector
                        value={path}
                        detected={detected}
                        oauthSelectable={state.oauthOffered}
                        disabled={busy || sealed}
                        onChange={journey.selectAuthMode}
                    />
                ) : null}

                {(screen === "oauth" || screen === "no_auth") && urlProblem ? (
                    <InlineError headline={null}>{urlProblem}</InlineError>
                ) : null}

                {screen === "oauth" ? (
                    <OAuthAdvancedFields
                        clientId={state.oauthClientId}
                        onClientIdChange={(clientId) => journey.setOauthClient({clientId})}
                        clientSecret={
                            <SecretSelect
                                label={t("entityUi.mcpJourney.clientSecret")}
                                value={
                                    namedSecrets.find(
                                        (secret) => secret.id === state.oauthClientSecretId,
                                    )?.slug ?? ""
                                }
                                onChange={(slug) =>
                                    journey.setOauthClient({
                                        clientSecretId:
                                            namedSecrets.find((secret) => secret.slug === slug)
                                                ?.id ?? null,
                                    })
                                }
                                secrets={namedSecrets}
                                disabled={busy}
                                canCreate
                                onCreate={() => openSecretDrawer(undefined, "oauth_client")}
                            />
                        }
                        authMethod={state.oauthClientAuthMethod ?? DEFAULT_OAUTH_CLIENT_AUTH_METHOD}
                        onAuthMethodChange={(authMethod) => journey.setOauthClient({authMethod})}
                        redirectUri={serverProbe?.auth.redirect_uri ?? null}
                        scopesOffered={state.scopesOffered}
                        scopesSelected={state.scopesSelected}
                        onToggleScope={journey.toggleScope}
                        needsOwnApp={needsOwnApp}
                        summary={t(
                            needsOwnApp
                                ? "entityUi.mcpJourney.advancedSummaryScopes"
                                : state.scopesOffered.length
                                  ? "entityUi.mcpJourney.advancedSummary"
                                  : "entityUi.mcpJourney.advancedSummaryClient",
                        )}
                        clientSecretAction={
                            <NewSecretButton
                                disabled={busy}
                                onClick={() => openSecretDrawer(undefined, "oauth_client")}
                            />
                        }
                        // Until the saved settings arrive, what is typed would be
                        // replaced by them.
                        disabled={busy || state.savedOauthConfig === "loading"}
                    />
                ) : null}

                {screen === "api_key" ? (
                    <>
                        <div className="flex flex-col gap-3">
                            <CredentialBindingFields
                                value={binding}
                                onChange={setBindingDraft}
                                probe={state.probe}
                                disabled={busy}
                                invalid={state.status === "verify_failed"}
                                aria-describedby={
                                    state.status === "verify_failed" ? KEY_PROBLEM_ID : undefined
                                }
                            />
                            {binding.kind === "url" || hasUrlSecretPlaceholder(state.url) ? (
                                <HintedField
                                    label={t("entityUi.mcpJourney.serverUrl")}
                                    hint={urlSecretHint(binding)}
                                    error={urlProblem ?? undefined}
                                >
                                    <Input
                                        className="font-mono text-label"
                                        value={state.url}
                                        // A reconnect repairs one address and never
                                        // points a saved connection somewhere else.
                                        disabled={!!reconnect || busy}
                                        aria-label={t("entityUi.mcpJourney.serverUrl")}
                                        onChange={(event) => journey.editUrl(event.target.value)}
                                    />
                                </HintedField>
                            ) : null}
                            {binding.prefix === "Basic" ? (
                                <BasicCredentialHelper
                                    disabled={busy}
                                    onCreateSecret={openSecretDrawer}
                                />
                            ) : null}
                            <Field
                                label={t("entityUi.mcpJourney.projectSecret")}
                                invalid={state.status === "verify_failed"}
                                labelEnd={
                                    <NewSecretButton
                                        disabled={busy || !credentialBindingComplete(binding)}
                                        onClick={() => openSecretDrawer()}
                                    />
                                }
                            >
                                <SecretSelect
                                    value={secretSlug}
                                    onChange={setSecretSlug}
                                    secrets={namedSecrets}
                                    disabled={busy}
                                    invalid={state.status === "verify_failed"}
                                    aria-describedby={
                                        state.status === "verify_failed"
                                            ? KEY_PROBLEM_ID
                                            : undefined
                                    }
                                    canCreate={credentialBindingComplete(binding)}
                                    onCreate={() => openSecretDrawer()}
                                />
                            </Field>
                        </div>
                        <span className="-mt-2 block text-meta leading-normal text-muted-foreground">
                            {secretHelpFor(binding.kind)}
                        </span>
                    </>
                ) : null}

                {screen === "api_key" && state.status === "verify_failed" ? (
                    <InlineError
                        id={KEY_PROBLEM_ID}
                        headline={keyRejectedHeadlineFor(refusedStatus)}
                        className="-mt-2"
                    >
                        {/* The server's own words, where it wrote any. Deleting them left
                                    static copy around a number, which on a typed gateway refusal
                                    threw away the only account of what went wrong; the sentence
                                    that made deleting them look right was our own client's "did
                                    not answer initialize", and that failure no longer reaches
                                    this screen at all (round 4, D133 reopened). */}
                        {state.error} {keyRejectedAdviceFor(challengeScheme, binding)}
                    </InlineError>
                ) : null}

                {screen === "no_auth" && state.status === "verify_failed" ? (
                    <InlineError headline={keyRefusedWithoutKeyFor(refusedStatus)}>
                        {state.error} {t("entityUi.mcpJourney.noKeyRefusedAdvice")}
                    </InlineError>
                ) : null}

                {screen === "waiting" ? (
                    <WaitingCard
                        title={
                            sealed ? null : t("entityUi.mcpJourney.waitingFor", {name: state.name})
                        }
                        body={
                            sealed
                                ? t("entityUi.mcpJourney.savingBody")
                                : t("entityUi.mcpJourney.waitingBody")
                        }
                    >
                        {sealed ? null : (
                            <div className="flex items-center gap-4 text-meta">
                                <Button
                                    variant="link"
                                    size="xs"
                                    className="px-0 text-meta"
                                    onClick={() => consentPopupRef.current?.focus()}
                                >
                                    {t("entityUi.mcpJourney.openWindowAgain")}
                                </Button>
                                <Button
                                    variant="link"
                                    size="xs"
                                    className="px-0 text-meta text-muted-foreground"
                                    onClick={() => {
                                        closeConsentPopup()
                                        // A reconnect has no screen behind this one, so
                                        // for one the only way back is out.
                                        if (state.probe) journey.cancelConsent()
                                        else handleClose()
                                    }}
                                >
                                    {t("entityUi.mcpJourney.cancel")}
                                </Button>
                            </div>
                        )}
                    </WaitingCard>
                ) : null}

                {screen === "oauth" && state.savedOauthConfig === "failed" ? (
                    <InlineError headline={null}>
                        {t("entityUi.mcpJourney.savedOauthUnreadable")}
                    </InlineError>
                ) : null}

                {screen === "oauth" && isConsentRefusal(state.status) ? (
                    <InlineError headline={null}>
                        {state.status === "consent_cancelled"
                            ? t("entityUi.mcpJourney.consentCancelled", {name: state.name})
                            : state.error}
                    </InlineError>
                ) : null}

                {state.status === "create_failed" ? (
                    <InlineError headline={null}>{state.error}</InlineError>
                ) : null}
            </ViewStep>

            {secretDrawerMounted ? (
                <CreateSecretDrawer
                    open={creatingSecret}
                    onClose={() => {
                        setCreatingSecret(false)
                        setSecretSeed(undefined)
                    }}
                    headerName={secretFor === "key" ? (binding.name ?? undefined) : undefined}
                    serverName={state.name}
                    nameSuffix={secretFor === "oauth_client" ? "OAUTH_CLIENT_SECRET" : "API_KEY"}
                    initialValue={secretSeed}
                    onCreated={(row) =>
                        secretFor === "oauth_client"
                            ? setCreatedClientSecretSlug(row.slug)
                            : setSecretSlug(row.slug)
                    }
                />
            ) : null}
        </div>
    )
    return {
        title,
        body,
        screen,
        busy,
        sealed,
        confirm,
        canConfirm: confirmReady,
        confirmBlockedReason,
        confirmLabel: t(confirmLabel(screen, state)),
        confirmOpensWindow: screen === "oauth" && !isConsentRefusal(state.status),
        handleClose,
        abandon,
    }
}

const isConsentRefusal = (status: McpJourneyState["status"]) =>
    status === "consent_cancelled" || status === "consent_failed" || status === "scopes_failed"

/** What the trailing button says, by screen and by whether it is a second attempt. */
const confirmLabel = (screen: Screen, state: McpJourneyState): JourneyKey => {
    // The address checks itself; the action is Connect from the start (canvas F03 f5).
    if (screen === "url") return "entityUi.mcpJourney.connect"
    if (screen === "oauth" && state.savedOauthConfig === "failed")
        return "entityUi.mcpJourney.tryAgain"
    if (screen === "url_failed") return "entityUi.mcpJourney.tryAgain"
    if (isConsentRefusal(state.status)) return "entityUi.mcpJourney.tryAgain"
    if (state.status === "verify_failed" || state.status === "create_failed")
        return "entityUi.mcpJourney.tryAgain"
    return "entityUi.mcpJourney.connect"
}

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

/**
 * The failure box: a sentence in the error fill, with the first clause carrying the weight.
 *
 * It is the kit's Alert with the spec's fill, rather than a box of its own, so a change to
 * how this product draws a refusal reaches it.
 */
const InlineError = ({
    headline,
    children,
    className,
    id,
}: {
    headline: string | null
    children: React.ReactNode
    className?: string
    /** Set where a field points `aria-describedby` at this box. */
    id?: string
}) => {
    // A browser leaves a text node that holds only a space out of the accessible description,
    // which then read the headline and the body as one word ("(401).This server"). So the
    // body's leading text is written as one string that carries the spaces around it.
    const nodes = Array.isArray(children) ? children : [children]
    const textEnd = nodes.findIndex((node) => typeof node !== "string")
    const leading = nodes
        .slice(0, textEnd === -1 ? undefined : textEnd)
        .join("")
        .replace(/\s+/g, " ")
        .trim()
    const rest = textEnd === -1 ? [] : nodes.slice(textEnd)
    const text = `${headline ? " " : ""}${leading}${rest.length ? " " : ""}`
    return (
        <Alert
            id={id}
            type="error"
            showIcon
            icon={<WarningCircle size={16} />}
            className={`items-start border-destructive/40 bg-destructive/10 px-3 py-2.5 ${className ?? ""}`}
            message={
                <span className="text-meta font-normal leading-normal text-muted-foreground">
                    {headline ? (
                        <span className="font-medium text-foreground">{headline}</span>
                    ) : null}
                    {text}
                    {rest}
                </span>
            }
        />
    )
}

const WaitingCard = ({
    title,
    body,
    children,
}: {
    title: string | null
    body: string
    children?: React.ReactNode
}) => (
    <div
        className="flex flex-col items-center gap-3 px-0 py-6 text-center"
        role="status"
        data-testid="mcp-connect-waiting"
    >
        <Spinner aria-hidden size="large" className="text-muted-foreground" />
        {title ? <p className="m-0 text-body font-medium text-foreground">{title}</p> : null}
        <p className="m-0 max-w-[300px] text-meta leading-normal text-muted-foreground">{body}</p>
        {children}
    </div>
)

/**
 * The project-secret picker.
 *
 * The create action is a Button and not a SelectItem, because it is an action rather than a
 * value. Without it a project with no secret yet is a dead end on the only field that can
 * finish this screen.
 */
const SecretSelect = ({
    label,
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
    /** The accessible name, which is the field's. */
    label?: string
    value: string
    onChange: (slug: string) => void
    secrets: {id?: string | null; slug?: string | null; name?: string | null}[]
    invalid?: boolean
    /** Held while a check is in flight, like every other control on this screen. */
    disabled?: boolean
    canCreate: boolean
    onCreate: () => void
    /**
     * Injected by `Field`, which generates one when the child has none and points its
     * label's `htmlFor` at it. A child that drops it leaves the label associated with
     * nothing, which is the association `Field` exists to guarantee (round 4, D104).
     */
    id?: string
    /** Injected the same way, and by the screens that name an error box of their own. */
    "aria-describedby"?: string
}) => {
    const t = useT(mcpJourneyCatalog)
    const [selectOpen, setSelectOpen] = useState(false)
    const options = secrets.filter((secret) => !!secret.slug)

    return (
        <Select
            value={value || undefined}
            onValueChange={onChange}
            open={selectOpen}
            onOpenChange={setSelectOpen}
        >
            <SelectTrigger
                id={id}
                className="w-full"
                disabled={disabled}
                aria-label={label ?? t("entityUi.mcpJourney.projectSecret")}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
            >
                <SelectValue placeholder={t("entityUi.mcpJourney.selectProjectSecret")} />
            </SelectTrigger>
            <SelectContent>
                {options.length === 0 ? (
                    <div className="px-3 py-input-y-ghost text-field-md text-muted-foreground">
                        {t("entityUi.mcpJourney.noProjectSecrets")}
                    </div>
                ) : (
                    options.map((secret) => (
                        <SelectItem key={secret.slug} value={secret.slug as string}>
                            {secret.name || t("entityUi.mcpJourney.unnamedSecret")}
                        </SelectItem>
                    ))
                )}
                <SelectSeparator />
                <Button
                    variant="ghost"
                    disabled={!canCreate || disabled}
                    onClick={() => {
                        setSelectOpen(false)
                        onCreate()
                    }}
                    className="min-h-control w-full justify-start gap-2 rounded-control-sm px-3 py-1 text-field-md font-normal"
                >
                    <Plus size={14} className="shrink-0" />
                    {t("entityUi.mcpJourney.createSecret")}
                </Button>
            </SelectContent>
        </Select>
    )
}

/**
 * While the address is checked: the result card, Name, Owner and Authentication in their
 * loaded places and heights (STATE-02). The mode's own fields depend on the answer, so stop there.
 */
function ProbeSkeleton({owner, inputClass}: {owner: boolean; inputClass?: string}) {
    return (
        <div aria-hidden className="contents">
            <div className="flex h-10 items-center gap-2 rounded-lg bg-muted px-3">
                <SkeletonBlock className="size-4 rounded-sm" />
                <SkeletonBlock className="h-3 w-48" />
                <SkeletonBlock className="ml-auto h-3 w-12" />
            </div>
            <SkeletonField label="w-10">
                <SkeletonBlock className={cn("h-control rounded-md", inputClass)} />
            </SkeletonField>
            {owner ? (
                <SkeletonField label="w-12">
                    <SkeletonChoiceSwitch />
                </SkeletonField>
            ) : null}
            <SkeletonField label="w-24">
                <div className="flex h-10 gap-0.5 rounded-lg bg-secondary p-0.5">
                    {[0, 1, 2].map((i) => (
                        <div key={i} className="flex flex-1 items-center px-2.5">
                            <SkeletonBlock className="h-3 w-14" />
                        </div>
                    ))}
                </div>
            </SkeletonField>
        </div>
    )
}
