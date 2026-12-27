import type {KeyboardEvent, ReactNode, RefObject} from "react"

import {useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsLabelsCatalog from "@agenta/i18n/catalogs/channels.labels"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadErrorBanner} from "@agenta/ui/composed"
import {Button, GlideList, MENU_ITEM, SkeletonBlock, Spinner, cn} from "@agenta/ui/ui"

import type {ChannelPerson} from "../types"

import {PersonMark} from "./person"
import type {PeopleSearch} from "./usePeopleSearch"

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

const useAgo = () => {
    const t = useT(channelsPeopleCatalog)
    return (iso: string | null): string => {
        if (!iso) return ""
        const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
        if (!Number.isFinite(minutes) || minutes < 1) return t("channels.people.justNow")
        if (minutes < 60) return t("channels.people.minutesAgo", {count: minutes})
        return t("channels.people.hoursAgo", {count: Math.round(minutes / 60)})
    }
}

const Heading = ({children}: {children: ReactNode}) => (
    <div className="flex min-h-6 items-center gap-1 px-1.5 text-meta font-medium text-muted-foreground">
        {children}
    </div>
)

const Note = ({children}: {children: ReactNode}) => (
    <div className="flex min-h-8 items-center gap-2 px-2 text-label text-muted-foreground">
        {children}
    </div>
)

const PersonResult = ({person, onPick}: {person: ChannelPerson; onPick: () => void}) => {
    const t = useT(channelsPeopleCatalog)
    const detail = person.isBot
        ? t("channels.people.botCannotBeAdded")
        : [person.email, person.isGuest ? t("channels.people.guest") : null]
              .filter(Boolean)
              .join(" · ") || person.id
    return (
        <button
            type="button"
            disabled={person.isBot}
            data-disabled={person.isBot || undefined}
            onClick={onPick}
            className={cn(MENU_ITEM, "border-0 bg-transparent text-left font-[inherit] focus-ring")}
            data-testid="channels-people-result"
        >
            <PersonMark person={person} size={16} isBot={person.isBot} />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-label font-medium text-foreground">
                    {person.name ?? person.username ?? person.id}
                </span>
                <span className="truncate text-meta font-medium text-muted-foreground">
                    {detail}
                </span>
            </span>
        </button>
    )
}

