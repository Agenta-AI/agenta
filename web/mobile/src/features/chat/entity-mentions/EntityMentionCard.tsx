import {useT} from "@agenta/i18n"
import chatMobileTurnCatalog from "@agenta/i18n/catalogs/chat.mobileTurn"
import {IconTile} from "@agenta/ui/composed"
import {Button, SkeletonBlock} from "@agenta/ui/ui"

import type {EntityKind} from "./entityLink"
import {
    ENTITY_ICONS,
    ENTITY_KIND_KEYS,
    ENTITY_OPEN_KEYS,
    type EntityMentionDetails,
} from "./entityMentionKinds"

/** The hover card of an entity chip: kind, name, description, facts and "Open …". */
export const EntityMentionCard = ({
    kind,
    fallbackName,
    details,
    onOpen,
}: {
    kind: EntityKind
    /** The words the agent linked, shown until the name reads and when it fails. */
    fallbackName: string
    details: EntityMentionDetails
    onOpen: () => void
}) => {
    const t = useT(chatMobileTurnCatalog)
    const Icon = ENTITY_ICONS[kind]
    const ready = details.state === "ready" ? details : null
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
                <IconTile size={32} tone="neutral">
                    <Icon size={16} aria-hidden />
                </IconTile>
                <div className="flex min-w-0 flex-col">
                    <span className="text-meta text-muted-foreground">
                        {t(ENTITY_KIND_KEYS[kind])}
                    </span>
                    {details.state === "loading" ? (
                        <SkeletonBlock className="mt-1 h-3.5 w-32" />
                    ) : (
                        <span className="truncate text-label font-medium text-foreground">
                            {ready?.name || fallbackName}
                        </span>
                    )}
                </div>
            </div>
            {details.state === "loading" ? (
                <div className="flex flex-col gap-1.5" aria-hidden>
                    <SkeletonBlock className="h-3 w-full" />
                    <SkeletonBlock className="h-3 w-2/3" />
                </div>
            ) : details.state === "error" ? (
                <p className="m-0 text-label text-muted-foreground">
                    {t("chat.mobileTurn.entityDetailsFailed")}
                </p>
            ) : (
                <>
                    {ready?.description ? (
                        <p className="m-0 line-clamp-3 text-label text-muted-foreground">
                            {ready.description}
                        </p>
                    ) : null}
                    {ready?.facts.length ? (
                        <div className="flex flex-col gap-0.5 text-meta text-muted-foreground">
                            {ready.facts.map((fact) => (
                                <span key={fact}>{fact}</span>
                            ))}
                        </div>
                    ) : null}
                </>
            )}
            {/* A missing entity has no page to open. */}
            {details.state === "error" ? null : (
                <Button variant="outline" size="sm" className="self-start" onClick={onOpen}>
                    {t(ENTITY_OPEN_KEYS[kind])}
                </Button>
            )}
        </div>
    )
}
