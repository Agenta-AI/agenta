/**
 * useSecretForm — the single state machine behind every "create/edit named secret" surface.
 *
 * Lifted verbatim from the Settings `ConfigureSecretModal` so the Settings modal and the
 * in-flow MCP `CreateSecretDrawer` render the SAME form with zero duplicated logic. The chrome
 * (antd modal / Sheet) owns the Save button and wires it to `submit`/`saving`/`okDisabled`.
 */
import {useEffect, useMemo, useState} from "react"

import {
    useVaultSecret,
    CustomSecretFormat,
    type CustomSecretFormat as CustomSecretFormatType,
    type NamedSecretRow,
} from "@agenta/entities/secret"
import {createT} from "@agenta/i18n"
import secretFormCatalog from "@agenta/i18n/catalogs/entityUi.secretForm"
import {extractApiErrorMessage, slugifyBase} from "@agenta/shared/utils"
import {message} from "@agenta/ui/app-message"

import {ENV_NAME} from "../agentSecretRules"

import {buildSecretContent, parseFlatJson} from "./content"
import {objectToRows, rowsToObject, type KvRow} from "./primitives"

const t = createT(secretFormCatalog)

export type JsonView = "grid" | "json"

export interface SavedSecret {
    /** The vault row's id. */
    id?: string
    name: string
    slug: string
    format: CustomSecretFormatType
    defaultEnvVar?: string
}

export interface UseSecretFormOptions {
    /** Chrome open state — resets the fields on each open, matching the modal's effect. */
    open: boolean
    /** A row to edit; `null`/omitted → create mode. */
    initialSecret?: NamedSecretRow | null
    /** Create-mode seed for the name (e.g. derived from an MCP header name). */
    initialName?: string
    /** Create-mode seed for a text value (e.g. the MCP Basic helper's encoded credential). */
    initialValue?: string
    initialDefaultEnvVar?: string
    /** "user" creates the person's own secret; absent, the project's. */
    ownerKind?: "user"
    /** Called after a successful save with the persisted row. */
    onSaved?: (row: SavedSecret) => void
    /** No toasts: the host shows the outcome itself (`submit` resolves null, `slugError` names a clash). */
    silent?: boolean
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
    jsonView: JsonView
    jsonText: string
    jsonError: string | null
    duplicateKeys: Set<string>
    /** A duplicate key is visible and blocking in the JSON grid. */
    duplicateKeyError: boolean
    defaultEnvError: boolean
    /** The API refused the slug (taken); shown on the slug field. */
    slugError: string | null
    /** Editing a write-only secret: nothing is prefilled and blank keeps the stored value. */
    valueHidden: boolean
    /** Masked hint for the stored value, when the backend supplies one. */
    keyPreview?: string
    saving: boolean
    okDisabled: boolean
    onChangeName: (next: string) => void
    onChangeSlug: (next: string) => void
    onChangeFormat: (next: CustomSecretFormatType) => void
    setTextValue: (next: string) => void
    setDefaultEnvVar: (next: string) => void
    updateRow: (idx: number, patch: Partial<KvRow>) => void
    addRow: () => void
    removeRow: (idx: number) => void
    onSwitchToJson: () => void
    onSwitchToGrid: () => void
    setJsonText: (next: string) => void
    /** Saves the secret. Resolves the saved row, or null when nothing was saved. */
    submit: () => Promise<SavedSecret | null>
}

