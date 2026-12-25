import {useRef, useState} from "react"

import {
    createTriggerConnection,
    fetchTriggerConnection,
    useTriggerConnectionsQuery,
} from "@agenta/entities/gatewayTrigger"
import {createT, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import triggerConnectCatalog from "@agenta/i18n/catalogs/entityUi.triggerConnect"
import {getAgentaApiUrl, getAgentaWebUrl, getHostQueryClient} from "@agenta/shared/api"
import {defaultConnectionName, generateDefaultSlug, randomAlphanumeric} from "@agenta/shared/utils"
import {Banner, LoadingButton} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Field,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"

import {consentPopupFeatures} from "../../shared/consentPopupFeatures"

const DEFAULT_PROVIDER = "composio"

// The popup warning fires from the submit handler, outside render.
const tNow = createT(triggerConnectCatalog)

type AuthMode = "oauth" | "api_key"

function authModes(schemes: readonly string[]): AuthMode[] {
    const has = (...words: string[]) =>
        schemes.some((scheme) => words.some((word) => scheme.toLowerCase().includes(word)))
    const modes: AuthMode[] = []
    if (has("oauth")) modes.push("oauth")
    if (has("api_key", "basic")) modes.push("api_key")
    return modes.length > 0 ? modes : ["oauth"]
}

/** Tools and triggers read the same connections: both lists load again. */
function invalidateConnections() {
    const client = getHostQueryClient()
    for (const queryKey of [
        ["triggers", "connections"],
        ["tools", "connections"],
        ["triggers", "catalog"],
    ])
        void client.invalidateQueries({queryKey})
}

const trustedOrigins = () => {
    const origins = new Set<string>([window.location.origin])
    for (const url of [getAgentaApiUrl(), getAgentaWebUrl()]) {
        if (url && URL.canParse(url)) origins.add(new URL(url).origin)
    }
    return origins
}

/** Resolves when the sign-in window says it is done, or closes. */
const signInDone = (popup: Window) =>
    new Promise<void>((resolve) => {
        const origins = trustedOrigins()
        const finish = () => {
            clearInterval(poll)
            window.removeEventListener("message", onMessage)
            resolve()
        }
        const onMessage = (event: MessageEvent) => {
            // One callback page serves tools and triggers.
            if (event.data?.type === "tools:oauth:complete" && origins.has(event.origin)) finish()
        }
        window.addEventListener("message", onMessage)
        const poll = setInterval(() => {
            if (popup.closed) finish()
        }, 1000)
    })

export interface TriggerConnectDialogProps {
    integration: {key: string; name: string; authSchemes: readonly string[]}
    onClose: () => void
    /** The new connection's id, when the server gave one. */
    onConnected: (connectionId: string | null) => void
}

/** Connects an app: a name, how to sign in when the app offers two ways, then its own window. */
export const TriggerConnectDialog = ({
    integration: {key, name: appName, authSchemes},
    onClose,
    onConnected,
}: TriggerConnectDialogProps) => {
    const t = useT(triggerConnectCatalog, commonCatalog)
    const toast = usePaneToast()
    const {connections} = useTriggerConnectionsQuery()
    const suffix = useRef(randomAlphanumeric(3))
    const modes = authModes(authSchemes)
    const [mode, setMode] = useState<AuthMode>(modes[0])
    // Null: not typed yet, so the suggestion follows the number of accounts.
    const [typed, setTyped] = useState<string | null>(null)
    const accounts = connections.filter(({integration_key}) => integration_key === key).length
    const name = typed ?? defaultConnectionName(appName, accounts)
    const [state, setState] = useState<"idle" | "name-missing" | "connecting" | "failed">("idle")
    const connecting = state === "connecting"

    const connect = async () => {
        if (!name.trim()) return setState("name-missing")
        setState("connecting")
        try {
            const {connection} = await createTriggerConnection({
                connection: {
                    // Derived, not typed. The API refuses a connection without one.
                    slug: generateDefaultSlug(name, suffix.current),
                    name: name.trim(),
                    provider_key: DEFAULT_PROVIDER,
                    integration_key: key,
                    data: {auth_scheme: mode},
                },
            })
            invalidateConnections()
            const redirect = (connection?.data as {redirect_url?: unknown} | undefined)
                ?.redirect_url
            if (typeof redirect === "string" && redirect) {
                const popup = window.open(redirect, "triggers_oauth", consentPopupFeatures(window))
                if (!popup) {
                    toast.show({
                        kind: "info",
                        text: tNow("entityUi.triggerConnect.popupBlocked"),
                    })
                    window.location.assign(redirect)
                    return
                }
                await signInDone(popup)
                window.focus()
                // The read makes the server ask the provider for the new state.
                if (connection?.id)
                    await fetchTriggerConnection(connection.id).catch(() => undefined)
                invalidateConnections()
            }
            onConnected(connection?.id ?? null)
        } catch {
            setState("failed")
        }
    }

    return (
        <Dialog open onOpenChange={(open) => (open || connecting ? undefined : onClose())}>
            <DialogContent className="max-w-120">
                <DialogHeader>
                    <DialogTitle>
                        {t("entityUi.triggerConnect.connectTo", {name: appName})}
                    </DialogTitle>
                    <DialogDescription>
                        {connecting
                            ? t("entityUi.triggerConnect.signInOpen", {name: appName})
                            : t("entityUi.triggerConnect.signInHint", {name: appName})}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {state === "failed" ? (
                        <Banner tone="destructive">
                            {t("entityUi.triggerConnect.connectFailed", {name: appName})}
                        </Banner>
                    ) : null}
                    <Field
                        label={t("entityUi.triggerConnect.name")}
                        tooltip={t("entityUi.triggerConnect.nameTip")}
                        required
                        error={
                            state === "name-missing"
                                ? t("entityUi.triggerConnect.nameMissing")
                                : undefined
                        }
                    >
                        <Input
                            placeholder={t("entityUi.triggerConnect.namePlaceholder", {
                                name: appName,
                            })}
                            value={name}
                            disabled={connecting}
                            onChange={(event) => {
                                setTyped(event.target.value)
                                setState("idle")
                            }}
                        />
                    </Field>
                    {modes.length > 1 ? (
                        <Field label={t("entityUi.triggerConnect.authMethod")}>
                            <Select
                                value={mode}
                                disabled={connecting}
                                onValueChange={(next) =>
                                    setMode(next === "api_key" ? "api_key" : "oauth")
                                }
                            >
                                <SelectTrigger>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {/* The protocol's name, the same in every language. */}
                                    {/* eslint-disable-next-line agenta-i18n/no-hardcoded-text */}
                                    <SelectItem value="oauth">OAuth</SelectItem>
                                    <SelectItem value="api_key">
                                        {t("entityUi.triggerConnect.apiKey")}
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </Field>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={connecting}>
                        {t("common.cancel")}
                    </Button>
                    <LoadingButton loading={connecting} onClick={() => void connect()}>
                        {t("entityUi.triggerConnect.connect")}
                    </LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
