/** The connect form of an app: its fields, and the start of the connection. */
import {useCallback, useEffect, useRef, useState} from "react"

import {
    createToolConnection,
    fetchToolConnection,
    invalidateToolConnections,
    isConnectionValid,
    usePersonalToolConnections,
    useToolConnectionsQuery,
} from "@agenta/entities/gatewayTool"
import {isConflictError} from "@agenta/entities/session"
import {useT} from "@agenta/i18n"
import connectFormCatalog from "@agenta/i18n/catalogs/entityUi.connectForm"
import {generateDefaultSlug, randomAlphanumeric} from "@agenta/shared/utils"
import {usePaneToast} from "@agenta/ui/pane"
import {
    Field,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@agenta/ui/ui"
import type {ViewSaveResult} from "@agenta/ui/view-stack"

import {OwnerScopeField, type ConnectionOwner} from "../../accounts/OwnerScopeField"
import {useOwnerWord} from "../../accounts/ownerWords"
import {openToolAuthPopup} from "../utils/openToolAuthPopup"

const DEFAULT_PROVIDER = "composio"

type AuthMode = "oauth" | "api_key"

export interface ConnectFormInput {
    integrationKey: string
    integrationName: string
    authSchemes: string[]
    /**
     * Who may own the new connection; the first is the default. Two ask "Who can use it", one
     * is used without asking. Absent, the connection is the project's.
     */
    owners?: ConnectionOwner[]
    /** The connection exists and its sign-in, when it has one, ended: its slug and who owns it. */
    onCreated?: (created: CreatedConnection) => void
    /** The sign-in in the provider's window ended, and the connection is usable. */
    onSignedIn: () => void
}

/** The connection a connect form made. */
export interface CreatedConnection {
    slug: string
    owner: ConnectionOwner
}

function resolveAvailableModes(authSchemes: string[]): AuthMode[] {
    const modes: AuthMode[] = []
    if (authSchemes.some((s) => s.toLowerCase().includes("oauth"))) modes.push("oauth")
    if (
        authSchemes.some(
            (s) => s.toLowerCase().includes("api_key") || s.toLowerCase().includes("basic"),
        )
    )
        modes.push("api_key")
    if (modes.length === 0) modes.push("oauth")
    return modes
}

/**
 * The form state and the connect step. `submit` resolves true once the connection is made, or
 * "stay" when the provider's window opened: `signingIn` is then true until that window is done.
 */
export function useConnectForm({
    integrationKey,
    integrationName,
    authSchemes,
    owners,
    onCreated,
    onSignedIn,
}: ConnectFormInput) {
    const toast = usePaneToast()
    const [initialOwner] = useState<ConnectionOwner>(owners?.[0] ?? "project")
    const [chosenOwner, setOwner] = useState(initialOwner)
    // The allowed owners can change while the form is open (the switch was still loading):
    // a choice that is no longer allowed falls back to the first allowed owner.
    const owner = owners?.includes(chosenOwner) ? chosenOwner : (owners?.[0] ?? "project")
    /** The provider's window is open and the form waits for it. */
    const [signingIn, setSigningIn] = useState(false)
    // One suffix per form keeps the derived slug stable while the author edits the name.
    const slugSuffixRef = useRef(randomAlphanumeric(3))

    // The slug is derived, not authored. Still sent: the API 500s on a null one.
    const {connections: projectConnections} = useToolConnectionsQuery()
    const {connections: personalConnections} = usePersonalToolConnections()
    const connections = owner === "user" ? (personalConnections ?? []) : (projectConnections ?? [])
    const existingCount = connections.filter(
        (connection) => connection.integration_key === integrationKey,
    ).length
    const ownerWord = useOwnerWord()
    // "Snowflake (Personal)", then "Snowflake (Personal) 2": the owner the form has selected.
    const seedName = `${integrationName} (${ownerWord(owner)})${
        existingCount > 0 ? ` ${existingCount + 1}` : ""
    }`

    const [nameTouched, setNameTouched] = useState(false)
    // An open auth popup's listener and poll; stopped if the form unmounts first.
    const popupCleanupRef = useRef<(() => void) | null>(null)
    const mounted = useRef(true)
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
            popupCleanupRef.current?.()
        }
    }, [])
    const [typedName, setTypedName] = useState("")
    // The seed follows the connections count until the author types a name of their own.
    const name = nameTouched ? typedName : seedName
    /** The server refused the name: another connection uses it. */
    const [nameTaken, setNameTaken] = useState(false)
    const slug = generateDefaultSlug(
        name || integrationName || integrationKey,
        slugSuffixRef.current,
    )

    const availableModes = resolveAvailableModes(authSchemes)
    const [initialMode] = useState<AuthMode>(availableModes[0] || "oauth")
    const [selectedMode, setSelectedMode] = useState(initialMode)

    const setName = useCallback((next: string) => {
        setNameTouched(true)
        setTypedName(next)
        setNameTaken(false)
    }, [])

    const latest = useRef({onCreated, onSignedIn})
    latest.current = {onCreated, onSignedIn}
    const afterSignIn = useCallback(
        async (connectionId: string | null | undefined, created: CreatedConnection) => {
            popupCleanupRef.current = null
            // A read that fails says nothing about the sign-in; the list shows what it became.
            const read = connectionId
                ? await fetchToolConnection(connectionId).catch(() => null)
                : null
            invalidateToolConnections()
            if (!mounted.current) return
            if (!read?.connection || isConnectionValid(read.connection)) {
                latest.current.onCreated?.(created)
                latest.current.onSignedIn()
                return
            }
            // Cancelled: that connection stays pending, so the next try needs a slug of its own.
            slugSuffixRef.current = randomAlphanumeric(3)
            setSigningIn(false)
        },
        [],
    )

    const submit = useCallback(async (): Promise<ViewSaveResult> => {
        setNameTaken(false)
        try {
            const result = await createToolConnection(
                {
                    connection: {
                        slug,
                        name: name || slug,
                        provider_key: DEFAULT_PROVIDER,
                        integration_key: integrationKey,
                        data: {auth_scheme: selectedMode},
                    },
                },
                owner,
            )
            invalidateToolConnections()

            const redirectUrl = result.connection?.data?.redirect_url
            if (typeof redirectUrl !== "string" || !redirectUrl) {
                latest.current.onCreated?.({slug, owner})
                return true
            }
            // The provider runs the sign-in (OAuth and API key) in its own window. The form waits
            // until that window is done, then the connection is read once more.
            const connectionId = result.connection?.id
            popupCleanupRef.current = openToolAuthPopup(
                redirectUrl,
                () => void afterSignIn(connectionId, {slug, owner}),
                toast,
            )
            // Popup blocked: the sign-in continues in this tab, which leaves the page.
            if (!popupCleanupRef.current) return true
            setSigningIn(true)
            return "stay"
        } catch (error) {
            console.error("[ConnectForm] create connection failed", error)
            if (isConflictError(error)) {
                // Said at the name field, so the view shows no toast for it.
                setNameTaken(true)
                return "stay"
            }
            return false
        }
    }, [slug, name, selectedMode, integrationKey, owner, afterSignIn, toast])

    return {
        name,
        setName,
        nameTaken,
        owner,
        setOwner,
        owners,
        availableModes,
        selectedMode,
        setSelectedMode,
        signingIn,
        submit,
        nameMissing: !name.trim(),
        /** A field differs from what the form opened with; the filled-in name is not an edit. */
        dirty: name !== seedName || chosenOwner !== initialOwner || selectedMode !== initialMode,
    }
}

