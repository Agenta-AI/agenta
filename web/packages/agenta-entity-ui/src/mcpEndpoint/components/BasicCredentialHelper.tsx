/** Encodes a username and a password as the one secret an `Authorization: Basic` server needs. */
import {useState} from "react"

import {basicCredentialValue} from "@agenta/entities/mcpEndpoint"
import {useT} from "@agenta/i18n"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import {PasswordInput} from "@agenta/ui/composed"
import {Button, Field, Input} from "@agenta/ui/ui"

export interface BasicCredentialHelperProps {
    disabled?: boolean
    /** Called with the encoded value, to be saved as one project secret. */
    onCreateSecret: (value: string) => void
}

export const BasicCredentialHelper = ({disabled, onCreateSecret}: BasicCredentialHelperProps) => {
    const t = useT(mcpConnectCatalog)
    const [username, setUsername] = useState("")
    const [password, setPassword] = useState("")
    // Basic splits `username:password` at the first colon, so a colon in the username would
    // move part of it into the password. A password may hold one.
    const usernameHasColon = username.includes(":")

    return (
        <div className="flex flex-col gap-3 rounded-lg bg-muted p-3" data-testid="mcp-basic-helper">
            <Field
                label={t("entityUi.mcpConnect.username")}
                error={usernameHasColon ? t("entityUi.mcpConnect.usernameColon") : undefined}
            >
                <Input
                    placeholder={t("entityUi.mcpConnect.apiLogin")}
                    value={username}
                    disabled={disabled}
                    autoComplete="off"
                    onChange={(event) => setUsername(event.target.value)}
                />
            </Field>
            <Field
                label={t("entityUi.mcpConnect.password")}
                tooltip={t("entityUi.mcpConnect.basicHint")}
            >
                <PasswordInput
                    placeholder={t("entityUi.mcpConnect.apiPassword")}
                    value={password}
                    disabled={disabled}
                    autoComplete="new-password"
                    onChange={(event) => setPassword(event.target.value)}
                />
            </Field>
            <div>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || !username || !password || usernameHasColon}
                    onClick={() => {
                        onCreateSecret(basicCredentialValue(username, password))
                        setUsername("")
                        setPassword("")
                    }}
                >
                    {t("entityUi.mcpConnect.createSecret")}
                </Button>
            </div>
        </div>
    )
}
