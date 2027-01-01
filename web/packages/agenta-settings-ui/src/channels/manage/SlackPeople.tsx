import {useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyRow, GroupLabel, ListGroup, ListRow} from "@agenta/ui/composed"
import {UserListIcon} from "@agenta/ui/icons"
import {useIsPanePhone} from "@agenta/ui/pane"
import {Popover, PopoverAnchor, PopoverContent} from "@agenta/ui/ui"
import {XIcon} from "@phosphor-icons/react"

import type {ChannelsActions} from "../types"

import {PeopleResults} from "./PeopleResults"
import {PersonMark} from "./person"
import {audienceName, type ChannelAudience} from "./useChannelAudience"
import {usePeopleSearch} from "./usePeopleSearch"

/** The Slack people who may message the agent, with the search that adds one. */
export const SlackPeople = ({
    connectionId,
    actions,
    audience,
    handle,
    workspaceName,
}: {
    connectionId: string
    actions: ChannelsActions
    audience: ChannelAudience
    handle: string
    workspaceName?: string | null
}) => {
    const t = useT(channelsPeopleCatalog, commonCatalog)
    const phone = useIsPanePhone()
    const people = audience.people ?? []
    const [query, setQuery] = useState("")
    const [open, setOpen] = useState(false)
    const field = useRef<HTMLDivElement>(null)
    const results = useRef<HTMLDivElement>(null)
    const ids = people.map((person) => person.id)
    const search = usePeopleSearch({connectionId, actions, query, live: true, listedIds: ids})
    const found = search.found ?? []
    const left = new Set(found.filter((person) => person.isDeleted).map((person) => person.id))

    return (
        <Popover open={open && !audience.saving} onOpenChange={setOpen} modal={false}>
            <section className="flex min-w-0 flex-col gap-1.5">
                <PopoverAnchor asChild>
                    <div
                        ref={field}
                        onClick={(event) => {
                            if (event.target instanceof HTMLInputElement) setOpen(true)
                        }}
                        onKeyDown={(event) => {
                            if (event.key !== "ArrowDown") return
                            event.preventDefault()
                            setOpen(true)
                            results.current
                                ?.querySelector<HTMLElement>("button:not(:disabled)")
                                ?.focus()
                        }}
                    >
                        <GroupLabel
                            search={{
                                value: query,
                                onChange: (next) => {
                                    setQuery(next)
                                    setOpen(true)
                                },
                                placeholder: t("channels.people.searchPlaceholder"),
                                loading: search.searching && query.trim() !== "",
                                disabled: audience.saving,
                            }}
                        >
                            {t("channels.people.people")}
                        </GroupLabel>
                    </div>
                </PopoverAnchor>
                <ListGroup
                    aria-label={t("channels.people.people")}
                    lines="phone-2"
                    foldKey="people"
                >
                    {people.length ? (
                        people.map((person) => {
                            const name = audienceName(person)
                            const detail = left.has(person.id)
                                ? t("channels.people.leftSlack")
                                : person.email && person.email !== name
                                  ? person.email
                                  : null
                            const label = t("channels.people.removePerson", {name})
                            return (
                                <ListRow
                                    key={person.id}
                                    mark={<PersonMark person={person} />}
                                    title={name}
                                    meta={detail}
                                    end={
                                        detail
                                            ? {kind: "value", text: detail, wideOnly: true}
                                            : undefined
                                    }
                                    disabledReason={
                                        audience.saving ? t("common.saving") : undefined
                                    }
                                    actions={[
                                        {
                                            key: "remove",
                                            label,
                                            icon: <XIcon aria-hidden />,
                                            disabledReason: audience.saving
                                                ? t("common.saving")
                                                : undefined,
                                            onSelect: () => void audience.remove(person),
                                        },
                                    ]}
                                />
                            )
                        })
                    ) : (
                        <EmptyRow key="empty" icon={<UserListIcon />}>
                            {t("channels.people.nobodyYet")}
                        </EmptyRow>
                    )}
                </ListGroup>
            </section>
            <PopoverContent
                ref={results}
                align="start"
                collisionPadding={8}
                data-part-size={phone ? "phone" : undefined}
                className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] flex-col p-1"
                aria-label={t("channels.people.people")}
                // The focus stays in the search field while the person types.
                onOpenAutoFocus={(event) => event.preventDefault()}
                onInteractOutside={(event) => {
                    if (event.target instanceof Node && field.current?.contains(event.target))
                        event.preventDefault()
                }}
            >
                <PeopleResults
                    query={query}
                    search={search}
                    people={found.filter((person) => !ids.includes(person.id))}
                    handle={handle}
                    workspace={workspaceName || t("channels.people.theWorkspace")}
                    field={field}
                    onPick={({id, name, email}) => {
                        setOpen(false)
                        void audience.add([{id, name, email}]).then((added) => {
                            if (added) setQuery("")
                        })
                    }}
                />
            </PopoverContent>
        </Popover>
    )
}
