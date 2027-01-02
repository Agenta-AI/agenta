import {useRef, useState, type ReactNode} from "react"

import type {FileActivity} from "@agenta/entities/session"
import {driveFileIcon} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {INLINE_REF, InlineRefLabel} from "@agenta/ui/composed"
import {cn, LIFT} from "@agenta/ui/styles"
import {flushSync} from "react-dom"

const SHOWN = 2

const CHIP = cn(INLINE_REF, "ag-tl-chip h-6 min-w-0 max-w-60 text-meta")

const Name = ({children}: {children: ReactNode}) => (
    <span className={cn("block truncate", LIFT.meta)}>{children}</span>
)

/** The files one step wrote, when there are more than its own words can name. */
export const FileChips = ({
    files,
    onOpen,
}: {
    files: readonly FileActivity[]
    onOpen: ((path: string) => void) | null
}) => {
    const t = useT(chatTranscriptCatalog)
    const [all, setAll] = useState(false)
    const listRef = useRef<HTMLDivElement>(null)
    const shown = all ? files : files.slice(0, SHOWN)
    const hidden = files.length - shown.length
    return (
        <div
            ref={listRef}
            tabIndex={-1}
            className="ml-6 flex flex-wrap gap-x-3 gap-y-1 pt-1 outline-none"
        >
            {shown.map((file, at) => {
                const name = file.path.split("/").filter(Boolean).at(-1) ?? file.path
                const body = (
                    <InlineRefLabel icon={driveFileIcon(file.path, 14, "text-current")}>
                        <Name>{name}</Name>
                    </InlineRefLabel>
                )
                const style = {"--chip": at} as React.CSSProperties
                return onOpen ? (
                    <button
                        key={file.path}
                        type="button"
                        title={name}
                        style={style}
                        onClick={() => onOpen(file.path)}
                        className={CHIP}
                    >
                        {body}
                    </button>
                ) : (
                    <span key={file.path} title={name} style={style} className={CHIP}>
                        {body}
                    </span>
                )
            })}
            {hidden ? (
                <button
                    type="button"
                    aria-expanded={false}
                    style={{"--chip": SHOWN} as React.CSSProperties}
                    onClick={() => {
                        flushSync(() => setAll(true))
                        // The chip goes away under the focus: the first file it showed takes it.
                        const list = listRef.current
                        const first = list?.querySelector<HTMLElement>(
                            `button:nth-child(${SHOWN + 1})`,
                        )
                        ;(first ?? list)?.focus({preventScroll: true})
                    }}
                    className={cn(CHIP, "text-muted-foreground")}
                >
                    <Name>{t("chat.transcript.moreFiles", {count: hidden})}</Name>
                </button>
            ) : null}
        </div>
    )
}
