import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {ListGroup, ListRow} from "@agenta/ui/composed"

import type {BuilderSubject} from "./pageContext"
import {READY_REQUESTS} from "./readyRequests"
import {SUBJECT_COPY} from "./subjectCopy"

/** The ready requests of a chat about one subject; a pick fills the composer and sends nothing. */
export const QuickActions = ({
    subject,
    onPick,
}: {
    subject: BuilderSubject
    onPick: (text: string) => void
}) => {
    const t = useT(builderPanelCatalog)
    const tAsk = useT(builderAskCatalog)
    const name = ("name" in subject && subject.name) || t("builder.panel.thisAgent")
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
        <div data-testid="builder-ready-requests">
            <ListGroup label={{children: t("builder.panel.readyRequests")}}>
                {rows.map((row) => (
                    <ListRow
                        key={row.key}
                        title={row.title}
                        tooltip={row.line}
                        onPick={() => onPick(row.request())}
                    />
                ))}
            </ListGroup>
        </div>
    )
}
