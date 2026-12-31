/**
 * PromptDocumentUpload Component
 *
 * Drag-and-drop PDF upload with URL input support.
 * Supports file upload (PDF up to 8MB) and pasting document URLs.
 *
 * File-handling (validation, `FileReader`, drop-zone) lives in `usePromptFileUpload`;
 * this component owns the PDF-specific value sync + rendering.
 *
 * @example
 * ```tsx
 * import { PromptDocumentUpload } from '@agenta/ui/components/presentational'
 *
 * <PromptDocumentUpload
 *   onFileChange={(fileData, filename, format) => handleFile(fileData, filename, format)}
 *   onRemove={() => removeSlot()}
 * />
 * ```
 */

import {useEffect, useMemo, useState} from "react"

import {richText, useT} from "@agenta/i18n"
import uiChatCatalog from "@agenta/i18n/catalogs/ui.chat"
import {
    dataUriToObjectUrl,
    extractDataUriMimeType,
    isBase64,
    isSafeAttachmentMimeType,
} from "@agenta/shared/utils"
import {FileArchive, MinusCircle} from "@phosphor-icons/react"
import clsx from "clsx"

import {InputAffix} from "../../../composed/controls/input-affix"
import {Button} from "../../../primitives/button"

import {usePromptFileUpload} from "./usePromptFileUpload"

// ============================================================================
// TYPES
// ============================================================================

export interface PromptDocumentUploadProps {
    disabled?: boolean
    value?: string
    onFileChange: (fileData: string, filename: string, format: string) => void
    onRemove: () => void
}

// ============================================================================
// CONSTANTS
// ============================================================================

const MAX_FILE_SIZE = 8 * 1024 * 1024 // 8MB

// ============================================================================
// UTILITIES
// ============================================================================

// Only absolute http(s) URLs — plus the `blob:` URLs we mint for locally uploaded
// files — may be used as a link target. Anything else, `javascript:` above all, would
// turn text typed into the URL field into an executable link (CodeQL js/xss-through-dom).
const SAFE_URL_PATTERN = /^(?:blob:)?https?:\/\//i

const isUrl = (value: string): boolean => SAFE_URL_PATTERN.test(value)

// ============================================================================
// COMPONENT
// ============================================================================

const PromptDocumentUpload = ({
    disabled,
    value,
    onFileChange,
    onRemove,
}: PromptDocumentUploadProps) => {
    const t = useT(uiChatCatalog)
    const [rawValue, setRawValue] = useState("")

    const {
        uploadRef,
        error,
        setError,
        triggerUpload,
        handleFileInputChange,
        dropzoneProps,
        isDragging,
    } = usePromptFileUpload({
        maxSize: MAX_FILE_SIZE,
        sizeError: t("ui.chat.pdfTooLarge"),
        isTypeAllowed: (file) =>
            file.type === "application/pdf" || file.name?.toLowerCase().endsWith(".pdf"),
        typeError: t("ui.chat.unsupportedPdf"),
        disabled,
        onAccepted: (file, dataUrl) => {
            setRawValue(dataUrl)
            onFileChange(dataUrl, file.name, file.type)
        },
    })

    useEffect(() => {
        if (value === undefined) return
        setRawValue((prev) => (prev === value ? prev : value))
        setError("")
    }, [value, setError])

    const displayValue = useMemo(() => {
        if (!rawValue) return ""
        return isBase64(rawValue) ? dataUriToObjectUrl(rawValue) : rawValue
    }, [rawValue])

    const shouldDownload = useMemo(() => {
        if (!rawValue || !isBase64(rawValue)) return false
        return !isSafeAttachmentMimeType(extractDataUriMimeType(rawValue))
    }, [rawValue])

    // Parse before matching so scheme obfuscation (`java\tscript:`, leading control
    // characters, uppercase schemes) cannot slip past the pattern; an unparseable or
    // non-allowlisted value yields "" and no link is rendered at all.
    const safeHref = useMemo(() => {
        let normalized: string
        try {
            normalized = new URL(displayValue).href
        } catch {
            return ""
        }
        return SAFE_URL_PATTERN.test(normalized) ? normalized : ""
    }, [displayValue])

    return (
        <>
            <input
                ref={uploadRef}
                type="file"
                accept=".pdf,application/pdf"
                hidden
                onChange={handleFileInputChange}
            />

            {/* Native drop-zone (replaces antd Upload.Dragger — only drag-and-drop was
                used; click-to-open runs through the hidden input above). */}
            <div
                {...dropzoneProps}
                className={clsx(
                    // `box-border` is load-bearing: preflight is off, so without it the padding
                    // and border add to `w-full` and the row overflows its container by 14px
                    // (antd's own reset gave the Dragger border-box for free).
                    "w-full box-border flex items-center gap-4 py-2 pr-1 pl-2 rounded-md border border-solid",
                    error ? "border-destructive" : "border-border",
                    isDragging && !disabled && "border-primary",
                    disabled ? "cursor-not-allowed" : "cursor-pointer",
                )}
            >
                <div className="flex items-center gap-2 w-full">
                    <div className="flex items-start gap-4 w-full">
                        <FileArchive
                            size={48}
                            className={clsx(
                                displayValue
                                    ? "text-success"
                                    : error
                                      ? "text-destructive"
                                      : "text-muted-foreground",
                            )}
                        />
                        <div className="flex flex-col items-start gap-1 w-full">
                            <span className="text-meta">
                                {richText(t("ui.chat.dragPdf"), {
                                    link: (text) => (
                                        <Button
                                            variant="link"
                                            className="p-0 underline"
                                            onClick={triggerUpload}
                                        >
                                            {text}
                                        </Button>
                                    ),
                                })}
                            </span>
                            <InputAffix
                                disabled={disabled}
                                placeholder={t("ui.chat.optionalUrlDot")}
                                value={displayValue}
                                onChange={(e) => {
                                    const val = e.target.value.trim()
                                    setRawValue(val)
                                    setError("")
                                    if (val && isUrl(val)) {
                                        onFileChange(val, "document", "application/pdf")
                                    }
                                }}
                                type="url"
                                onClear={() => {
                                    setRawValue("")
                                }}
                                allowClear
                            />

                            {safeHref && (
                                <a
                                    href={safeHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    download={shouldDownload ? "" : undefined}
                                    className="text-start text-meta text-muted-foreground"
                                >
                                    {t("ui.chat.previewDocument")}
                                </a>
                            )}
                            {error && <span className="text-meta text-destructive">{error}</span>}
                        </div>
                    </div>
                    {/* `size="icon"` reproduces antd's implicit `.ant-btn-icon-only` sizing —
                        without it the default horizontal padding pushes this row past its
                        container and squeezes the URL input. */}
                    <Button
                        variant="ghost"
                        disabled={disabled}
                        size="icon"
                        onClick={(e) => {
                            e.stopPropagation()
                            onRemove()
                            setError("")
                        }}
                    >
                        <MinusCircle size={16} />
                    </Button>
                </div>
            </div>
        </>
    )
}

export default PromptDocumentUpload
