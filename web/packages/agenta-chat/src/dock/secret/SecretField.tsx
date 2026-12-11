import {useState, type ClipboardEvent, type Ref} from "react"

import {PASSWORD_MANAGER_OPT_OUT} from "@agenta/entity-ui/secret"
import {useT} from "@agenta/i18n"
import secretDockCatalog from "@agenta/i18n/catalogs/chat.secretDock"
import {cn} from "@agenta/ui/styles"
import {Button, Textarea} from "@agenta/ui/ui"
import {Eye, EyeSlash} from "@phosphor-icons/react"

/**
 * The secret's value: one 32px field, masked until the eye shows it (mono then). ↵ adds a line;
 * ⌘↵ reaches the dock's primary. A paste into an empty field is trimmed.
 */
export const SecretField = ({
    value,
    onChange,
    placeholder,
    disabled,
    fieldRef,
}: {
    value: string
    onChange: (next: string) => void
    placeholder: string
    disabled?: boolean
    fieldRef?: Ref<HTMLTextAreaElement>
}) => {
    const t = useT(secretDockCatalog)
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
                aria-label={t("chat.secretDock.valueLabel")}
                data-masked={!shown || undefined}
                rows={1}
                className={cn(
                    "max-h-24 min-h-control flex-1 resize-none py-1.5 pr-9 [field-sizing:content]",
                    shown ? "font-mono text-code-sm" : "[-webkit-text-security:disc]",
                )}
                placeholder={placeholder}
                value={value}
                onChange={(event) => onChange(event.target.value)}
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
                aria-label={shown ? t("chat.secretDock.hideValue") : t("chat.secretDock.showValue")}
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
