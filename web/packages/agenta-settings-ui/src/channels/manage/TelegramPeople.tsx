import {useId, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ListGroup, ListRow} from "@agenta/ui/composed"
import {Button, Field, Input} from "@agenta/ui/ui"
import {XIcon} from "@phosphor-icons/react"

import {splitIdList} from "../helpers"
import type {ChannelsActions} from "../types"

import {PersonMark} from "./person"
import type {ChannelAudience} from "./useChannelAudience"
import {usePeopleSearch} from "./usePeopleSearch"

/** The Telegram accounts who may message the agent: by numeric id, or from who wrote to the bot. */
export const TelegramPeople = ({
    connectionId,
    actions,
    audience,
}: {
    connectionId: string
    actions: ChannelsActions
    audience: ChannelAudience
}) => {
    const t = useT(channelsPeopleCatalog, commonCatalog)
    const fieldId = useId()
    const [draft, setDraft] = useState("")
    const [notNumeric, setNotNumeric] = useState(false)
    const people = audience.people ?? []
    const ids = people.map((person) => person.id)
    const {found} = usePeopleSearch({connectionId, actions, query: "", live: false, listedIds: ids})
    const wrote = (found ?? []).filter(
        (person) => person.source === "recent_senders" && !ids.includes(person.id),
    )
    const {saving} = audience
    const off = saving ? t("common.saving") : undefined

    const addDraft = async () => {
        const typed = splitIdList(draft)
        if (!typed.length || saving) return
        // The check compares the numeric id: a @username would be saved and never match.
        if (typed.some((id) => !/^\d+$/.test(id))) {
            setNotNumeric(true)
            return
        }
        const names = new Map((found ?? []).map((person) => [person.id, person.name]))
        const added = typed.map((id) => ({id, name: names.get(id) ?? null, email: null}))
        if (await audience.add(added)) setDraft("")
    }

    return (
        <>
            <Field
                label={t("channels.people.telegramUserId")}
                htmlFor={fieldId}
                tooltip={t("channels.people.telegramIdHelp")}
                error={notNumeric ? t("channels.people.numericIdOnly") : undefined}
            >
                <div className="flex items-center gap-2">
                    <Input
                        id={fieldId}
                        value={draft}
                        onChange={(event) => {
                            setDraft(event.target.value)
                            setNotNumeric(false)
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") void addDraft()
                        }}
                        inputMode="numeric"
                        aria-invalid={notNumeric || undefined}
                        aria-describedby={notNumeric ? `${fieldId}-error` : undefined}
                        disabled={saving}
                        className="min-w-0 flex-1"
                        data-testid="channels-allowed-input"
                    />
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!draft.trim() || saving}
                        onClick={() => void addDraft()}
                        data-testid="channels-allowed-save"
                    >
                        {t("common.add")}
                    </Button>
                </div>
            </Field>
            <ListGroup
                label={{children: t("channels.people.people")}}
                lines="phone-2"
                foldKey="people"
            >
                {people.map((person) => (
                    <ListRow
                        key={person.id}
                        mark={<PersonMark person={person} />}
                        title={person.name ?? person.id}
                        mono={!person.name}
                        meta={person.name ? <span className="font-mono">{person.id}</span> : null}
                        end={
                            person.name
                                ? {kind: "value", text: person.id, mono: true, wideOnly: true}
                                : undefined
                        }
                        disabledReason={off}
                        actions={[
                            {
                                key: "remove",
                                label: t("channels.people.removePerson", {
                                    name: person.name ?? person.id,
                                }),
                                icon: <XIcon aria-hidden />,
                                disabledReason: off,
                                onSelect: () => void audience.remove(person),
                            },
                        ]}
                    />
                ))}
            </ListGroup>
            <ListGroup
                label={{children: t("channels.people.wroteToBot")}}
                lines="phone-2"
                foldKey="wrote"
            >
                {wrote.map((person) => {
                    const detail = (
                        <>
                            <span className="font-mono">{person.id}</span>
                            {person.username ? ` · @${person.username}` : null}
                        </>
                    )
                    return (
                        <ListRow
                            key={person.id}
                            mark={<PersonMark person={person} />}
                            title={person.name ?? person.username ?? person.id}
                            meta={detail}
                            end={{
                                kind: "control",
                                node: (
                                    <span className="flex items-center gap-2">
                                        <span className="max-w-50 truncate text-label text-muted-foreground in-data-[part-size=phone]:hidden">
                                            {detail}
                                        </span>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="-mr-0.5 in-data-[part-size=phone]:-my-1"
                                            disabled={saving}
                                            onClick={() =>
                                                void audience.add([
                                                    {
                                                        id: person.id,
                                                        name: person.name,
                                                        email: person.email,
                                                    },
                                                ])
                                            }
                                        >
                                            {t("common.add")}
                                        </Button>
                                    </span>
                                ),
                            }}
                        />
                    )
                })}
            </ListGroup>
        </>
    )
}
