import {useCallback, useEffect, useId, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SimpleTooltip} from "@agenta/ui/composed"
import {CheckIcon} from "@agenta/ui/icons"
import {
    cn,
    Field,
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"

const COPIED_MS = 2000

/** A copy that says so in place for two seconds. A refused copy leaves the text to select. */
export const useCopied = () => {
    // Counts the copies: a second one starts the two seconds again.
    const [copies, setCopies] = useState(0)
    useEffect(() => {
        if (!copies) return
        const timer = setTimeout(() => setCopies(0), COPIED_MS)
        return () => clearTimeout(timer)
    }, [copies])
    const copy = useCallback(async (text: string): Promise<boolean> => {
        const done = await copyToClipboard(text)
        if (done) setCopies((count) => count + 1)
        return done
    }, [])
    return {copied: copies > 0, copy}
}

export interface CopyFieldProps {
    label: string
    value: string
    /** Drawn before the value, and not copied ("POST"). */
    prefix?: string
    mono?: boolean
    /** The "?" beside the label. */
    tooltip?: ReactNode
    "data-testid"?: string
}

/** A value to take elsewhere: a read-only field with Copy at its end. */
export const CopyField = ({
    label,
    value,
    prefix,
    mono = false,
    tooltip,
    "data-testid": testId,
}: CopyFieldProps) => {
    const t = useT(commonCatalog)
    const id = useId()
    const {copied, copy} = useCopied()
    return (
        <Field label={label} tooltip={tooltip} htmlFor={id}>
            <InputGroup className="in-data-[part-size=phone]:h-[var(--phone-field)]">
                {/* A long value is cut in the field. */}
                <SimpleTooltip title={value}>
                    <InputGroupInput
                        id={id}
                        readOnly
                        value={prefix ? `${prefix} ${value}` : value}
                        onFocus={(event) => event.target.select()}
                        className={cn("min-w-0 truncate", mono && "font-mono text-code")}
                        data-testid={testId}
                    />
                </SimpleTooltip>
                <InputGroupAddon align="inline-end" className="has-[>button]:mr-0">
                    <InputGroupButton
                        className="text-muted-foreground"
                        aria-label={
                            copied ? t("common.copied") : t("common.copyField", {name: label})
                        }
                        onClick={() => void copy(value)}
                    >
                        {copied ? <CheckIcon aria-hidden /> : null}
                        <span aria-live="polite">
                            {copied ? t("common.copied") : t("common.copy")}
                        </span>
                    </InputGroupButton>
                </InputGroupAddon>
            </InputGroup>
        </Field>
    )
}
