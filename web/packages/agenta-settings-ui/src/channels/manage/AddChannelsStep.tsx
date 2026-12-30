import {richText, useT} from "@agenta/i18n"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    EmptyRow,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorBanner,
    LoadingButton,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {MagnifyingGlassIcon} from "@agenta/ui/icons"
import {PaneFooter} from "@agenta/ui/pane"
import {Button} from "@agenta/ui/ui"
import {HashIcon} from "@phosphor-icons/react"

import type {ChannelSpaceCandidate} from "../types"

import {LabelledBlock, placeName} from "./parts"
import {candidateKey, type ChannelPicker} from "./useChannelPicker"

const bare = (text: string) => text.trim().toLowerCase().replace(/^#/, "")

/** Slack › Add channels: check one or more channels that the app can see. */
export const AddChannelsStep = ({picker, handle}: {picker: ChannelPicker; handle: string}) => {
    const t = useT(channelsManageCatalog, commonCatalog)
    const {candidates, failed, query, setQuery, picked, notAdded, adding} = picker
    const offered = candidates?.filter((candidate) => !candidate.isConfigured)
    const needle = bare(query)
    const shown = offered?.filter((candidate) => bare(candidate.displayName).includes(needle))
    const text = t("channels.manage.slackChannels")

    const endOf = (candidate: ChannelSpaceCandidate): ListRowEnd | undefined => {
        if (notAdded.includes(candidateKey(candidate)))
            return {
                kind: "badge",
                badge: {
                    kind: "status",
                    tone: "destructive",
                    label: t("channels.manage.notAdded"),
                },
            }
        if (candidate.membership === "invite_required")
            return {kind: "value", text: t("channels.manage.private")}
        if (candidate.membership === "member")
            return {kind: "value", text: t("channels.manage.inChannel")}
        return undefined
    }

    const row = (candidate: ChannelSpaceCandidate) => {
        const key = candidateKey(candidate)
        return (
            <ListRow
                key={key}
                title={placeName("slack", candidate.kind, candidate.displayName)}
                checkbox={{
                    checked: picked.includes(key),
                    onChange: (next) => picker.toggle(key, next),
                }}
                disabledReason={
                    adding
                        ? t("common.working")
                        : candidate.membership === "invite_required"
                          ? t("channels.manage.runInviteFirst")
                          : undefined
                }
                end={endOf(candidate)}
            />
        )
    }

    const problem = failed ? (
        <LoadErrorBanner
            tone="warning"
            text={t("channels.manage.loadSlackChannelsFailed")}
            onRetry={() => void picker.list()}
            retrying={picker.retrying}
        />
    ) : null

    return (
        <>
            {/* The last list stays usable under the line. */}
            {failed && offered ? problem : null}
            {failed && !offered ? (
                <LabelledBlock label={{children: text}}>{problem}</LabelledBlock>
            ) : (
                <ListGroup
                    label={{
                        children: text,
                        search: {
                            value: query,
                            onChange: setQuery,
                            placeholder: t("channels.manage.searchChannels"),
                            disabled: adding,
                        },
                    }}
                    foldKey={shown ? `rows ${needle}` : "loading"}
                >
                    {!shown ? (
                        [1, 0, 3].map((index) => <ListRowSkeleton key={index} index={index} />)
                    ) : shown.length ? (
                        shown.map(row)
                    ) : needle ? (
                        <EmptyRow
                            key="no-match"
                            icon={<MagnifyingGlassIcon />}
                            onClearSearch={() => setQuery("")}
                        >
                            {t("channels.manage.noChannelMatches", {query: query.trim()})}
                        </EmptyRow>
                    ) : (
                        <EmptyRow key="empty" icon={<HashIcon />}>
                            {t("channels.manage.noNewChannels")}
                        </EmptyRow>
                    )}
                </ListGroup>
            )}
            {shown?.some((candidate) => candidate.membership === "invite_required") ? (
                <p className="m-0 text-meta text-muted-foreground">
                    {richText(t("channels.manage.privateHint", {handle}), {
                        code: (code) => <code className="font-mono text-code-sm">{code}</code>,
                    })}
                </p>
            ) : null}
            <PaneFooter>
                <Button variant="ghost" disabled={adding} onClick={picker.close}>
                    {t("common.cancel")}
                </Button>
                <LoadingButton
                    loading={adding}
                    disabled={!picked.length}
                    onClick={() => void picker.add()}
                    data-testid="channels-space-add"
                >
                    {picked.length > 1
                        ? t("channels.manage.addChannels", {count: picked.length})
                        : t("channels.manage.addChannel")}
                </LoadingButton>
            </PaneFooter>
        </>
    )
}
