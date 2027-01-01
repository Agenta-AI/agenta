import {useMemo} from "react"

import {DriveFileCard, useDriveHomeSlug} from "@agenta/entity-ui/drive"
import {richText, useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {LIFT} from "@agenta/ui/styles"

import type {FileChange} from "../../model"
import {linkedFiles} from "../linkedFiles"

import {ChangedFileCard} from "./ChangedFileCard"
import {LineCounts} from "./LineCounts"

const total = (changes: readonly FileChange[], side: "added" | "removed") =>
    changes.reduce((sum, change) => sum + change[side], 0)

/** What the run did to files: one card per changed file, then the files the answer links to. */
export const ChangedFiles = ({
    messageId,
    changes,
    answers,
}: {
    messageId: string
    changes: readonly FileChange[]
    answers: readonly string[]
}) => {
    const t = useT(chatTranscriptCatalog)
    const homeSlug = useDriveHomeSlug()
    const linked = useMemo(
        () => linkedFiles({answers, changed: changes.map((change) => change.path), homeSlug}),
        [answers, changes, homeSlug],
    )
    if (!changes.length && !linked.length) return null
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {changes.length > 1 ? (
                <div className="flex h-5 items-center gap-2 text-label text-muted-foreground">
                    <span className={LIFT.label}>
                        {richText(t("chat.transcript.filesChanged", {count: changes.length}), {
                            files: (words) => <span className="text-foreground">{words}</span>,
                        })}
                    </span>
                    <LineCounts
                        added={total(changes, "added")}
                        removed={total(changes, "removed")}
                    />
                </div>
            ) : null}
            {changes.map((change) => (
                <ChangedFileCard
                    key={change.path}
                    change={change}
                    stateKey={`diff:${messageId}:${change.path}`}
                />
            ))}
            {linked.map((path) => (
                <DriveFileCard key={path} path={path} />
            ))}
        </div>
    )
}
