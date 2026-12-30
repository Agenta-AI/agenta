/** The app's errors: the count and the first one on one line; open, the whole list and Copy. */
import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import driveAppCatalog from "@agenta/i18n/catalogs/entityUi.driveApp"
import {CaretDownIcon, CheckIcon} from "@agenta/ui/icons"
import {HeightCollapse} from "@agenta/ui/layout"
import {PaneIconButton} from "@agenta/ui/pane"
import {cn} from "@agenta/ui/ui"
import {copyToClipboard} from "@agenta/ui/utils"
import {CopyIcon, WarningCircleIcon} from "@phosphor-icons/react"

const COPIED_MS = 1500

function CopyErrors({text}: {text: string}) {
    const t = useT(driveAppCatalog)
    const [copied, setCopied] = useState(false)
    const timer = useRef<number | undefined>(undefined)
    useEffect(() => () => window.clearTimeout(timer.current), [])
    const copy = async () => {
        if (!(await copyToClipboard(text))) return
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
    }
    return (
        <PaneIconButton
            label={t(copied ? "entityUi.driveApp.copied" : "entityUi.driveApp.copy")}
            onClick={() => void copy()}
        >
            {copied ? (
                <CheckIcon aria-hidden className="size-3.5" />
            ) : (
                <CopyIcon aria-hidden className="size-3.5" />
            )}
        </PaneIconButton>
    )
}

export function AppErrorsBanner({errors}: {errors: readonly [string, ...string[]]}) {
    const t = useT(driveAppCatalog)
    const [open, setOpen] = useState(false)
    const count = t("entityUi.driveApp.errorsCount", {count: errors.length})
    const text = errors.join("\n")
    return (
        <div
            data-slot="run-errors"
            role="alert"
            className="flex min-w-0 flex-col rounded-lg bg-destructive/8"
        >
            <div className="flex min-h-10 min-w-0 items-center gap-2 pl-2.5 pr-2">
                <WarningCircleIcon
                    aria-hidden
                    className={cn("size-4 shrink-0", open ? "text-foreground" : "text-destructive")}
                />
                <span className="min-w-0 flex-1 truncate text-label font-normal leading-5 text-foreground">
                    {open ? count : `${count} · ${errors[0]}`}
                </span>
                {open ? <CopyErrors text={text} /> : null}
                <PaneIconButton
                    label={t(
                        open ? "entityUi.driveApp.hideErrors" : "entityUi.driveApp.showErrors",
                    )}
                    aria-expanded={open}
                    onClick={() => setOpen((prev) => !prev)}
                >
                    <CaretDownIcon aria-hidden className={cn("size-3.5", open && "rotate-180")} />
                </PaneIconButton>
            </div>
            <HeightCollapse open={open} lazy fold>
                <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words border-0 border-t border-solid border-border px-3 py-2.5 font-mono text-body-sm text-foreground">
                    {text}
                </pre>
            </HeightCollapse>
        </div>
    )
}
