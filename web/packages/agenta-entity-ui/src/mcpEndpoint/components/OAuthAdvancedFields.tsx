/**
 * An OAuth app of the person's own, and the scopes to ask for. A server that registers no clients
 * needs the app, so its fields leave Advanced and are required.
 */
import {useEffect, useRef, useState, type ReactElement} from "react"

import type {MCPTokenEndpointAuthMethod} from "@agenta/entities/mcpEndpoint"
import {useT, type CatalogKey} from "@agenta/i18n"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import {Banner, Disclosure, GroupLabel} from "@agenta/ui/composed"
import {usePaneToast} from "@agenta/ui/pane"
import {Button, Checkbox, Field, Input} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"
import {CheckIcon} from "@phosphor-icons/react"

import {ChoiceSelect} from "./ChoiceSelect"

const COPIED_MS = 2000

/** Catalog keys, translated where the options render. */
const AUTH_METHOD_LABEL: Record<
    MCPTokenEndpointAuthMethod,
    CatalogKey<typeof mcpConnectCatalog>
> = {
    client_secret_post: "entityUi.mcpConnect.authMethodPost",
    client_secret_basic: "entityUi.mcpConnect.authMethodBasic",
    none: "entityUi.mcpConnect.authMethodNone",
}

export interface OAuthAdvancedFieldsProps {
    clientId: string
    onClientIdChange: (clientId: string) => void
    /** The project-secret picker for the app's secret, labelled by this section. */
    clientSecret: ReactElement
    authMethod: MCPTokenEndpointAuthMethod
    onAuthMethodChange: (method: MCPTokenEndpointAuthMethod) => void
    /** Agenta's callback, as the API reports it. Absent until a probe has answered. */
    redirectUri: string | null
    scopesOffered: string[]
    scopesSelected: string[]
    onToggleScope: (scope: string) => void
    /** The server signs in only an app registered with it by hand. */
    needsOwnApp: boolean
    disabled?: boolean
}

export const OAuthAdvancedFields = ({
    clientId,
    onClientIdChange,
    clientSecret,
    authMethod,
    onAuthMethodChange,
    redirectUri,
    scopesOffered,
    scopesSelected,
    onToggleScope,
    needsOwnApp,
    disabled,
}: OAuthAdvancedFieldsProps) => {
    const t = useT(mcpConnectCatalog)
    const toast = usePaneToast()
    const hasClient = !!clientId.trim()
    const callbackRef = useRef<HTMLElement>(null)
    const [copied, setCopied] = useState(false)
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), COPIED_MS)
        return () => clearTimeout(timer)
    }, [copied])

    const copyCallback = async () => {
        if (!redirectUri) return
        if (await copyToClipboard(redirectUri)) return setCopied(true)
        // A page served over plain HTTP has no clipboard, so the URL is selected to copy by hand.
        if (callbackRef.current) window.getSelection()?.selectAllChildren(callbackRef.current)
        toast.show({kind: "error", text: t("entityUi.mcpConnect.copyByHand")})
    }

    // A server that registers no clients needs the app: its fields leave Advanced (required).
    const appFields = (
        <>
            {redirectUri ? (
                <Field label={t("entityUi.mcpConnect.callbackUrl")}>
                    <div className="flex h-control items-center gap-2 rounded-control border border-solid border-input pl-2.5 pr-1">
                        <code
                            ref={callbackRef}
                            className="min-w-0 flex-1 truncate font-mono text-code-sm text-foreground"
                            title={redirectUri}
                        >
                            {redirectUri}
                        </code>
                        <Button
                            variant="ghost"
                            size="xs"
                            className="text-label font-normal text-muted-foreground"
                            onClick={() => void copyCallback()}
                        >
                            {copied ? <CheckIcon data-icon="inline-start" /> : null}
                            {t(copied ? "entityUi.mcpConnect.copied" : "entityUi.mcpConnect.copy")}
                        </Button>
                    </div>
                </Field>
            ) : null}
            <Field
                label={t("entityUi.mcpConnect.clientId")}
                optional={!needsOwnApp}
                tooltip={needsOwnApp ? undefined : t("entityUi.mcpConnect.clientHelp")}
            >
                <Input
                    className="font-mono placeholder:font-sans"
                    placeholder={needsOwnApp ? t("entityUi.mcpConnect.clientId") : undefined}
                    value={clientId}
                    disabled={disabled}
                    onChange={(event) => onClientIdChange(event.target.value)}
                />
            </Field>
            {hasClient ? (
                <Field label={t("entityUi.mcpConnect.clientAuthentication")}>
                    <ChoiceSelect
                        value={authMethod}
                        options={{
                            client_secret_post: t(AUTH_METHOD_LABEL.client_secret_post),
                            client_secret_basic: t(AUTH_METHOD_LABEL.client_secret_basic),
                            none: t(AUTH_METHOD_LABEL.none),
                        }}
                        disabled={disabled}
                        onChange={onAuthMethodChange}
                    />
                </Field>
            ) : null}
            {hasClient && authMethod === "none" ? null : (
                <Field label={t("entityUi.mcpConnect.clientSecret")}>{clientSecret}</Field>
            )}
        </>
    )

    const scopes =
        scopesOffered.length > 0 ? (
            <Field label={t("entityUi.mcpConnect.scopes")}>
                <div
                    role="group"
                    aria-label={t("entityUi.mcpConnect.scopes")}
                    className="flex flex-col"
                >
                    {scopesOffered.map((scope) => (
                        <label
                            key={scope}
                            className="flex min-h-9 cursor-pointer items-center gap-2 font-mono text-label font-normal text-foreground"
                        >
                            <Checkbox
                                checked={scopesSelected.includes(scope)}
                                disabled={disabled}
                                onCheckedChange={() => onToggleScope(scope)}
                            />
                            {scope}
                        </label>
                    ))}
                </div>
            </Field>
        ) : null

    return (
        <>
            {needsOwnApp ? (
                <>
                    <Banner tone="info">{t("entityUi.mcpConnect.ownOauthAppNotice")}</Banner>
                    <div className="flex flex-col gap-1">
                        <GroupLabel>{t("entityUi.mcpConnect.oauthApp")}</GroupLabel>
                        <div className="flex flex-col gap-4">{appFields}</div>
                    </div>
                </>
            ) : null}
            {/* With nothing optional left, Advanced is not drawn. */}
            {!needsOwnApp || scopes ? (
                <Disclosure label={t("entityUi.mcpConnect.advanced")}>
                    <div className="flex flex-col gap-4">
                        {needsOwnApp ? null : appFields}
                        {scopes}
                    </div>
                </Disclosure>
            ) : null}
        </>
    )
}
