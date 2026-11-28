import {useEffect, useMemo, useRef, useState} from "react"

import {FieldFold} from "@agenta/chat/value-view"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import runConfigurationCatalog from "@agenta/i18n/catalogs/evaluations.runConfiguration"
import {Button} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"
import {Check, Copy} from "@phosphor-icons/react"

/**
 * A stored value as read-only JSON (KIT-07): a muted header with the label and Copy, the code on
 * the background, folded after 8 lines like a long field in the drawer.
 */
export const ConfigJsonBlock = ({value}: {value: unknown}) => {
    const t = useT(runConfigurationCatalog, commonCatalog)
    const text = useMemo(() => JSON.stringify(value, null, 2) ?? "", [value])
    const [copied, setCopied] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])

    const copy = () =>
        void copyToClipboard(text).then((done) => {
            if (!done) return
            setCopied(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setCopied(false), 1500)
        })

    return (
        <div className="box-border min-w-0 overflow-hidden rounded-md border border-solid border-border bg-background">
            <div className="flex h-8 items-center justify-between border-0 border-b border-solid border-border bg-muted pl-3 pr-1 text-meta text-muted-foreground">
                {t("evaluations.runConfiguration.json")}
                <Button type="button" variant="ghost" size="xs" onClick={copy}>
                    {copied ? (
                        <Check data-icon="inline-start" size={12} aria-hidden />
                    ) : (
                        <Copy data-icon="inline-start" size={12} aria-hidden />
                    )}
                    {copied ? t("common.copied") : t("common.copy")}
                </Button>
            </div>
            {/* 20 px lines, so the fold's 8 lines are 160 px; the fold's buttons keep the UI font. */}
            <div className="px-3 py-2.5 text-body-sm leading-5">
                <FieldFold text={text}>
                    {/* The scroll sits on a div: a global rule gives every <pre> a wide scrollbar. */}
                    <div className="ag-scroll-quiet overflow-x-auto">
                        <pre
                            data-testid="config-json"
                            className="m-0 w-max min-w-full whitespace-pre text-code leading-5 text-foreground"
                        >
                            {text}
                        </pre>
                    </div>
                </FieldFold>
            </div>
        </div>
    )
}