export function useSecretForm({
    open,
    initialSecret,
    initialName,
    initialValue,
    initialDefaultEnvVar,
    ownerKind,
    onSaved,
    silent = false,
}: UseSecretFormOptions): SecretFormController {
    // `handleModifyNamedSecret` already refetches the vault query, so no extra `mutate()`.
    const {handleModifyNamedSecret} = useVaultSecret()

    const [name, setName] = useState("")
    const [slug, setSlug] = useState("")
    const [slugTouched, setSlugTouched] = useState(false)
    const [format, setFormat] = useState<CustomSecretFormatType>(CustomSecretFormat.Text)
    const [textValue, setTextValue] = useState("")
    const [defaultEnvVar, setDefaultEnvVar] = useState("")
    const [kvRows, setKvRows] = useState<KvRow[]>([{key: "", value: ""}])
    const [jsonView, setJsonView] = useState<JsonView>("grid")
    const [jsonText, setJsonText] = useState("{}")
    const [jsonError, setJsonError] = useState<string | null>(null)
    const [slugError, setSlugError] = useState<string | null>(null)
    const [replacementSupplied, setReplacementSupplied] = useState(false)
    const [saving, setSaving] = useState(false)

    const isEditing = !!initialSecret?.id
    // A write-only record returns no content, so the form is replace-only.
    const valueHidden = isEditing && initialSecret?.writeOnly === true

    useEffect(() => {
        if (!open) {
            setTextValue("")
            setKvRows([{key: "", value: ""}])
            setJsonText("{}")
            setReplacementSupplied(false)
            return
        }
        setJsonView("grid")
        setJsonError(null)
        setJsonText("{}")
        setReplacementSupplied(false)
        setSlugTouched(false)
        setSlugError(null)
        if (initialSecret) {
            setName(initialSecret.name ?? "")
            setSlug(initialSecret.slug ?? "")
            setFormat(initialSecret.format)
            setDefaultEnvVar(initialSecret.defaultEnvVar ?? "")
            if (initialSecret.format === CustomSecretFormat.Json) {
                setTextValue("")
                setKvRows(
                    initialSecret.content == null
                        ? [{key: "", value: ""}]
                        : objectToRows(initialSecret.content),
                )
            } else {
                setTextValue(typeof initialSecret.content === "string" ? initialSecret.content : "")
                setKvRows([{key: "", value: ""}])
            }
        } else {
            const seededName = initialName ?? ""
            setName(seededName)
            setSlug(slugifyBase(seededName))
            setFormat(CustomSecretFormat.Text)
            setDefaultEnvVar(initialDefaultEnvVar ?? "")
            setTextValue(initialValue ?? "")
            setKvRows([{key: "", value: ""}])
        }
        // Key on the secret id so a re-created prop does not wipe what the user typed.
    }, [open, initialSecret?.id, initialName, initialValue, initialDefaultEnvVar])

    // On create, the slug auto-follows the name until the user edits it directly.
    const onChangeName = (next: string) => {
        setName(next)
        if (!isEditing && !slugTouched) {
            setSlug(slugifyBase(next))
            setSlugError(null)
        }
    }

    const onChangeSlug = (next: string) => {
        setSlugTouched(true)
        setSlug(slugifyBase(next))
        setSlugError(null)
    }

    const onChangeFormat = (next: CustomSecretFormatType) => {
        // Switching format clears rather than coercing, to avoid corrupting the value.
        const hasText = format === CustomSecretFormat.Text && textValue.trim().length > 0
        const hasKv = format === CustomSecretFormat.Json && kvRows.some((r) => r.key.trim())
        if (hasText || hasKv) {
            message.warning(t("entityUi.secretForm.switchFormatClears"))
        }
        setFormat(next)
        setTextValue("")
        setKvRows([{key: "", value: ""}])
        setJsonView("grid")
        setJsonError(null)
        setReplacementSupplied(false)
    }

    const onChangeTextValue = (next: string) => {
        setReplacementSupplied(true)
        setTextValue(next)
    }

    const updateRow = (idx: number, patch: Partial<KvRow>) => {
        setReplacementSupplied(true)
        setKvRows((rows) => rows.map((r, i) => (i === idx ? {...r, ...patch} : r)))
    }

    // Editing the raw JSON clears the last parse error (matches the Settings modal).
    const onChangeJsonText = (next: string) => {
        if (next !== jsonText) setReplacementSupplied(true)
        setJsonText(next)
        setJsonError(null)
    }

    const addRow = () => {
        setReplacementSupplied(true)
        setKvRows((rows) => [...rows, {key: "", value: ""}])
    }
    const removeRow = (idx: number) => {
        setReplacementSupplied(true)
        setKvRows((rows) => (rows.length === 1 ? rows : rows.filter((_, i) => i !== idx)))
    }

    // Grid -> JSON: serialize the native object so the editor shows real types.
    const onSwitchToJson = () => {
        setJsonText(JSON.stringify(rowsToObject(kvRows), null, 2))
        setJsonError(null)
        setJsonView("json")
    }

    // JSON -> Grid: parse, enforce flat-primitive shape, then hydrate the rows.
    const onSwitchToGrid = () => {
        const parsed = parseFlatJson(jsonText)
        if ("error" in parsed) {
            setJsonError(parsed.error)
            return
        }
        setKvRows(objectToRows(parsed.value))
        setJsonError(null)
        setJsonView("grid")
    }

    const notify = {
        error: (text: string) => void (silent || message.error(text)),
        success: (text: string) => void (silent || message.success(text)),
    }
    const submit = async (): Promise<SavedSecret | null> => {
        const trimmedName = name.trim()
        if (!trimmedName) {
            notify.error(t("entityUi.secretForm.nameRequired"))
            return null
        }
        const result = buildSecretContent({
            format,
            originalFormat: initialSecret?.format ?? CustomSecretFormat.Text,
            valueHidden,
            replacementSupplied,
            textValue,
            jsonView,
            jsonText,
            kvRows,
        })
        if ("error" in result) {
            // The JSON editor shows its error inline; other errors have no inline place.
            if (format === CustomSecretFormat.Json && jsonView === "json") {
                setJsonError(result.error)
            } else {
                notify.error(result.error)
            }
            return null
        }
        const content = result.content
        // `undefined` means "keep the stored value" on a write-only secret; only a supplied
        // value has to be non-empty.
        if (
            content !== undefined &&
            (typeof content === "string"
                ? !content.trim()
                : !content || Object.keys(content).length === 0)
        ) {
            notify.error(t("entityUi.secretForm.contentRequired"))
            return null
        }

        try {
            setSaving(true)
            // Slug is immutable: only sent on create. Resolved up front so the value handed
            // back to `onSaved` is the one that was actually sent.
            const createSlug = slug.trim() || slugifyBase(trimmedName)
            const savedDefaultEnvVar =
                format === CustomSecretFormat.Text ? defaultEnvVar.trim() || undefined : undefined
            const savedId = await handleModifyNamedSecret({
                ...(ownerKind ? {ownerKind} : {}),
                name: trimmedName,
                slug: isEditing ? undefined : createSlug,
                format,
                content,
                defaultEnvVar: savedDefaultEnvVar,
                id: initialSecret?.id,
            })
            // The vault owns the raw value now. Clear it before any attachment callback can run.
            setTextValue("")
            setKvRows([{key: "", value: ""}])
            setJsonText("{}")
            setReplacementSupplied(false)
            notify.success(t("entityUi.secretForm.saved"))
            const saved: SavedSecret = {
                id: savedId,
                name: trimmedName,
                slug: isEditing ? (initialSecret?.slug ?? "") : createSlug,
                format,
                defaultEnvVar: savedDefaultEnvVar,
            }
            onSaved?.(saved)
            return saved
        } catch (error) {
            const status = (error as {statusCode?: number})?.statusCode
            console.error("Secret save failed", {status})
            // A taken slug is the one refusal the person can fix here: show it on the slug (#6928).
            if (status === 409 && !isEditing) {
                setSlugError(extractApiErrorMessage(error))
            } else {
                notify.error(
                    status === 409
                        ? extractApiErrorMessage(error)
                        : t("entityUi.secretForm.saveFailed"),
                )
            }
            return null
        } finally {
            setSaving(false)
        }
    }

    // Keys (trimmed, non-empty) that appear on more than one row.
    const duplicateKeys = useMemo(() => {
        const seen = new Set<string>()
        const dupes = new Set<string>()
        for (const r of kvRows) {
            const k = r.key.trim()
            if (!k) continue
            if (seen.has(k)) dupes.add(k)
            seen.add(k)
        }
        return dupes
    }, [kvRows])

    // Only blocking in the grid: the JSON editor surfaces its own parse/shape errors.
    const duplicateKeyError =
        format === CustomSecretFormat.Json && jsonView === "grid" && duplicateKeys.size > 0

    const defaultEnvError =
        format === CustomSecretFormat.Text &&
        defaultEnvVar.length > 0 &&
        !ENV_NAME.test(defaultEnvVar)
    // The value as it would be saved: invalid or empty blocks Save before the click.
    const contentCheck = buildSecretContent({
        format,
        originalFormat: initialSecret?.format ?? CustomSecretFormat.Text,
        valueHidden,
        replacementSupplied,
        textValue,
        jsonView,
        jsonText,
        kvRows,
    })
    // A kept write-only value is not checked here; submit explains a format switch.
    const checksContent = !(valueHidden && !replacementSupplied)
    const contentBlocked =
        checksContent &&
        ("error" in contentCheck ||
            (typeof contentCheck.content === "string"
                ? !contentCheck.content.trim()
                : !contentCheck.content || Object.keys(contentCheck.content).length === 0))
    // The editor names a parse or shape error as it is typed, so a disabled Save has a reason.
    const liveJsonError =
        checksContent &&
        format === CustomSecretFormat.Json &&
        jsonView === "json" &&
        jsonText.trim() !== "{}" &&
        "error" in contentCheck
            ? contentCheck.error
            : null
    const okDisabled = duplicateKeyError || defaultEnvError || contentBlocked || Boolean(slugError)

    return {
        isEditing,
        personal: ownerKind === "user" || initialSecret?.ownerKind === "user",
        name,
        slug,
        format,
        textValue,
        defaultEnvVar,
        kvRows,
        jsonView,
        jsonText,
        jsonError: jsonError ?? liveJsonError,
        duplicateKeys,
        duplicateKeyError,
        defaultEnvError,
        slugError,
        valueHidden,
        keyPreview: initialSecret?.keyPreview,
        saving,
        okDisabled,
        onChangeName,
        onChangeSlug,
        onChangeFormat,
        setTextValue: onChangeTextValue,
        setDefaultEnvVar,
        updateRow,
        addRow,
        removeRow,
        onSwitchToJson,
        onSwitchToGrid,
        setJsonText: onChangeJsonText,
        submit,
    }
}
