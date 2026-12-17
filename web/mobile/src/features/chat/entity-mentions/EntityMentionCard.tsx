import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {CardRow, LoadingButton} from "@agenta/ui/composed"
import {Button, SkeletonBlock} from "@agenta/ui/ui"
import {CaretRight} from "@phosphor-icons/react"

import type {EntityKind} from "./entityLink"
import {ENTITY_OPEN_KEYS, type EntityMentionDetails} from "./entityMentionKinds"

type FailedDetails = Extract<EntityMentionDetails, {state: "error"}>

/** An entity chip's hover card: the Mark and name, the description, and an Open footer. */
export const EntityMentionCard = ({
    kind,
    mark,
    fallbackName,
    details: read,
    onOpen,
}: {
    kind: EntityKind
    /** A 32px Mark. */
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
                className="min-h-12 border-0 bg-transparent"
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
            <span className="flex min-w-0 items-center gap-3 px-3 pt-3 pb-2">
                {mark}
                {details.state === "loading" ? (
                    <SkeletonBlock className="h-4 w-32" />
                ) : (
                    <span className="truncate text-body font-medium text-foreground" title={name}>
                        {name}
                    </span>
                )}
            </span>
            {details.state === "loading" ? (
                <span className="flex flex-col gap-1.5 px-3 pt-1 pb-3" aria-hidden>
                    <SkeletonBlock className="h-3 w-full" />
                    <SkeletonBlock className="h-3 w-2/3" />
                </span>
            ) : (
                <span className="mx-3 mb-3 line-clamp-2 text-label leading-5 text-muted-foreground">
                    {ready?.description || t("chat.mobileTurn.entityNoDescription")}
                </span>
            )}
            <span className="flex justify-end border-t border-border-muted px-2 py-1">
                <Button
                    variant="ghost"
                    size="compact"
                    onClick={onOpen}
                    disabled={details.state === "loading"}
                >
                    {t(ENTITY_OPEN_KEYS[kind])}
                    <CaretRight size={12} aria-hidden />
                </Button>
            </span>
        </div>
    )
}