/** What a search of Slack people found, in the popover under the search field. */
export const PeopleResults = ({
    query,
    search,
    people,
    handle,
    workspace,
    field,
    onPick,
}: {
    query: string
    search: PeopleSearch
    /** The found people who are not on the list yet. */
    people: readonly ChannelPerson[]
    handle: string
    workspace: string
    /** Around the search field: ArrowUp on the first person goes back to it. */
    field: RefObject<HTMLElement | null>
    onPick: (person: ChannelPerson) => void
}) => {
    const t = useT(
        channelsActionsCatalog,
        channelsLabelsCatalog,
        channelsPeopleCatalog,
        commonCatalog,
    )
    const ago = useAgo()
    const {found, directory, failed, searching, refreshing} = search
    const loading = searching || found === null
    const wrote = people.filter((person) => person.source === "recent_senders")
    const inWorkspace = people.filter((person) => person.source === "directory")
    const byEmail = people.filter((person) => person.source === "email_lookup")
    const typed = query.trim()
    const email = EMAIL.test(typed)
    const emailMatched = people.some(
        (person) => person.email?.toLowerCase() === typed.toLowerCase(),
    )
    const noMatch =
        !loading &&
        !failed &&
        !email &&
        typed !== "" &&
        people.length === 0 &&
        directory?.state !== "loading" &&
        directory?.state !== "failed"

    const move = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        ]
        const at = buttons.findIndex((button) => button === document.activeElement)
        const next = at + (event.key === "ArrowDown" ? 1 : -1)
        if (next < 0) field.current?.querySelector("input")?.focus()
        else buttons[next]?.focus()
    }

    const rows = (list: readonly ChannelPerson[]) =>
        list.map((person) => (
            <PersonResult key={person.id} person={person} onPick={() => onPick(person)} />
        ))

    const problem = (text: string, onRetry: () => void, retrying: boolean) => (
        <div className="p-2">
            <LoadErrorBanner tone="warning" text={text} onRetry={onRetry} retrying={retrying} />
        </div>
    )

    const directoryBody = () => {
        if (directory?.state === "loading")
            return (
                <Note>
                    <Spinner size="small" /> {t("channels.people.loadingFromSlack")}
                </Note>
            )
        if (!typed) return <Note>{t("channels.people.typeToSearch")}</Note>
        return rows(inWorkspace)
    }

    const directoryShown =
        directory?.state === "loading" ||
        (directory?.state === "ready" &&
            (refreshing || !typed || inWorkspace.length > 0 || noMatch))

    return (
        <GlideList
            onKeyDown={move}
            className="min-h-0 overflow-y-auto overscroll-contain"
            data-testid="channels-people-results"
        >
            {failed === "search"
                ? problem(t("channels.actions.searchPeopleFailed"), search.retrySearch, searching)
                : null}
            {loading && !failed ? (
                <>
                    <Heading>{t("channels.people.wroteTo", {handle})}</Heading>
                    <div role="status" aria-busy aria-label={t("channels.labels.looking")}>
                        {["w-52", "w-36"].map((width) => (
                            <div key={width} className="flex h-8.5 items-center gap-2 px-2">
                                <SkeletonBlock shape="mark" className="size-4 shrink-0" />
                                <SkeletonBlock className={cn("h-2.5", width)} />
                            </div>
                        ))}
                    </div>
                </>
            ) : wrote.length ? (
                <>
                    <Heading>{t("channels.people.wroteTo", {handle})}</Heading>
                    {rows(wrote)}
                </>
            ) : null}
            {failed === "refresh"
                ? problem(
                      t("channels.actions.refreshPeopleFailed"),
                      () => void search.refresh(),
                      refreshing,
                  )
                : directory?.state === "failed"
                  ? problem(
                        t("channels.people.loadFailed", {workspace}),
                        () => void search.refresh(),
                        refreshing,
                    )
                  : null}
            {directoryShown ? (
                <>
                    <Heading>
                        <span className="truncate">
                            {[
                                t("channels.people.inWorkspace", {workspace}),
                                refreshing
                                    ? t("channels.people.refreshing")
                                    : directory.state === "ready"
                                      ? t("channels.people.updated", {
                                            ago: ago(directory.updatedAt),
                                        })
                                      : null,
                            ]
                                .filter(Boolean)
                                .join(" · ")}
                        </span>
                        {directory.state === "ready" && !refreshing ? (
                            <>
                                <span aria-hidden>·</span>
                                <Button
                                    variant="link"
                                    className="h-auto shrink-0 p-0 text-meta font-medium text-muted-foreground hover:text-foreground"
                                    onClick={() => void search.refresh()}
                                    data-testid="channels-people-refresh"
                                >
                                    {t("common.refresh")}
                                </Button>
                            </>
                        ) : null}
                    </Heading>
                    {loading ? null : directoryBody()}
                </>
            ) : null}
            {email && !loading && !failed && (byEmail.length || !emailMatched) ? (
                <>
                    <Heading>{t("channels.people.byEmail")}</Heading>
                    {byEmail.length ? (
                        rows(byEmail)
                    ) : (
                        <Note>{t("channels.people.noOneWithEmail", {workspace})}</Note>
                    )}
                </>
            ) : null}
            {!typed &&
            !loading &&
            !failed &&
            !people.length &&
            directory?.state === "unavailable" ? (
                <Note>{t("channels.people.typeToSearch")}</Note>
            ) : null}
            {noMatch ? (
                <div
                    role="status"
                    className="px-2 py-4 text-center text-body-sm text-muted-foreground"
                >
                    {t("channels.people.noPeopleMatch", {query: typed})}
                </div>
            ) : null}
        </GlideList>
    )
}
