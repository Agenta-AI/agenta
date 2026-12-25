import {useRef} from "react"

import type {ProviderFieldConfig} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"
import {PASSWORD_MANAGER_OPT_OUT, SecretField} from "@agenta/ui/composed"
import {Field, Input, Textarea} from "@agenta/ui/ui"

import {translateProviderField} from "./providerFieldText"

/** A field whose value is a secret: the vault never returns it. */
export const isSecretField = (field: ProviderFieldConfig): boolean =>
    field.attributes?.kind === "json" ||
    (field.attributes?.kind === "text" && field.attributes.type === "password")

export interface CredentialFieldProps {
    field: ProviderFieldConfig
    kind: string
    /** The provider's name, for "Paste your … API key". */
    title: string
    /** One key is the whole credential: Agenta checks it on paste. */
    isStandard: boolean
    value: string
    /** `pasted`: the change came from a paste, which starts the check at once. */
    onChange: (next: string, pasted: boolean) => void
    /** The focus left the field. */
    onSettled: () => void
    /** The saved record holds a value the browser never gets: the field replaces it. */
    stored: boolean
    /** The end of the stored key ("sk-...a91F"). */
    keyPreview?: string | null
    /** The provider refused the key; the line with this id says so. */
    rejectedBy?: string
    disabled: boolean
    autoFocus: boolean
}

/** One field of a provider's credential, with its help in the "?" beside the label. */
export const CredentialField = ({
    field: declared,
    kind,
    title,
    isStandard,
    value,
    onChange,
    onSettled,
    stored,
    keyPreview,
    rejectedBy,
    disabled,
    autoFocus,
}: CredentialFieldProps) => {
    const t = useT(providerConnectionCatalog, providerKeyFormCatalog)
    const field = translateProviderField(declared, kind, {perKindLabels: true})
    const secret = isSecretField(field)
    const isKey = field.key === "apiKey"
    const block =
        field.attributes?.kind === "json" || field.attributes?.kind === "textarea"
            ? field.attributes
            : null
    const label = stored
        ? isKey
            ? t("entityUi.providerConnection.replaceKey")
            : t("entityUi.providerConnection.replaceField", {field: field.label})
        : isKey && kind === "custom"
          ? t("entityUi.providerKeyForm.apiKeyOptional")
          : field.key === "accessKey"
            ? t("entityUi.providerKeyForm.secretAccessKey")
            : field.label
    const placeholder =
        isKey && stored && keyPreview
            ? t("entityUi.providerKeyForm.replaceKeyPlaceholder", {preview: keyPreview})
            : isKey && !stored
              ? kind === "custom"
                  ? t("entityUi.providerKeyForm.pasteEndpointKey")
                  : t("entityUi.providerKeyForm.pasteKey", {provider: title})
              : (field.placeholder ?? "")
    const help = stored
        ? isKey
            ? t("entityUi.providerKeyForm.leaveBlank")
            : t("entityUi.providerConnection.savedValueKeep")
        : secret
          ? isStandard
              ? t("entityUi.providerKeyForm.keyHelp")
              : t("entityUi.providerKeyForm.secretHelp")
          : field.note

    const pasted = useRef(false)
    const change = (next: string) => {
        const fromPaste = pasted.current
        pasted.current = false
        onChange(next, fromPaste)
    }
    const input = {value, placeholder, disabled, "aria-describedby": rejectedBy}
    return (
        <div onPasteCapture={() => (pasted.current = true)} onBlur={onSettled}>
            <Field label={label} tooltip={help} invalid={Boolean(rejectedBy)}>
                {block ? (
                    <Textarea
                        {...input}
                        {...PASSWORD_MANAGER_OPT_OUT}
                        rows={10}
                        className="ph-no-capture font-mono text-code-sm"
                        spellCheck={false}
                        autoComplete="off"
                        autoFocus={autoFocus}
                        onChange={(event) => change(event.target.value)}
                    />
                ) : secret ? (
                    <SecretField {...input} autoFocus={autoFocus} onChange={change} />
                ) : (
                    <Input
                        {...input}
                        {...PASSWORD_MANAGER_OPT_OUT}
                        autoComplete="off"
                        autoFocus={autoFocus}
                        onChange={(event) => change(event.target.value)}
                    />
                )}
            </Field>
        </div>
    )
}
