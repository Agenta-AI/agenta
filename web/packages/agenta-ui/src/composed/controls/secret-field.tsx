import {useState, type ClipboardEvent, type Ref} from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {Eye, EyeSlash} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {Textarea, type TextareaProps} from "../../primitives/input"

import {PASSWORD_MANAGER_OPT_OUT} from "./password-manager-opt-out"

/** `id` and the aria attributes come from `Field` when the field has a visible label. */
export interface SecretFieldProps extends Pick<
    TextareaProps,
    "id" | "aria-label" | "aria-invalid" | "aria-describedby" | "autoFocus"
> {
    value: string
    onChange: (next: string) => void
    placeholder: string
    disabled?: boolean
    /** A value with no line breaks (a token): one line that scrolls sideways. */
    singleLine?: boolean
    fieldRef?: Ref<HTMLTextAreaElement>
}

/**
 * A secret's value: masked until the eye shows it (mono then). ↵ adds a line, as a private key
 * has lines. A paste into an empty field is trimmed.
 */
export function SecretField({
    value,
    onChange,
    placeholder,
    disabled,
    singleLine = false,
    fieldRef,
    ...field
}: SecretFieldProps) {
    const t = useT(uiControlsCatalog)
    const [shown, setShown] = useState(false)

    // A copied value often carries the terminal's newline, which would become part of the secret.
    const pasteTrimmed = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        if (value) return
        event.preventDefault()
        onChange(event.clipboardData.getData("text").trim())
    }

    return (
        <div className="ph-no-capture relative flex">
            <Textarea
                ref={fieldRef}
                {...PASSWORD_MANAGER_OPT_OUT}
                {...field}
                data-masked={!shown || undefined}
                rows={1}
                wrap={singleLine ? "off" : undefined}
                className={cn(
                    "min-h-control flex-1 resize-none py-1.5 pr-9",
                    singleLine
                        ? "h-control overflow-y-hidden [field-sizing:fixed] [scrollbar-width:none]"
                        : "max-h-24 [field-sizing:content]",
                    shown ? "font-mono text-code-sm" : "[-webkit-text-security:disc]",
                )}
                placeholder={placeholder}
                value={value}
                onChange={(event) =>
                    onChange(
                        singleLine
                            ? event.target.value.replace(/[\r\n]+/g, "")
                            : event.target.value,
                    )
                }
                onPaste={pasteTrimmed}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={disabled}
            />
            <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={shown ? t("ui.controls.hideValue") : t("ui.controls.showValue")}
                aria-pressed={shown}
                disabled={disabled}
                onClick={() => setShown((prev) => !prev)}
                className="absolute right-1.5 top-1.5 text-muted-foreground"
            >
                {shown ? <EyeSlash /> : <Eye />}
            </Button>
        </div>
    )
}
