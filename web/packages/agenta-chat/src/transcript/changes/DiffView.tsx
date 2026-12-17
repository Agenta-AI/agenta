import {useMemo, useState} from "react"

import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {ArrowsOutLineVertical} from "@phosphor-icons/react"

import {foldDiff, type FileDiffLine} from "../../model"

import {DiffLine} from "./DiffLine"

const FileLine = ({line}: {line: FileDiffLine}) =>
    line.kind === "gap" ? (
        <div aria-hidden className="my-1 h-px bg-border-muted" />
    ) : (
        <DiffLine kind={line.kind} text={line.text} number={line.number} />
    )

/** A file's changed lines. A long run of unchanged ones folds into one row. */
export const DiffView = ({lines, label}: {lines: readonly FileDiffLine[]; label: string}) => {
    const t = useT(chatTranscriptCatalog)
    const rows = useMemo(() => foldDiff(lines), [lines])
    const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
    return (
        <div
            role="region"
            aria-label={label}
            tabIndex={0}
            className="focus-ring-inset overflow-x-auto border-0 border-t border-solid border-border-muted py-1 font-mono text-code-sm leading-5 text-foreground"
        >
            {rows.map((row, at) => {
                if (row.kind !== "fold") return <FileLine key={at} line={row} />
                if (opened.has(row.key))
                    return row.lines.map((line, n) => <FileLine key={`${at}:${n}`} line={line} />)
                return (
                    <button
                        key={at}
                        type="button"
                        onClick={() => setOpened((held) => new Set([...held, row.key]))}
                        className="focus-ring-inset sticky left-0 flex h-7 w-full cursor-pointer items-center gap-2 border-0 bg-muted px-3 font-sans text-meta text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <ArrowsOutLineVertical aria-hidden size={14} />
                        {t("chat.transcript.moreLines", {count: row.lines.length})}
                    </button>
                )
            })}
        </div>
    )
}
