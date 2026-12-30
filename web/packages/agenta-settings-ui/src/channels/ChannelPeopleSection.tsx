import {useCallback, useEffect, useRef, useState} from "react"

import {createT, useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsLabelsCatalog from "@agenta/i18n/catalogs/channels.labels"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SimpleTooltip} from "@agenta/ui/composed"
import {
    Alert,
    Button,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Spinner,
} from "@agenta/ui/ui"
import {UsersThree, X} from "@phosphor-icons/react"

import {errorMessage, isWorkspacePlatform, ROW_BUTTON, splitIdList} from "./helpers"
import type {
    ChannelAudiencePerson,
    ChannelPeopleDirectory,
    ChannelPerson,
    ChannelPlatform,
    ChannelsActions,
} from "./types"

// For callbacks and effects: a language change must not refetch or reset what is shown.
const tNow = createT(
    channelsActionsCatalog,
    channelsLabelsCatalog,
    channelsPeopleCatalog,
    commonCatalog,
)

/**
 * "Who can message it": Everyone, or Specific people. The list lives on the agent binding, so
 * it limits only this agent. Slack and Linear people are found by name or email; Telegram
 * people by their numeric id, or from the people who wrote to the bot. "Specific people" with
 * nobody on the list is never saved (an empty list means everyone), and removing the last
 * person returns the setting to Everyone.
 */

export interface ChannelPeopleSectionProps {
    platform: ChannelPlatform
    connectionId: string
    actions: ChannelsActions
    /** The bot's handle, for "Wrote to @bot". */
    handle: string
    /** The Slack or Linear workspace name, when known. */
    workspaceName?: string | null
}

const ROW = "border-0 border-b border-solid border-border-muted py-3"
const PERSON_ROW =
    "flex items-center gap-2.5 border-0 border-b border-solid border-border-muted py-2.5"
const GROUP = "flex items-center justify-between pt-2 pb-1 text-label text-muted-foreground"
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
// How long the picker waits after the last key before it searches.
const SEARCH_DELAY_MS = 250
// How often the picker asks again while the workspace list loads, and after how many asks
// it slows down.
const LOADING_POLL_MS = 3000
const LOADING_POLLS = 20

const initials = (name: string | null, id: string) =>
    (name ?? id)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join("")

const ago = (t: ReturnType<typeof useT>, iso: string | null): string => {
    if (!iso) return ""
    const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
    if (!Number.isFinite(minutes) || minutes < 1) return t("channels.people.justNow")
    if (minutes < 60) return t("channels.people.minutesAgo", {count: minutes})
    const hours = Math.round(minutes / 60)
    return t("channels.people.hoursAgo", {count: hours})
}

