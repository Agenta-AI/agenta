import {useEffect, useMemo} from "react"

import {
    triggerEventsSearchAtom,
    useTriggerCatalogEvents,
    type TriggerCatalogEvent,
} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {EmptyBlock, ListGroup, ListRow, ListRowSkeleton, LoadErrorRow} from "@agenta/ui/composed"
import {ArrowRightIcon, CheckIcon, Lightning, MagnifyingGlass} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useLoadAtEnd} from "../useLoadAtEnd"

import {eventLabel} from "./connectedApps"

/** In the picker of "Runs when", or a group of an app's own view. */
type EventListPlace = {kind: "picker"} | {kind: "view"; onClearSearch: () => void}

/** One app's events that match `search`. A search loads every page before it says "No events match". */
export const EventList = ({
    integrationKey,
    appLabel,
    place,
    search,
    selectedKey,
    blockedReason,
    onPick,
}: {
    integrationKey: string
    appLabel: string
    place: EventListPlace
    search: string
    /** The event the automation has. */
    selectedKey?: string
    /** Why no event can be picked: the app is not connected. */
    blockedReason?: string
    onPick: (event: TriggerCatalogEvent) => void
}) => {
    const t = useT(automationsEditorCatalog)
    const {
        events,
        isLoading,
        failed,
        retrying,
        retry,
        hasNextPage,
        isFetchingNextPage,
        requestMore,
    } = useTriggerCatalogEvents(integrationKey)
    const inView = place.kind === "view"
    const more = hasNextPage && !failed
    // The search the pages answer, not the words just typed.
    const searching = useAtomValue(triggerEventsSearchAtom) !== ""
    const canLoad = more && !isFetchingNextPage
    const end = useLoadAtEnd(canLoad && !searching, requestMore)
    useEffect(() => {
        if (canLoad && searching) requestMore()
    }, [canLoad, requestMore, searching])

    // The server's search is fuzzy: the same words are applied here, so each row matches them.
    const term = search.trim().toLowerCase()
    const shown = useMemo(
        () => events.filter(({name, key}) => `${name ?? ""} ${key}`.toLowerCase().includes(term)),
        [events, term],
    )

    if (!isLoading && !more && !failed && shown.length === 0)
        return term ? (
            <EmptyBlock
                icon={<MagnifyingGlass />}
                title={t("automations.editor.noEventsMatch", {query: search.trim()})}
                description={t("automations.editor.searchOnlyApp", {app: appLabel})}
                action={
                    inView
                        ? {
                              label: t("automations.editor.clearSearch"),
                              onSelect: place.onClearSearch,
                          }
                        : undefined
                }
            />
        ) : (
            <EmptyBlock
                icon={<Lightning />}
                title={t("automations.editor.noEventsTitle")}
                description={t("automations.editor.noEventsBody", {app: appLabel})}
            />
        )
    return (
        <ListGroup
            variant={inView ? "bordered" : "flat"}
            aria-label={t("automations.editor.event")}
        >
            {shown.map((event) => {
                const selected = event.key === selectedKey
                return (
                    <ListRow
                        key={event.key}
                        title={eventLabel(event.name, event.key)}
                        tooltip={event.description ?? undefined}
                        selected={selected}
                        disabledReason={blockedReason}
                        onPick={() => onPick(event)}
                        end={
                            inView
                                ? undefined
                                : {
                                      kind: "control",
                                      node: selected ? (
                                          <CheckIcon
                                              aria-hidden
                                              className="size-3.5 text-muted-foreground"
                                          />
                                      ) : (
                                          <ArrowRightIcon
                                              aria-hidden
                                              className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100"
                                          />
                                      ),
                                  }
                        }
                    />
                )
            })}
            {failed ? (
                <LoadErrorRow
                    text={t("automations.editor.loadEventsFailed")}
                    onRetry={() => void retry()}
                    retrying={retrying}
                />
            ) : isLoading ? (
                [0, 1, 2, 3, 4].map((index) => (
                    <ListRowSkeleton key={index} mark={false} index={index} />
                ))
            ) : more ? (
                <div ref={end} data-group-row="">
                    <ListRowSkeleton mark={false} index={1} />
                    <ListRowSkeleton mark={false} index={2} />
                </div>
            ) : null}
        </ListGroup>
    )
}
