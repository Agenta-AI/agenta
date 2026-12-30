import {useEffect, useMemo, type ReactNode} from "react"

import {
    triggerEventsSearchAtom,
    useTriggerCatalogEvents,
    type TriggerCatalogEvent,
} from "@agenta/entities/gatewayTrigger"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import {EmptyBlock, ListGroup, ListRow, ListRowSkeleton, LoadErrorRow} from "@agenta/ui/composed"
import {CheckIcon, MagnifyingGlassIcon as MagnifyingGlass} from "@agenta/ui/icons"
import {cn} from "@agenta/ui/ui"
import {ArrowRightIcon, Lightning} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useLoadAtEnd} from "../useLoadAtEnd"

import {eventLabel} from "./connectedApps"
import {PickerNote} from "./PickerNote"

/** In the picker of "Runs when", or a group of an app's own view. */
type EventListPlace =
    | {kind: "picker"; searchField: ReactNode}
    | {kind: "view"; onClearSearch: () => void}

/** A picker's rows are 36px, 44px on a phone. */
export const PICKER_ROWS =
    "[&_[data-slot=list-row]]:min-h-9 in-data-[part-size=phone]:[&_[data-slot=list-row]]:min-h-11"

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

    const none = !isLoading && !more && !failed && shown.length === 0
    const noMatch = t("automations.editor.noEventsMatch", {query: search.trim()})
    const noMatchHint = t("automations.editor.searchOnlyApp", {app: appLabel})
    const noEvents = t("automations.editor.noEventsBody", {app: appLabel})
    if (none && !inView)
        return term ? (
            <>
                {place.searchField}
                <PickerNote title={noMatch}>{noMatchHint}</PickerNote>
            </>
        ) : (
            <PickerNote title={t("automations.editor.noEventsTitle")}>{noEvents}</PickerNote>
        )
    if (none && inView)
        return term ? (
            <EmptyBlock
                icon={<MagnifyingGlass />}
                title={noMatch}
                description={noMatchHint}
                action={{clearSearch: place.onClearSearch}}
            />
        ) : (
            <EmptyBlock
                icon={<Lightning />}
                title={t("automations.editor.noEventsTitle")}
                description={noEvents}
            />
        )
    const list = (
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
    if (inView) return list
    return (
        <>
            {place.searchField}
            <div className={cn("-mx-2 min-h-0 flex-1 overflow-y-auto px-2", PICKER_ROWS)}>
                {list}
            </div>
        </>
    )
}