export const ChannelPeopleSection = ({
    platform,
    connectionId,
    actions,
    handle,
    workspaceName,
}: ChannelPeopleSectionProps) => {
    const t = useT(
        channelsActionsCatalog,
        channelsLabelsCatalog,
        channelsPeopleCatalog,
        commonCatalog,
    )
    const isLinear = platform === "linear"
    // Slack and Linear list the people of the workspace; Telegram takes numeric ids.
    const hasDirectory = isWorkspacePlatform(platform)
    const workspace = workspaceName || t("channels.people.theWorkspace")

    const [people, setPeople] = useState<ChannelAudiencePerson[] | null>(null)
    // "Specific people" with nobody added yet is only local: an empty list means everyone.
    const [restrictDraft, setRestrictDraft] = useState(false)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [draft, setDraft] = useState("")
    const [draftError, setDraftError] = useState<string | null>(null)

    // --- the people the picker found -------------------------------------------- //
    const [found, setFound] = useState<ChannelPerson[] | null>(null)
    const [directory, setDirectory] = useState<ChannelPeopleDirectory | null>(null)
    const [searchError, setSearchError] = useState<string | null>(null)
    const [refreshing, setRefreshing] = useState(false)
    const searchSeq = useRef(0)
    const polls = useRef(0)

    const load = useCallback(async () => {
        setError(null)
        try {
            setPeople(await actions.readAudience(connectionId))
        } catch (e) {
            setPeople(null)
            setError(errorMessage(e, tNow("channels.people.readFailed")))
        }
    }, [actions, connectionId])

    useEffect(() => {
        void load()
    }, [load])

    const restricted = restrictDraft || (people?.length ?? 0) > 0

    // Slack people who left the workspace stay listed until removed. Every search also asks
    // for the people on the list, so the workspace list says who left.
    const listedKey = (people ?? []).map((person) => person.id).join(",")

    const search = useCallback(
        async (text: string) => {
            const seq = ++searchSeq.current
            setSearchError(null)
            try {
                const result = await actions.queryPeople(
                    connectionId,
                    text,
                    listedKey ? listedKey.split(",") : undefined,
                )
                if (seq !== searchSeq.current) return
                setFound(result.people)
                setDirectory(result.directory)
            } catch (e) {
                if (seq !== searchSeq.current) return
                setFound([])
                setSearchError(errorMessage(e, tNow("channels.actions.searchPeopleFailed")))
            }
        },
        [actions, connectionId, listedKey],
    )

    // Search as the owner types (Slack and Linear), and once on open for "wrote to the bot".
    useEffect(() => {
        if (!restricted) return
        if (!hasDirectory) {
            void search("")
            return
        }
        const timer = setTimeout(() => void search(draft), SEARCH_DELAY_MS)
        return () => clearTimeout(timer)
    }, [restricted, hasDirectory, draft, search])

    // While the workspace list loads in the background, ask again until it is there. Each
    // answer, a failed one included, sets `found`, which schedules the next ask.
    useEffect(() => {
        if (!restricted || directory?.state !== "loading") {
            polls.current = 0
            return
        }
        // Slower after a while: a large workspace can take minutes to list.
        const wait = polls.current < LOADING_POLLS ? LOADING_POLL_MS : LOADING_POLL_MS * 5
        const timer = setTimeout(() => {
            polls.current += 1
            void search(hasDirectory ? draft : "")
        }, wait)
        return () => clearTimeout(timer)
    }, [restricted, directory, found, draft, hasDirectory, search])

    const write = async (next: ChannelAudiencePerson[]) => {
        setSaving(true)
        setError(null)
        try {
            await actions.writeAudience(connectionId, next)
            setPeople(next)
            // The last person removed: the setting is Everyone again.
            if (next.length === 0) setRestrictDraft(false)
            return true
        } catch (e) {
            setError(errorMessage(e, t("channels.actions.saveAudienceFailed")))
            return false
        } finally {
            setSaving(false)
        }
    }

    const add = async (added: ChannelAudiencePerson[]) => {
        if (!people) return false
        const have = new Set(people.map((person) => person.id))
        // once each, also when the same id is typed twice in one entry
        const fresh = added.filter((person) => !have.has(person.id) && have.add(person.id))
        if (!fresh.length) return true
        return write([...people, ...fresh])
    }

    const addTelegramIds = async () => {
        const ids = splitIdList(draft)
        if (!ids.length) return
        // The check compares the numeric id: a @username would be saved and never match.
        if (ids.some((id) => !/^\d+$/.test(id))) {
            setDraftError(t("channels.people.numericIdOnly"))
            return
        }
        setDraftError(null)
        const byId = new Map((found ?? []).map((person) => [person.id, person]))
        if (await add(ids.map((id) => ({id, name: byId.get(id)?.name ?? null, email: null}))))
            setDraft("")
    }

    const pick = async (person: ChannelPerson) => {
        if (person.isBot) return
        setDraftError(null)
        if (await add([{id: person.id, name: person.name, email: person.email}])) setDraft("")
    }

    const refresh = async () => {
        setRefreshing(true)
        // a search sent before the refresh must not overwrite its answer
        searchSeq.current += 1
        try {
            setDirectory(await actions.refreshPeople(connectionId))
            polls.current = 0
        } catch (e) {
            setSearchError(errorMessage(e, t("channels.actions.refreshPeopleFailed")))
        } finally {
            setRefreshing(false)
        }
    }

    const chosen = new Set((people ?? []).map((person) => person.id))
    const leftIds = (found ?? [])
        .filter((person) => person.isDeleted && chosen.has(person.id))
        .map((person) => person.id)
    const candidates = (found ?? []).filter((person) => !chosen.has(person.id))
    const wrote = candidates.filter((person) => person.source === "recent_senders")
    const inWorkspace = candidates.filter((person) => person.source === "directory")
    const byEmail = candidates.filter((person) => person.source === "email_lookup")
    // Linear has no lookup of one person by email.
    const typedEmail = !isLinear && EMAIL.test(draft.trim())
    // A search that found someone in another section hides the empty "Wrote to" section, so
    // "No match." never sits above a match.
    const otherMatch = found !== null && !wrote.length && (inWorkspace.length || byEmail.length) > 0

    const whoLine = (() => {
        if (people === null) return error ? t("common.unavailable") : t("channels.labels.loading")
        if (!restricted)
            return isLinear
                ? t("channels.people.anyLinearMember")
                : hasDirectory
                  ? t("channels.people.anySlackMember")
                  : t("channels.people.anyTelegramAccount")
        if (!people.length)
            return hasDirectory
                ? t("channels.people.addAtLeastOnePerson")
                : t("channels.people.addAtLeastOneAccount")
        return t(
            hasDirectory
                ? "channels.people.onlyPeopleIgnored"
                : "channels.people.onlyAccountsIgnored",
            {count: people.length},
        )
    })()

    const personItem = (person: ChannelPerson) => (
        <Button
            key={person.id}
            type="button"
            variant="ghost"
            disabled={person.isBot || saving}
            onClick={() => void pick(person)}
            className={`${ROW_BUTTON} w-full gap-2.5 px-1.5 py-1.5`}
            data-testid="channels-people-result"
        >
            <span className="flex size-6 flex-none items-center justify-center rounded-md bg-secondary text-caption font-medium text-muted-foreground">
                {initials(person.name, person.id)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label text-foreground">
                    {person.name ?? person.username ?? person.id}
                </span>
                <span className="truncate text-meta text-muted-foreground">
                    {person.isBot
                        ? t("channels.people.botCannotBeAdded")
                        : [person.email, person.isGuest ? t("channels.people.guest") : null]
                              .filter(Boolean)
                              .join(" · ") || person.id}
                </span>
            </span>
        </Button>
    )

    const directoryResults = (
        <div
            className="flex flex-col rounded-lg bg-muted p-1.5"
            data-testid="channels-people-results"
        >
            {searchError ? <Alert type="error" showIcon message={searchError} /> : null}
            {otherMatch ? null : (
                <div className={GROUP}>
                    <span>{t("channels.people.wroteTo", {handle})}</span>
                </div>
            )}
            {found === null ? (
                <span className="flex items-center gap-2 px-1.5 py-1 text-meta text-muted-foreground">
                    <Spinner size="small" /> {t("channels.labels.looking")}
                </span>
            ) : wrote.length ? (
                wrote.map(personItem)
            ) : otherMatch ? null : (
                <span className="px-1.5 py-1 text-meta text-muted-foreground">
                    {t("channels.people.noMatch")}
                </span>
            )}
            {directory && directory.state !== "unavailable" ? (
                <>
                    <div className={GROUP}>
                        <span>{t("channels.people.inWorkspace", {workspace})}</span>
                        {directory.state === "ready" || directory.state === "failed" ? (
                            <span>
                                {refreshing
                                    ? `${t("channels.people.refreshing")} · `
                                    : directory.state === "ready"
                                      ? `${t("channels.people.updated", {
                                            ago: ago(t, directory.updatedAt),
                                        })} · `
                                      : ""}
                                <Button
                                    type="button"
                                    variant="link"
                                    size="sm"
                                    className="h-auto p-0 text-label"
                                    disabled={refreshing}
                                    onClick={() => void refresh()}
                                    data-testid="channels-people-refresh"
                                >
                                    {t("common.refresh")}
                                </Button>
                            </span>
                        ) : null}
                    </div>
                    {directory.state === "failed" ? (
                        <span
                            className="px-1.5 py-1 text-meta text-muted-foreground"
                            data-testid="channels-people-failed"
                        >
                            {t(
                                isLinear
                                    ? "channels.people.loadFailedLinear"
                                    : "channels.people.loadFailed",
                                {workspace},
                            )}
                        </span>
                    ) : directory.state === "loading" ? (
                        <span className="flex items-center gap-2 px-1.5 py-1 text-meta text-muted-foreground">
                            <Spinner size="small" />{" "}
                            {t(
                                isLinear
                                    ? "channels.people.loadingFromLinear"
                                    : "channels.people.loadingFromSlack",
                            )}
                        </span>
                    ) : !draft.trim() ? (
                        <span className="px-1.5 py-1 text-meta text-muted-foreground">
                            {t("channels.people.typeToSearch")}
                        </span>
                    ) : inWorkspace.length ? (
                        inWorkspace.map(personItem)
                    ) : wrote.length || byEmail.length ? null : (
                        <span className="px-1.5 py-1 text-meta text-muted-foreground">
                            {t("channels.people.noMatch")}
                        </span>
                    )}
                </>
            ) : null}
            {typedEmail && found !== null ? (
                <>
                    <div className={GROUP}>
                        <span>{t("channels.people.byEmail")}</span>
                    </div>
                    {byEmail.length ? (
                        byEmail.map(personItem)
                    ) : candidates.some(
                          (person) =>
                              (person.email ?? "").toLowerCase() === draft.trim().toLowerCase(),
                      ) ? null : (
                        <span className="px-1.5 py-1 text-meta text-muted-foreground">
                            {t("channels.people.noOneWithEmail", {workspace})}
                        </span>
                    )}
                </>
            ) : null}
        </div>
    )

    return (
        <>
            <div className={`flex items-center gap-4 ${ROW}`}>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-body text-foreground">
                        {t("channels.people.whoCanMessage")}
                    </span>
                    <span className="text-label text-muted-foreground">{whoLine}</span>
                </span>
                {saving ? <Spinner size="small" /> : null}
                <Select
                    value={restricted ? "specific" : "everyone"}
                    disabled={people === null || saving}
                    onValueChange={async (value) => {
                        if (value === "specific") {
                            setRestrictDraft(true)
                            return
                        }
                        setRestrictDraft(false)
                        if (people?.length) await write([])
                    }}
                >
                    <SelectTrigger
                        size="sm"
                        className="w-[150px]"
                        data-testid="channels-allowed-mode"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="everyone">{t("common.everyone")}</SelectItem>
                        <SelectItem value="specific">
                            {t("channels.people.specificPeople")}
                        </SelectItem>
                    </SelectContent>
                </Select>
            </div>
            {error ? (
                <div className="flex items-center gap-2 pt-3">
                    <Alert type="error" showIcon message={error} className="flex-1" />
                    {people === null ? (
                        <Button variant="outline" size="sm" onClick={() => void load()}>
                            {t("common.tryAgain")}
                        </Button>
                    ) : null}
                </div>
            ) : null}
            {restricted && people !== null ? (
                <>
                    <div className={`flex flex-col gap-1.5 ${ROW}`}>
                        {hasDirectory ? (
                            <>
                                <Input
                                    value={draft}
                                    onChange={(e) => setDraft(e.target.value)}
                                    placeholder={t(
                                        isLinear
                                            ? "channels.people.searchPlaceholderLinear"
                                            : "channels.people.searchPlaceholder",
                                    )}
                                    className="min-w-0 text-label"
                                    data-testid="channels-allowed-input"
                                />
                                <span className="text-meta text-muted-foreground">
                                    {t(
                                        isLinear
                                            ? "channels.people.searchHelpLinear"
                                            : "channels.people.searchHelp",
                                        {workspace},
                                    )}
                                </span>
                                {directoryResults}
                            </>
                        ) : (
                            <>
                                <div className="flex gap-2">
                                    <Input
                                        value={draft}
                                        onChange={(e) => {
                                            setDraft(e.target.value)
                                            setDraftError(null)
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") void addTelegramIds()
                                        }}
                                        placeholder={t("channels.people.telegramIdPlaceholder")}
                                        inputMode="numeric"
                                        className="min-w-0 flex-1 text-code"
                                        data-testid="channels-allowed-input"
                                    />
                                    <Button
                                        variant="outline"
                                        disabled={!draft.trim() || saving}
                                        onClick={() => void addTelegramIds()}
                                        data-testid="channels-allowed-save"
                                    >
                                        {t("common.add")}
                                    </Button>
                                </div>
                                {draftError ? (
                                    <span
                                        className="text-meta text-destructive"
                                        data-testid="channels-allowed-error"
                                    >
                                        {draftError}
                                    </span>
                                ) : (
                                    <span className="text-meta text-muted-foreground">
                                        {t("channels.people.telegramIdHelp")}
                                    </span>
                                )}
                            </>
                        )}
                    </div>
                    {!hasDirectory && wrote.length ? (
                        <div className="flex flex-col" data-testid="channels-people-wrote">
                            <span className="pt-2.5 pb-0.5 text-label text-muted-foreground">
                                {t("channels.people.wroteToBot")}
                            </span>
                            {wrote.map((person) => (
                                <div key={person.id} className={PERSON_ROW}>
                                    <span className="box-border flex size-6 flex-none items-center justify-center rounded-md bg-secondary text-muted-foreground">
                                        <UsersThree size={12} />
                                    </span>
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate text-label text-foreground">
                                            {person.name ?? person.id}
                                            {person.username ? ` (@${person.username})` : ""}
                                        </span>
                                        <span className="truncate text-code-sm text-muted-foreground">
                                            {person.id}
                                        </span>
                                    </span>
                                    <Button
                                        variant="outline"
                                        size="xs"
                                        disabled={saving}
                                        onClick={() => void pick(person)}
                                    >
                                        {t("common.add")}
                                    </Button>
                                </div>
                            ))}
                        </div>
                    ) : null}
                    {people.length === 0 ? (
                        <div className="pt-3">
                            <Alert
                                type="warning"
                                showIcon
                                message={t("channels.people.untilYouAdd", {handle})}
                            />
                        </div>
                    ) : null}
                    {people.map((person) => (
                        <div
                            key={person.id}
                            className={PERSON_ROW}
                            data-testid="channels-allowed-user"
                        >
                            <span className="box-border flex size-6 flex-none items-center justify-center rounded-md bg-secondary text-caption font-medium text-muted-foreground">
                                {hasDirectory ? (
                                    initials(person.name, person.id)
                                ) : (
                                    <UsersThree size={12} />
                                )}
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col">
                                {hasDirectory ? (
                                    <>
                                        <span className="truncate text-label text-foreground">
                                            {person.name ?? person.id}
                                        </span>
                                        <span className="truncate text-meta text-muted-foreground">
                                            {leftIds.includes(person.id)
                                                ? t(
                                                      isLinear
                                                          ? "channels.people.leftLinear"
                                                          : "channels.people.leftSlack",
                                                  )
                                                : (person.email ?? person.id)}
                                        </span>
                                    </>
                                ) : (
                                    <>
                                        <span className="truncate text-code text-foreground">
                                            {person.id}
                                        </span>
                                        {person.name ? (
                                            <span className="truncate text-meta text-muted-foreground">
                                                {person.name}
                                            </span>
                                        ) : null}
                                    </>
                                )}
                            </span>
                            <SimpleTooltip
                                title={t("channels.people.removePerson", {
                                    name: person.name ?? person.id,
                                })}
                            >
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("channels.people.removePerson", {
                                        name: person.name ?? person.id,
                                    })}
                                    disabled={saving}
                                    onClick={() =>
                                        void write(people.filter((other) => other.id !== person.id))
                                    }
                                >
                                    <X />
                                </Button>
                            </SimpleTooltip>
                        </div>
                    ))}
                </>
            ) : null}
        </>
    )
}
