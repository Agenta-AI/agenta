import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {LIFT} from "@agenta/ui/styles"
import {ArrowsOutLineVertical} from "@phosphor-icons/react"

import {foldDiff, type FileDiffLine} from "../../model"

import {DiffLine, DiffLines} from "./DiffLine"

const FileLine = ({line, numbered}: {line: FileDiffLine; numbered: boolean}) =>
    line.kind === "gap" ? (
        <div aria-hidden className="my-1 h-px bg-border-muted" />
    ) : (
        <DiffLine kind={line.kind} text={line.text} number={numbered ? line.number : undefined} />
    )

/** A file's changed lines. A long run of unchanged ones folds into one row. */
export const DiffView = ({lines, label}: {lines: readonly FileDiffLine[]; label: string}) => {
    const t = useT(chatTranscriptCatalog)
    // An edit's call may not say where in the file it is: then there is no number column.
    const numbered = lines.some((line) => line.kind !== "gap" && line.number !== null)
    const rows = useMemo(() => foldDiff(lines), [lines])
    const regionRef = useRef<HTMLDivElement>(null)
    const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
    return (
        <div
            ref={regionRef}
            role="region"
            aria-label={label}
            tabIndex={0}
            className="focus-ring-inset overflow-x-auto border-0 border-t border-solid border-border-muted py-1 font-mono text-code-sm leading-5 text-foreground in-data-[phone-scale]:text-code"
        >
            <DiffLines>
                {rows.map((row, at) => {
                    if (row.kind !== "fold")
                        return <FileLine key={at} line={row} numbered={numbered} />
                    if (opened.has(row.key))
                        return row.lines.map((line, n) => (
                            <FileLine key={`${at}:${n}`} line={line} numbered={numbered} />
                        ))
                    return (
                        <button
                            key={at}
                            type="button"
                            aria-expanded={false}
                            onClick={() => {
                                setOpened((held) => new Set([...held, row.key]))
                                // The button goes away: the diff takes the focus, and its arrows scroll.
                                regionRef.current?.focus({preventScroll: true})
                            }}
                            className="focus-ring-inset flex h-7 w-full cursor-pointer items-center border-0 bg-muted px-3 font-sans text-meta text-muted-foreground transition-colors hover:text-foreground"
                        >
                            {/* The words stay in view while the lines scroll sideways. */}
                            <span className="sticky left-3 flex items-center gap-2">
                                <ArrowsOutLineVertical aria-hidden size={14} />
                                <span className={LIFT.meta}>
                                    {t("chat.transcript.moreLines", {count: row.lines.length})}
                                </span>
                            </span>
                        </button>
                    )
                })}
            </DiffLines>
        </div>
    )
}
