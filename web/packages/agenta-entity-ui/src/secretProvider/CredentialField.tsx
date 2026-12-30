import {useRef} from "react"

import type {ProviderFieldConfig} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import providerConnectionCatalog from "@agenta/i18n/catalogs/entityUi.providerConnection"
import providerKeyFormCatalog from "@agenta/i18n/catalogs/entityUi.providerKeyForm"
import {PASSWORD_MANAGER_OPT_OUT, SecretField} from "@agenta/ui/composed"
import {useIsPanePhone} from "@agenta/ui/pane"
import {cn, Field, Input, Textarea} from "@agenta/ui/ui"

import {AwsRegionSelect} from "./AwsRegionSelect"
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
    /** `pasted`: a paste or a pick, which starts the check at once. */
    onChange: (next: string, pasted: boolean) => void
    /** What the form opened with. */
    openedWith: string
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

/** What a stored secret's field asks for: the vault never shows the value it replaces. */
const useStoredText = (field: ProviderFieldConfig, keyPreview: string | null | undefined) => {
    const t = useT(providerConnectionCatalog, providerKeyFormCatalog)
    const newKey = keyPreview
        ? t("entityUi.providerKeyForm.replaceKeyPlaceholder", {preview: keyPreview})
        : t("entityUi.providerKeyForm.pasteNewKey")
    const keep = t("entityUi.providerConnection.savedValueKeep")
    switch (field.key) {
        case "apiKey":
            return {
                label: t("entityUi.providerConnection.replaceKey"),
                placeholder: newKey,
                help: t("entityUi.providerKeyForm.leaveBlank"),
            }
        case "accessKeyId":
            return {
                label: t("entityUi.providerConnection.replaceAccessKeyId"),
                placeholder: newKey,
                help: keep,
            }
        case "accessKey":
            return {
                label: t("entityUi.providerConnection.replaceSecretAccessKey"),
                placeholder: t("entityUi.providerKeyForm.pasteNewSecret"),
                help: keep,
            }
        case "vertexCredentials":
            return {
                label: t("entityUi.providerConnection.replaceField", {field: field.label}),
                placeholder: t("entityUi.providerKeyForm.pasteNewCredentials"),
                help: keep,
            }
        default:
            return {
                label: t("entityUi.providerConnection.replaceField", {field: field.label}),
                placeholder: newKey,
                help: keep,
            }
    }
}

/** One field of a provider's credential. Help is in the "?"; a phone has the key's as a line. */
export const CredentialField = ({
    field: declared,
    kind,
    title,
    isStandard,
    value,
    openedWith,
    onChange,
    onSettled,
    stored,
    keyPreview,
    rejectedBy,
    disabled,
    autoFocus,
}: CredentialFieldProps) => {
    const t = useT(providerKeyFormCatalog)
    const phone = useIsPanePhone()
    const field = translateProviderField(declared, kind)
    const secret = isSecretField(field)
    const isKey = field.key === "apiKey"
    const storedText = useStoredText(field, keyPreview)
    const text = stored
        ? storedText
        : {
              label:
                  field.key === "accessKey"
                      ? t("entityUi.providerKeyForm.secretAccessKey")
                      : field.label,
              placeholder: !isKey
                  ? (field.placeholder ?? "")
                  : kind === "custom"
                    ? t("entityUi.providerKeyForm.pasteEndpointKey")
                    : t("entityUi.providerKeyForm.pasteKey", {provider: title}),
              help: !secret
                  ? field.note
                  : isStandard && !phone
                    ? t("entityUi.providerKeyForm.keyHelp")
                    : undefined,
          }
    const keyHelpLine = phone && !stored && isStandard && secret

    const pasted = useRef(false)
    const change = (next: string) => {
        const fromPaste = pasted.current
        pasted.current = false
        onChange(next, fromPaste)
    }
    const input = {
        value,
        placeholder: text.placeholder,
        disabled,
        "aria-describedby": rejectedBy,
        "aria-invalid": rejectedBy ? true : undefined,
    }
    return (
        <div
            className="flex min-w-0 flex-col gap-1.5"
            onPasteCapture={() => (pasted.current = true)}
            onBlur={onSettled}
        >
            <Field label={text.label} optional={isKey && kind === "custom"} tooltip={text.help}>
                {field.key === "region" ? (
                    <AwsRegionSelect
                        value={value}
                        saved={openedWith}
                        disabled={disabled}
                        onChange={(next) => onChange(next, true)}
                    />
                ) : field.attributes?.kind === "json" && !stored ? (
                    <Textarea
                        {...input}
                        {...PASSWORD_MANAGER_OPT_OUT}
                        className={cn("ph-no-capture h-40 resize-none", value && "font-mono")}
                        spellCheck={false}
                        autoComplete="off"
                        autoFocus={autoFocus}
                        onChange={(event) => change(event.target.value)}
                    />
                ) : secret && field.key !== "accessKeyId" ? (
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
            {keyHelpLine ? (
                <span className="text-meta font-normal text-muted-foreground">
                    {t("entityUi.providerKeyForm.keyHelpLine")}
                </span>
            ) : null}
        </div>
    )
}