export type ConnectFormState = ReturnType<typeof useConnectForm>

/** Name, "Who can use it" and the auth method. */
export function ConnectFormFields({form}: {form: ConnectFormState}) {
    const t = useT(connectFormCatalog)
    const {owners} = form
    return (
        <>
            <Field
                label={t("entityUi.connectForm.name")}
                error={
                    form.nameMissing
                        ? t("entityUi.connectForm.required")
                        : form.nameTaken
                          ? t("entityUi.connectForm.nameTaken")
                          : null
                }
                reserveError
            >
                <Input
                    autoFocus
                    placeholder={t("entityUi.connectForm.namePlaceholder")}
                    value={form.name}
                    aria-invalid={form.nameMissing || form.nameTaken || undefined}
                    disabled={form.signingIn}
                    onChange={(event) => form.setName(event.target.value)}
                />
            </Field>
            {owners && owners.length > 1 ? (
                <OwnerScopeField
                    value={form.owner}
                    owners={owners}
                    onChange={form.setOwner}
                    disabled={form.signingIn}
                />
            ) : null}
            {form.availableModes.length > 1 ? (
                <Field label={t("entityUi.connectForm.authMethod")}>
                    <Select
                        value={form.selectedMode}
                        onValueChange={(next) =>
                            form.setSelectedMode(next === "api_key" ? "api_key" : "oauth")
                        }
                        disabled={form.signingIn}
                    >
                        <SelectTrigger className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {form.availableModes.map((mode) => (
                                <SelectItem key={mode} value={mode}>
                                    {/* "OAuth" is the protocol name, the same in every language. */}
                                    {/* eslint-disable-next-line agenta-i18n/no-hardcoded-text */}
                                    {mode === "oauth" ? "OAuth" : t("entityUi.connectForm.apiKey")}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
            ) : null}
        </>
    )
}
