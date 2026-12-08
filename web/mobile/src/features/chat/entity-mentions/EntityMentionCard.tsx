import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {Button, SkeletonBlock} from "@agenta/ui/ui"

import type {EntityKind} from "./entityLink"
import {ENTITY_OPEN_KEYS, type EntityMentionDetails} from "./entityMentionKinds"

/** An entity chip's hover card, laid out like the entity's card in the grid views. */
export const EntityMentionCard = ({
    kind,
    mark,
    fallbackName,
    details,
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
    const t = useT(chatMobileTurnCatalog)
    const ready = details.state === "ready" ? details : null
    return (
        <div className="flex min-w-0 flex-col gap-2 p-4" aria-busy={details.state === "loading"}>
            <span className="flex min-w-0 items-center justify-between gap-2">
                {mark}
                {/* A missing entity has no page to open. */}
                {details.state === "error" ? null : (
                    <Button
                        variant="ghost"
                        size="compact"
                        onClick={onOpen}
                        disabled={details.state === "loading"}
                    >
                        {t(ENTITY_OPEN_KEYS[kind])}
                    </Button>
                )}
            </span>
            {details.state === "loading" ? (
                <>
                    <SkeletonBlock className="h-4 w-36" />
                    <span className="flex min-h-10 flex-col gap-1.5" aria-hidden>
                        <SkeletonBlock className="h-3 w-full" />
                        <SkeletonBlock className="h-3 w-2/3" />
                    </span>
                </>
            ) : (
                <>
                    <span
                        className="truncate text-body font-medium text-foreground"
                        title={ready?.name || fallbackName}
                    >
                        {ready?.name || fallbackName}
                    </span>
                    <span className="line-clamp-2 min-h-10 text-label leading-5 text-muted-foreground">
                        {ready
                            ? ready.description || t("chat.mobileTurn.entityNoDescription")
                            : t("chat.mobileTurn.entityDetailsFailed")}
                    </span>
                </>
            )}
        </div>
    )
}
