/**
 * useSecretForm: the one state of "create or edit a named secret", for the Settings dialog, the
 * New secret view, the attach form and the chat's secret dock. The host owns the Save button and
 * says how a save ended.
 */
import {useEffect, useState} from "react"

import {
    useVaultSecret,
    CustomSecretFormat,
    type CustomSecretFormat as CustomSecretFormatType,
    type NamedSecretRow,
} from "@agenta/entities/secret"
import {useT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {extractApiErrorMessage, slugifyBase} from "@agenta/shared/utils"
import deepEqual from "fast-deep-equal"

import {ENV_NAME} from "../agentSecretRules"

import {duplicateRowKeys, readSecretContent} from "./content"
import {EMPTY_ROW, isNumberMissing, objectToRows, type KvRow} from "./primitives"

export interface SavedSecret {
    /** The vault row's id. */
    id?: string
    name: string
    slug: string
    format: CustomSecretFormatType
    defaultEnvVar?: string
}

/** How a save ended. "slug-taken" shows on the slug already, so the host says nothing more. */
export type SecretSaveResult =
    | {kind: "saved"; secret: SavedSecret}
    | {kind: "slug-taken"}
    | {kind: "failed"; reason?: string}

export interface UseSecretFormOptions {
    /** Host open state: each opening starts from the secret, or from the seeds. */
    open: boolean
    /** A row to edit; `null` or absent creates one. */
    initialSecret?: NamedSecretRow | null
    /** The name of a new secret (an MCP server's, or what the agent asked for). */
    initialName?: string
    /** The value of a new text secret (the MCP Basic helper's encoded credential). */
    initialValue?: string
    initialDefaultEnvVar?: string
    /** "user" creates the person's own secret; absent, the project's. */
    ownerKind?: "user"
}

export interface SecretFormController {
    isEditing: boolean
    /** The secret is the person's own, not the project's. */
    personal: boolean
    name: string
    slug: string
    format: CustomSecretFormatType
    textValue: string
    defaultEnvVar: string
    kvRows: KvRow[]
    duplicateKeys: Set<string>
    defaultEnvError: boolean
    /** The API refused the slug (taken); shown on the slug field. */
    slugError: string | null
    /** The value is empty because the format changed, and has to be entered again. */
    formatCleared: boolean
    /** Editing a write-only secret: nothing is prefilled and blank keeps the stored value. */
    valueHidden: boolean
    /** Masked hint for the stored value, when the backend supplies one. */
    keyPreview?: string
    saving: boolean
    /** The form differs from what it opened with. */
    dirty: boolean
    /** What the form still needs before it can save, or null. */
    blocked: string | null
    canSave: boolean
    onChangeName: (next: string) => void
    onChangeSlug: (next: string) => void
    onChangeFormat: (next: CustomSecretFormatType) => void
    setTextValue: (next: string) => void
    setDefaultEnvVar: (next: string) => void
    updateRow: (idx: number, patch: Partial<KvRow>) => void
    addRow: () => void
    removeRow: (idx: number) => void
    submit: () => Promise<SecretSaveResult>
}

interface OpeningFields {
    name: string
    slug: string
    format: CustomSecretFormatType
    textValue: string
    defaultEnvVar: string
    kvRows: KvRow[]
}

/** "sentry-api-key" for "SENTRY_API_KEY". */
const slugOfName = (name: string) => slugifyBase(name.replace(/_/g, "-"))

const openingFields = ({
    initialSecret,
    initialName = "",
    initialValue = "",
    initialDefaultEnvVar = "",
}: UseSecretFormOptions): OpeningFields =>
    initialSecret
        ? {
              name: initialSecret.name ?? "",
              slug: initialSecret.slug ?? "",
              format: initialSecret.format,
              textValue: typeof initialSecret.content === "string" ? initialSecret.content : "",
              defaultEnvVar: initialSecret.defaultEnvVar ?? "",
              kvRows: objectToRows(initialSecret.content),
          }
        : {
              name: initialName,
              slug: slugOfName(initialName),
              format: CustomSecretFormat.Text,
              textValue: initialValue,
              defaultEnvVar: initialDefaultEnvVar,
              kvRows: [],
          }

/** Rows as the person sees them; a row with a value and no key yet still counts. */
const filledRows = (rows: KvRow[]) =>
    rows.filter((row) => row.key.trim() || row.type !== "string" || row.text !== "")

export function useSecretForm(options: UseSecretFormOptions): SecretFormController {
    const t = useT(secretFormCatalog)
    const {open, initialSecret, initialName, initialValue, initialDefaultEnvVar, ownerKind} =
        options
    // `handleModifyNamedSecret` already refetches the vault query, so no extra `mutate()`.
    const {handleModifyNamedSecret} = useVaultSecret()

    // What the form opened with; `dirty` compares against it.
    const [opening, setOpening] = useState(() => openingFields(options))
    const [name, setName] = useState(opening.name)
    const [slug, setSlug] = useState(opening.slug)
    const [slugTouched, setSlugTouched] = useState(false)
    const [format, setFormat] = useState(opening.format)
    const [textValue, setTextValue] = useState(opening.textValue)
    const [defaultEnvVar, setDefaultEnvVar] = useState(opening.defaultEnvVar)
    const [kvRows, setKvRows] = useState(opening.kvRows)
    const [formatCleared, setFormatCleared] = useState(false)
    const [slugError, setSlugError] = useState<string | null>(null)
    const [replacementSupplied, setReplacementSupplied] = useState(false)
    const [saving, setSaving] = useState(false)

    const isEditing = !!initialSecret?.id
    // A write-only record returns no content, so the form is replace-only.
    const valueHidden = isEditing && initialSecret?.writeOnly === true

    const clearValue = () => {
        setTextValue("")
        setKvRows([])
        setReplacementSupplied(false)
    }

    useEffect(() => {
        if (!open) {
            clearValue()
            return
        }
        const next = openingFields(options)
        setOpening(next)
        setName(next.name)
        setSlug(next.slug)
        setSlugTouched(false)
        setSlugError(null)
        setFormat(next.format)
        setTextValue(next.textValue)
        setDefaultEnvVar(next.defaultEnvVar)
        setKvRows(next.kvRows)
        setFormatCleared(false)
        setReplacementSupplied(false)
        // Key on the secret id so a re-created prop does not wipe what the user typed.
    }, [open, initialSecret?.id, initialName, initialValue, initialDefaultEnvVar])

    // On create, the slug auto-follows the name until the user edits it directly.
    const onChangeName = (next: string) => {
        setName(next)
        if (!isEditing && !slugTouched) {
            setSlug(slugOfName(next))
            setSlugError(null)
        }
    }

    const onChangeSlug = (next: string) => {
        setSlugTouched(true)
        setSlug(slugifyBase(next))
        setSlugError(null)
    }

    const onChangeFormat = (next: CustomSecretFormatType) => {
        if (next === format) return
        // Switching format clears rather than coercing, to avoid corrupting the value.
        const hadValue = Boolean(textValue.trim()) || filledRows(kvRows).length > 0
        setFormatCleared(hadValue || (valueHidden && next !== opening.format))
        setFormat(next)
        clearValue()
    }

    const editValue = () => {
        setReplacementSupplied(true)
        setFormatCleared(false)
    }
    const onChangeTextValue = (next: string) => {
        editValue()
        setTextValue(next)
    }
    const updateRow = (idx: number, patch: Partial<KvRow>) => {
        editValue()
        setKvRows((rows) => rows.map((r, i) => (i === idx ? {...r, ...patch} : r)))
    }
    const addRow = () => {
        editValue()
        setKvRows((rows) => [...rows, EMPTY_ROW])
    }
    const removeRow = (idx: number) => {
        editValue()
        setKvRows((rows) => rows.filter((_, i) => i !== idx))
    }

    const isText = format === CustomSecretFormat.Text
    const defaultEnvError = isText && defaultEnvVar.length > 0 && !ENV_NAME.test(defaultEnvVar)
    const value = readSecretContent({
        format,
        originalFormat: opening.format,
        valueHidden,
        replacementSupplied,
        textValue,
        kvRows,
    })
    const dirty =
        name !== opening.name ||
        format !== opening.format ||
        slugTouched ||
        (isText
            ? textValue !== opening.textValue || defaultEnvVar !== opening.defaultEnvVar
            : !deepEqual(filledRows(kvRows), filledRows(opening.kvRows)))
    const duplicateKeys = duplicateRowKeys(kvRows)
    const blockedReason = (): string | null => {
        if (!name.trim()) return t("entityUi.secretForm.missingName")
        if (slugError) return slugError
        if (!isText && duplicateKeys.size > 0) return t("entityUi.secretForm.duplicateKeys")
        if (!isText && kvRows.some(isNumberMissing)) return t("entityUi.secretForm.invalidNumber")
        if (value.kind === "incomplete") return t("entityUi.secretForm.missingValue")
        return defaultEnvError ? t("entityUi.secretForm.envInvalid") : null
    }
    const blocked = blockedReason()
    const canSave = !saving && blocked === null && (!isEditing || dirty)

    const submit = async (): Promise<SecretSaveResult> => {
        if (!canSave) return {kind: "failed"}
        const savedName = name.trim()
        // Slug is immutable: only sent on create, and handed back as it was sent.
        const createSlug = slug.trim() || slugOfName(savedName)
        const savedDefaultEnvVar = isText ? defaultEnvVar.trim() || undefined : undefined
        setSaving(true)
        try {
            const id = await handleModifyNamedSecret({
                ...(ownerKind ? {ownerKind} : {}),
                name: savedName,
                slug: isEditing ? undefined : createSlug,
                format,
                // Absent keeps the stored value of a write-only secret.
                content: value.kind === "replace" ? value.content : undefined,
                defaultEnvVar: savedDefaultEnvVar,
                id: initialSecret?.id,
            })
            // The vault owns the raw value now.
            clearValue()
            return {
                kind: "saved",
                secret: {
                    id,
                    name: savedName,
                    slug: isEditing ? opening.slug : createSlug,
                    format,
                    defaultEnvVar: savedDefaultEnvVar,
                },
            }
        } catch (error) {
            const status = (error as {statusCode?: number})?.statusCode
            console.error("Secret save failed", {status})
            if (status !== 409) return {kind: "failed"}
            // A taken slug is the one refusal the person can fix here: show it on the slug (#6928).
            if (isEditing) return {kind: "failed", reason: extractApiErrorMessage(error)}
            setSlugError(t("entityUi.secretForm.nameTaken"))
            return {kind: "slug-taken"}
        } finally {
            setSaving(false)
        }
    }

    return {
        isEditing,
        personal: ownerKind === "user" || initialSecret?.ownerKind === "user",
        name,
        slug,
        format,
        textValue,
        defaultEnvVar,
        kvRows,
        duplicateKeys,
        defaultEnvError,
        slugError,
        formatCleared,
        valueHidden,
        keyPreview: initialSecret?.keyPreview,
        saving,
        dirty,
        blocked,
        canSave,
        onChangeName,
        onChangeSlug,
        onChangeFormat,
        setTextValue: onChangeTextValue,
        setDefaultEnvVar,
        updateRow,
        addRow,
        removeRow,
        submit,
    }
}
