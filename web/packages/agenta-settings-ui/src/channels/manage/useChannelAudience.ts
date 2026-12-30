import {useCallback, useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {usePaneToast} from "@agenta/ui/pane"

import type {ChannelAudiencePerson, ChannelsActions} from "../types"

export const audienceName = (person: ChannelAudiencePerson): string =>
    person.name ?? person.email ?? person.id

/**
 * Who can message the agent on this connection. An empty list means everyone, so "Specific people"
 * with nobody yet is never saved, and removing the last person returns to everyone.
 */
export const useChannelAudience = (connectionId: string | null, actions: ChannelsActions) => {
    const t = useT(channelsActionsCatalog, channelsPeopleCatalog, commonCatalog)
    const toast = usePaneToast()
    const [held, setHeld] = useState<ChannelAudiencePerson[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [loading, setLoading] = useState(false)
    const [restrictDraft, setRestrictDraft] = useState(false)
    // The list that is being written.
    const [pending, setPending] = useState<ChannelAudiencePerson[] | null>(null)
    const saving = pending !== null

    const reload = useCallback(async () => {
        if (!connectionId) return
        setLoading(true)
        try {
            setHeld(await actions.readAudience(connectionId))
            setFailed(false)
        } catch {
            setHeld(null)
            setFailed(true)
        } finally {
            setLoading(false)
        }
    }, [actions, connectionId])

    useEffect(() => {
        void reload()
    }, [reload])

    const write = async (next: ChannelAudiencePerson[]): Promise<boolean> => {
        if (!connectionId || saving) return false
        setPending(next)
        try {
            await actions.writeAudience(connectionId, next)
            setHeld(next)
            if (next.length === 0) setRestrictDraft(false)
            return true
        } catch {
            toast.show({
                id: `channel-audience-${connectionId}`,
                kind: "error",
                text: t("channels.actions.saveAudienceFailed"),
                action: {
                    label: t("common.retry"),
                    onSelect: () => void latest.current.write(next),
                },
            })
            return false
        } finally {
            setPending(null)
        }
    }

    const add = async (added: ChannelAudiencePerson[]): Promise<boolean> => {
        if (!held) return false
        const have = new Set(held.map((person) => person.id))
        // Once each, also when the same id is typed twice in one entry.
        const fresh = added.filter((person) => !have.has(person.id) && have.add(person.id))
        return fresh.length ? write([...held, ...fresh]) : true
    }

    const putBack = (person: ChannelAudiencePerson, index: number) => {
        const others = (held ?? []).filter((other) => other.id !== person.id)
        void write([...others.slice(0, index), person, ...others.slice(index)])
    }

    const remove = async (person: ChannelAudiencePerson) => {
        if (!held) return
        const index = held.findIndex((other) => other.id === person.id)
        if (!(await write(held.filter((other) => other.id !== person.id)))) return
        toast.show({
            kind: "success",
            text: t("channels.people.removed", {name: audienceName(person)}),
            action: {
                label: t("common.undo"),
                onSelect: () => latest.current.putBack(person, index),
            },
        })
    }
    // Retry and Undo run later, on the list of then.
    const latest = useRef({write, putBack})
    latest.current = {write, putBack}

    const restricted = restrictDraft || (held?.length ?? 0) > 0

    return {
        /** A removed person leaves at once; a list that is being cleared stays until it is saved. */
        people: pending?.length ? pending : held,
        failed,
        retrying: failed && loading,
        reload,
        saving,
        restricted,
        choice: (pending ? pending.length > 0 : restricted) ? "specific" : "everyone",
        choose: (choice: "everyone" | "specific") => {
            if (choice === "specific") setRestrictDraft(true)
            else if (held?.length) void write([])
            else setRestrictDraft(false)
        },
        add,
        remove,
    } as const
}

export type ChannelAudience = ReturnType<typeof useChannelAudience>
