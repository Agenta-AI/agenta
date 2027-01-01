import {useState, type ClipboardEvent, type ReactNode, type Ref} from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {Eye, EyeSlash} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {Button} from "../../primitives/button"
import {Textarea, type TextareaProps} from "../../primitives/input"
import {InputGroup} from "../../primitives/input-group"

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
    /** After the eye, inside the field: a small Save, or its spinner. */
    trailing?: ReactNode
}

/**
 * A secret's value: mono, and masked until the eye shows it. ↵ adds a line, as a private key
 * has lines. A paste into an empty field is trimmed.
 */
export function SecretField({
    value,
    onChange,
    placeholder,
    disabled,
    singleLine = false,
    fieldRef,
    trailing,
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

    // The eye stands beside the text, not over it: a long value scrolls, and its padding with it.
    return (
        <InputGroup className="ph-no-capture min-h-control in-data-[part-size=phone]:min-h-11">
            <Textarea
                ref={fieldRef}
                {...PASSWORD_MANAGER_OPT_OUT}
                {...field}
                data-slot="input-group-control"
                data-masked={!shown || undefined}
                variant="ghost"
                rows={1}
                wrap={singleLine ? "off" : undefined}
                className={cn(
                    // The group fades as one when it is off.
                    "min-h-0 flex-1 resize-none border-0 py-1 disabled:bg-transparent disabled:opacity-100 dark:disabled:bg-transparent",
                    singleLine
                        ? "overflow-y-hidden [field-sizing:fixed] [scrollbar-width:none]"
                        : "max-h-24 [field-sizing:content]",
                    // One look for the dots and the text, so the eye does not change the height.
                    value && "break-all font-mono text-body-sm",
                    !shown && "[-webkit-text-security:disc]",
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
                className="my-0.75 mr-1 shrink-0 self-start text-muted-foreground disabled:opacity-100 in-data-[part-size=phone]:my-2.25"
            >
                {shown ? <EyeSlash className="size-4" /> : <Eye className="size-4" />}
            </Button>
            {trailing ? (
                <span className="mr-0.5 flex h-7.5 shrink-0 items-center self-start in-data-[part-size=phone]:h-[var(--phone-field)]">
                    {trailing}
                </span>
            ) : null}
        </InputGroup>
    )
}
