/** Whose sign-in an MCP server runs under: each person's own, or the project's. */
import {useEffect, useId, useRef, useState} from "react"

import {USER_ACCOUNT_SOURCE, type AccountSource} from "@agenta/entities/accountChoice"
import {usePersonalMcpSignIn, type MCPEndpoint} from "@agenta/entities/mcpEndpoint"
import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpAccountCatalog from "@agenta/i18n/catalogs/entityUi.mcpAccount"
import {getInitials} from "@agenta/ui/components/presentational"
import {
    EmptyRow,
    GroupLabel,
    IconTile,
    ListGroup,
    ListRow,
    LoadingButton,
    PART,
    ScopeSwitch,
    SecretField,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {cn, Field} from "@agenta/ui/ui"
import {SignInIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {ItemAccountContext} from "../../../../accounts/useItemAccount"

import {mcpPersonalBlock} from "./mcpAccountSwitch"
import {NoPersonBanner} from "./NoPersonBanner"

export interface McpAccountBlockProps {
    endpoint: MCPEndpoint | undefined
    source: AccountSource
    onChange: (source: AccountSource) => void
    context: ItemAccountContext
    disabled?: boolean
    /** The server just refused the viewer's own sign-in, which still reads as ready. */
    signInRefused?: boolean
    /** The viewer's own sign-in changed. */
    onSignedIn?: () => void
}

export function McpAccountBlock({
    endpoint,
    source,
    onChange,
    context,
    disabled = false,
    signInRefused = false,
    onSignedIn,
}: McpAccountBlockProps) {
    const t = useT(mcpAccountCatalog)
    const access = useAtomValue(personalAccountsAccessAtom)
    const perPerson = source === USER_ACCOUNT_SOURCE
    // A server that takes no sign-in has no account to name.
    if (!perPerson && endpoint?.auth_mode === "none") return null

    const block = mcpPersonalBlock({
        source,
        personalAccounts: access === "on",
        authMode: endpoint?.auth_mode ?? undefined,
    })
    return (
        <>
            <ScopeSwitch
                value={perPerson ? "me" : "project"}
                levels={["me", "project"]}
                onChange={(next) => onChange(next === "me" ? USER_ACCOUNT_SOURCE : "agent")}
                blocked={
                    block === null
                        ? undefined
                        : {
                              me: t(
                                  block === "personal_off"
                                      ? "entityUi.mcpAccount.personalOff"
                                      : "entityUi.mcpAccount.noSignIn",
                              ),
                          }
                }
                disabled={disabled}
            />
            {perPerson ? <NoPersonBanner context={context} /> : null}
            {/* No sign-in for a viewer who may not edit, or who can hold no own sign-in. */}
            {perPerson && !disabled && endpoint && endpoint.user_sign_in !== undefined ? (
                <McpOwnSignIn endpoint={endpoint} refused={signInRefused} onSignedIn={onSignedIn} />
            ) : null}
        </>
    )
}

interface McpOwnSignInProps {
    endpoint: MCPEndpoint
    /** Over the block, where several servers stand together: the server's name. */
    label?: string
    refused?: boolean
    onSignedIn?: () => void
}

/** The viewer's own sign-in to a server, or the token it takes. */
export function McpOwnSignIn({refused = false, ...props}: McpOwnSignInProps) {
    const {endpoint} = props
    return endpoint.auth_mode === "api_key" && (!endpoint.user_sign_in?.is_ready || refused) ? (
        <YourToken {...props} />
    ) : (
        <YourSignIn {...props} refused={refused} />
    )
}

/** "SR" for "sam.rivera@example.com" and for "Sam Rivera". */
const initialsOf = (account: string) => getInitials(account.split("@")[0].replace(/[._-]+/g, " "))

/** The viewer's sign-in, which says when an attempt has worked. */
function useSignIn(onSignedIn: (() => void) | undefined) {
    const signIn = usePersonalMcpSignIn()
    const {pendingId, error} = signIn
    const wasPending = useRef(false)
    const latest = useRef(onSignedIn)
    latest.current = onSignedIn
    useEffect(() => {
        if (wasPending.current && pendingId === null && error === null) latest.current?.()
        wasPending.current = pendingId !== null
    }, [pendingId, error])
    return signIn
}

/** The viewer's own sign-in: signed in, expired, or not yet. */
function YourSignIn({endpoint, label: heading, refused, onSignedIn}: McpOwnSignInProps) {
    const t = useT(mcpAccountCatalog, commonCatalog)
    const {pendingId, error, signIn, signOut} = useSignIn(onSignedIn)
    const own = endpoint.user_sign_in
    const ready = own?.is_ready === true && !refused
    const action = {
        label: ready ? t("common.signOut") : t("common.signIn"),
        onSelect: () => (ready ? void signOut(endpoint) : signIn(endpoint)),
        busy: Boolean(endpoint.id) && pendingId === endpoint.id,
    }
    const button = (
        <LoadingButton variant="ghost" size="sm" loading={action.busy} onClick={action.onSelect}>
            {action.label}
        </LoadingButton>
    )
    const label = heading ?? t("entityUi.mcpAccount.yourSignIn")
    if (!own && !error)
        return (
            <div className={cn("flex min-w-0 flex-col", PART.labelGap)}>
                <GroupLabel>{label}</GroupLabel>
                <div className="flex min-w-0 items-center rounded-md bg-muted pr-1">
                    <div className="min-w-0 flex-1">
                        <EmptyRow icon={<SignInIcon />}>
                            {t("entityUi.mcpAccount.notSignedInYet")}
                        </EmptyRow>
                    </div>
                    {button}
                </div>
            </div>
        )
    const end: ListRowEnd = error
        ? {kind: "error", text: error, action}
        : ready
          ? {kind: "action", ...action}
          : {
                kind: "control",
                node: (
                    <span className="flex items-center gap-1">
                        <span className={cn("text-muted-foreground", PART.rowValue)}>
                            {t("entityUi.mcpAccount.expired")}
                        </span>
                        {button}
                    </span>
                ),
            }
    return (
        <ListGroup label={{children: label}}>
            <ListRow
                mark={
                    <IconTile>
                        {own?.account_name ? initialsOf(own.account_name) : <SignInIcon />}
                    </IconTile>
                }
                title={
                    own
                        ? own.account_name || t("entityUi.mcpAccount.signedIn")
                        : t("entityUi.mcpAccount.notSignedInYet")
                }
                end={end}
            />
        </ListGroup>
    )
}

/** The viewer's own token, for a server that takes one. */
function YourToken({endpoint, label: heading, onSignedIn}: McpOwnSignInProps) {
    const t = useT(mcpAccountCatalog, commonCatalog)
    const id = useId()
    const {pendingId, error, signInWithToken} = useSignIn(onSignedIn)
    const [token, setToken] = useState("")
    const placeholder = t("entityUi.mcpAccount.yourToken")
    const label = heading ?? placeholder
    const value = token.trim()
    return (
        <Field label={label} htmlFor={id} error={error}>
            <SecretField
                id={id}
                value={token}
                onChange={setToken}
                placeholder={placeholder}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                trailing={
                    <LoadingButton
                        variant="ghost"
                        size="sm"
                        disabled={!value}
                        loading={Boolean(endpoint.id) && pendingId === endpoint.id}
                        onClick={() => void signInWithToken(endpoint, value)}
                    >
                        {t("common.save")}
                    </LoadingButton>
                }
            />
        </Field>
    )
}
