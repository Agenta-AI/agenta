import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow, LoadingButton} from "@agenta/ui/composed"
import {CaretRightIcon as CaretRight} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, SkeletonBlock} from "@agenta/ui/ui"

import type {EntityKind} from "./entityLink"
import {ENTITY_OPEN_KEYS, type EntityMentionDetails} from "./entityMentionKinds"

type FailedDetails = Extract<EntityMentionDetails, {state: "error"}>

/**
 * The card of a name in the answer: a 24px Mark and the name, two lines of description in a box
 * that keeps its height, then one muted row that opens it. A failed read is one 48px row.
 */
export const EntityMentionCard = ({
    kind,
    mark,
    fallbackName,
    details: read,
    onOpen,
}: {
    kind: EntityKind
    /** A 24px Mark. */
    mark: ReactNode
    /** The words the agent linked, shown when the name does not read. */
    fallbackName: string
    details: EntityMentionDetails
    onOpen: () => void
}) => {
    const t = useT(chatMobileTurnCatalog, chatTranscriptCatalog)
    // A read that failed starts over as a first read: the row stays, so its button keeps the focus.
    const [failed, setFailed] = useState<FailedDetails | null>(null)
    if (read.state === "error" && !failed) setFailed(read)
    if (read.state === "ready" && failed) setFailed(null)
    const details: EntityMentionDetails =
        read.state === "loading" && failed ? {...failed, retrying: true} : read
    if (details.state === "error")
        return (
            <CardRow
                role="alert"
                className="min-h-12 gap-2 border-0 bg-transparent pr-2 pl-3"
                mark={mark}
                title={fallbackName}
                detail={t("chat.mobileTurn.entityDetailsFailed")}
                end={
                    <LoadingButton
                        variant="ghost"
                        size="sm"
                        loading={details.retrying}
                        onClick={details.onRetry}
                    >
                        {t("chat.transcript.tryAgain")}
                    </LoadingButton>
                }
            />
        )
    const ready = details.state === "ready" ? details : null
    const name = ready?.name || fallbackName
    return (
        <div className="flex min-w-0 flex-col" aria-busy={details.state === "loading"}>
            <span className="flex min-w-0 items-center gap-2 px-3 pt-3">
                {mark}
                {details.state === "loading" ? (
                    <SkeletonBlock className="h-4 w-32" />
                ) : (
                    <span
                        className={cn("truncate text-body font-medium text-foreground", LIFT.body)}
                        title={name}
                    >
                        {name}
                    </span>
                )}
            </span>
            {/* 60px in every state, so the row under it never moves. */}
            {details.state === "loading" ? (
                <span className="flex flex-col gap-2 px-3 pt-3 pb-4" aria-hidden>
                    <SkeletonBlock className="h-3 w-full" />
                    <SkeletonBlock className="h-3 w-2/3" />
                </span>
            ) : (
                <span className="px-3 pt-2 pb-3 text-label leading-5 text-muted-foreground">
                    <span className="line-clamp-2 block h-10">
                        {ready?.description || t("chat.mobileTurn.entityNoDescription")}
                    </span>
                </span>
            )}
            {/* The whole muted row opens it; a hover changes only the words' color. */}
            <span className="flex h-10 bg-muted">
                <Button
                    variant="ghost"
                    onClick={onOpen}
                    disabled={details.state === "loading"}
                    className="h-auto! w-full justify-end gap-1.5 rounded-none pr-3.5 pl-3 text-label text-muted-foreground hover:bg-transparent hover:text-foreground focus-visible:ring-inset disabled:text-muted-foreground/50 disabled:opacity-100"
                >
                    {t(ENTITY_OPEN_KEYS[kind])}
                    {/* In a box of its own, so it stays 12px on a phone. */}
                    <span className="flex in-data-[phone-scale]:mt-0!">
                        <CaretRight aria-hidden className="size-3" />
                    </span>
                </Button>
            </span>
        </div>
    )
}
