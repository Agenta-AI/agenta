/** Where an API key goes: Send as, its name, its prefix, and the line that shows what is sent. */
import {
    credentialBindingPreview,
    mcpChallengeScheme,
    type MCPCredentialBinding,
    type MCPServerProbe,
} from "@agenta/entities/mcpEndpoint"
import {richText, useT} from "@agenta/i18n"
import mcpConnectCatalog from "@agenta/i18n/catalogs/entityUi.mcpConnect"
import {Field, Input} from "@agenta/ui/ui"

import {ChoiceSelect} from "./ChoiceSelect"

type Kind = MCPCredentialBinding["kind"]
type PrefixChoice = "none" | "Bearer" | "Basic" | "custom"

/**
 * The menu entry a prefix reads back as. An empty string is Custom with nothing typed yet,
 * which `normalizeCredentialBinding` sends as no prefix.
 */
const prefixChoiceOf = (prefix: string | null | undefined): PrefixChoice => {
    if (prefix == null) return "none"
    if (prefix === "Bearer" || prefix === "Basic") return prefix
    return "custom"
}

const prefixFor = (choice: PrefixChoice): string | null => {
    if (choice === "none") return null
    if (choice === "custom") return ""
    return choice
}

export interface CredentialBindingFieldsProps {
    value: MCPCredentialBinding
    onChange: (binding: MCPCredentialBinding) => void
    /** What the server answered, for the scheme it asked for. */
    probe: MCPServerProbe | null
    disabled?: boolean
    /** The server refused the key, which marks the fields that sent it. */
    invalid?: boolean
    /** The refusal box, which the refused fields point at. */
    "aria-describedby"?: string
}

export const CredentialBindingFields = ({
    value,
    onChange,
    probe,
    disabled,
    invalid,
    "aria-describedby": describedBy,
}: CredentialBindingFieldsProps) => {
    const t = useT(mcpConnectCatalog)
    const kindLabel: Record<Kind, string> = {
        header: t("entityUi.mcpConnect.kindHeader"),
        query: t("entityUi.mcpConnect.kindQuery"),
        url: t("entityUi.mcpConnect.kindUrl"),
    }
    const prefixLabel: Record<PrefixChoice, string> = {
        none: t("entityUi.mcpConnect.prefixNone"),
        Bearer: "Bearer",
        Basic: "Basic",
        custom: t("entityUi.mcpConnect.prefixCustom"),
    }
    const prefixChoice = prefixChoiceOf(value.prefix)
    const scheme = mcpChallengeScheme(probe)
    const schemeDisagrees =
        !!scheme && scheme.toLowerCase() !== (value.prefix ?? "").trim().toLowerCase()
    const preview = credentialBindingPreview(value)
    const sentAs =
        preview || schemeDisagrees ? (
            <p className="m-0 text-meta text-muted-foreground">
                {preview
                    ? richText(t("entityUi.mcpConnect.sentAs", {preview}), {
                          code: (text) => <span className="font-mono">{text}</span>,
                      })
                    : null}
                {preview && schemeDisagrees ? ". " : null}
                {schemeDisagrees ? t("entityUi.mcpConnect.headerSchemeHint", {scheme}) : null}
            </p>
        ) : null
    const nameLabel =
        value.kind === "header"
            ? t("entityUi.mcpConnect.headerName")
            : t("entityUi.mcpConnect.parameterName")

    return (
        <>
            <Field label={t("entityUi.mcpConnect.sendAs")}>
                <ChoiceSelect
                    value={value.kind}
                    options={kindLabel}
                    disabled={disabled}
                    // Only a header takes a prefix (`normalizeCredentialBinding`).
                    onChange={(kind) =>
                        onChange({...value, kind, prefix: kind === "header" ? value.prefix : null})
                    }
                />
            </Field>
            {value.kind === "url" ? null : (
                <Field
                    label={nameLabel}
                    tooltip={
                        value.kind === "header" ? t("entityUi.mcpConnect.headerHelp") : undefined
                    }
                >
                    <Input
                        className="font-mono"
                        // Sample header and parameter names, not words to translate.
                        // eslint-disable-next-line agenta-i18n/no-hardcoded-text
                        placeholder={value.kind === "header" ? "Authorization" : "api_key"}
                        value={value.name ?? ""}
                        disabled={disabled}
                        aria-invalid={invalid || undefined}
                        aria-describedby={describedBy}
                        onChange={(event) => onChange({...value, name: event.target.value})}
                    />
                </Field>
            )}
            {value.kind === "header" ? (
                <div className="flex flex-col gap-1">
                    <Field label={t("entityUi.mcpConnect.prefix")}>
                        <ChoiceSelect
                            value={prefixChoice}
                            options={prefixLabel}
                            disabled={disabled}
                            onChange={(choice) => onChange({...value, prefix: prefixFor(choice)})}
                        />
                    </Field>
                    {prefixChoice === "custom" ? null : sentAs}
                </div>
            ) : value.kind === "query" ? (
                sentAs
            ) : null}
            {value.kind === "header" && prefixChoice === "custom" ? (
                <div className="flex flex-col gap-1">
                    <Field label={t("entityUi.mcpConnect.customPrefix")}>
                        <Input
                            className="font-mono"
                            value={value.prefix ?? ""}
                            disabled={disabled}
                            onChange={(event) => onChange({...value, prefix: event.target.value})}
                        />
                    </Field>
                    {sentAs}
                </div>
            ) : null}
        </>
    )
}
