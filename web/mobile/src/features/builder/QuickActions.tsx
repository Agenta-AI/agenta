import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"

import type {BuilderSubject} from "./pageContext"
import {READY_REQUESTS} from "./readyRequests"
import {SUBJECT_COPY} from "./subjectCopy"

const rowClass =
    "focus-ring flex min-h-row-double w-full cursor-pointer flex-col justify-center rounded-md border-0 bg-transparent px-3 py-1.5 text-left hover:bg-accent"

/** The ready requests of a new chat about one subject; a pick fills the composer and sends nothing. */
export const QuickActions = ({
    subject,
    onPick,
}: {
    subject: BuilderSubject
    onPick: (text: string) => void
    phone?: boolean
}) => {
    const t = useT(builderPanelCatalog)
    const tAsk = useT(builderAskCatalog)
    const name = "name" in subject ? subject.name : ""
    // Two-line rows (`row-double`, 48 px), 8 px apart (ROW-04), with the hover fill and no box
    // around them (SURF-01/02). The same size on every window (SIZE-02).
    const rows =
        subject.kind === "agent"
            ? READY_REQUESTS.map((entry) => ({
                  key: entry.title,
                  title: t(entry.title),
                  line: t(entry.line),
                  request: () => t(entry.request, {agent: name}),
              }))
            : SUBJECT_COPY[subject.kind].requests.map((entry) => ({
                  key: entry.title,
                  title: tAsk(entry.title),
                  line: tAsk(entry.line),
                  request: () => tAsk(entry.request, {name}),
              }))
    return (
        <div className="flex flex-col gap-2" data-testid="builder-ready-requests">
            {rows.map((row) => (
                <button
                    key={row.key}
                    type="button"
                    onClick={() => onPick(row.request())}
                    className={rowClass}
                >
                    <span className="text-label text-foreground">{row.title}</span>
                    <span className="w-full truncate text-meta text-muted-foreground">
                        {row.line}
                    </span>
                </button>
            ))}
        </div>
    )
}
