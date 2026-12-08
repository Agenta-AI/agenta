import type {ReactNode} from "react"

import {ApprovalHeader, CARD_ACTIONS, CARD_FOOTER} from "@agenta/chat/components"
import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {Button, SkeletonBlock} from "@agenta/ui/ui"

import type {EntityKind} from "./entityLink"
import {ENTITY_KIND_KEYS, ENTITY_OPEN_KEYS, type EntityMentionDetails} from "./entityMentionKinds"

/** An entity chip's receipt, drawn like a result pill's: header, details, card footer. */
export const EntityMentionCard = ({
    kind,
    mark,
    fallbackName,
    details,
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
    const t = useT(chatMobileTurnCatalog)
    const kindLabel = t(ENTITY_KIND_KEYS[kind])
    if (details.state === "loading") {
        return (
            <div className="flex min-w-0 flex-col" aria-busy>
                <div className="flex min-w-0 items-center gap-3 px-3 pb-2 pt-3">
                    {mark}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <SkeletonBlock className="h-3.5 w-32" />
                        <SkeletonBlock className="h-3 w-16" />
                    </div>
                </div>
                <div className="flex flex-col gap-1.5 px-3 pb-3 pl-12" aria-hidden>
                    <SkeletonBlock className="h-3 w-full" />
                    <SkeletonBlock className="h-3 w-2/3" />
                </div>
            </div>
        )
    }
    if (details.state === "error") {
        // A missing entity has no page to open.
        return (
            <div className="flex min-w-0 flex-col pb-1">
                <ApprovalHeader
                    mark={mark}
                    title={fallbackName}
                    meta={t("chat.mobileTurn.entityDetailsFailed")}
                />
            </div>
        )
    }
    return (
        <div className="flex min-w-0 flex-col">
            <ApprovalHeader mark={mark} title={details.name || fallbackName} meta={kindLabel} />
            {details.description || details.facts.length ? (
                <div className="flex min-w-0 flex-col gap-1 pb-1 pl-12 pr-3">
                    {details.description ? (
                        <p className="m-0 line-clamp-3 text-label text-muted-foreground">
                            {details.description}
                        </p>
                    ) : null}
                    {details.facts.map((fact) => (
                        <span key={fact} className="text-meta text-muted-foreground">
                            {fact}
                        </span>
                    ))}
                </div>
            ) : null}
            <div className={CARD_FOOTER}>
                <div className={CARD_ACTIONS}>
                    <Button size="compact" onClick={onOpen}>
                        {t(ENTITY_OPEN_KEYS[kind])}
                    </Button>
                </div>
            </div>
        </div>
    )
}
