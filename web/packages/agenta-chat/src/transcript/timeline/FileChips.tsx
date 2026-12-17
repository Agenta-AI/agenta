import {useRef, useState} from "react"

import type {FileActivity} from "@agenta/entities/session"
import {driveFileIcon} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {cn} from "@agenta/ui/ui"
import {flushSync} from "react-dom"

const SHOWN = 2

const CHIP =
    "ag-tl-chip inline-flex h-6 min-w-0 max-w-60 items-center gap-1.5 rounded-md border border-solid border-border bg-transparent px-2 text-meta text-foreground"
const CHIP_BUTTON = "focus-ring cursor-pointer transition-colors hover:bg-accent"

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
        <div ref={listRef} tabIndex={-1} className="ml-6 flex flex-wrap gap-1.5 pt-1 outline-none">
            {shown.map((file, at) => {
                const name = file.path.split("/").filter(Boolean).at(-1) ?? file.path
                const body = (
                    <>
                        <span className="flex shrink-0 text-muted-foreground">
                            {driveFileIcon(file.path, 14, "text-current")}
                        </span>
                        <span className="min-w-0 truncate">{name}</span>
                    </>
                )
                const style = {"--chip": at} as React.CSSProperties
                return onOpen ? (
                    <button
                        key={file.path}
                        type="button"
                        title={name}
                        style={style}
                        onClick={() => onOpen(file.path)}
                        className={cn(CHIP, CHIP_BUTTON)}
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
                    className={cn(CHIP, CHIP_BUTTON, "text-muted-foreground")}
                >
                    {t("chat.transcript.moreFiles", {count: hidden})}
                </button>
            ) : null}
        </div>
    )
}
