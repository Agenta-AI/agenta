import {useT, type CatalogKey} from "@agenta/i18n"
import channelsAdvancedCatalog from "@agenta/i18n/catalogs/channels.advanced"
import channelsManageCatalog from "@agenta/i18n/catalogs/channels.manage"
import {
    EmptyRow,
    IconTile,
    ListGroup,
    ListRow,
    ListRowSkeleton,
    LoadErrorBanner,
    type GroupLabelAction,
} from "@agenta/ui/composed"
import {ArrowSquareOutIcon, HashIcon, UsersThreeIcon} from "@phosphor-icons/react"

import {hasChannels, platformLabel} from "../helpers"
import type {ChannelBehaviorState, ChannelPlatform, ChannelSpace} from "../types"

import {LabelledBlock, placeIcon, placeName} from "./parts"
import {PLACE_KEYS} from "./placeCopy"
import type {ChannelPlaces} from "./useChannelPlaces"
import type {DiscordInvite} from "./useDiscordInvite"

type ManageKey = CatalogKey<typeof channelsManageCatalog>

/** The label of the list, and how a first place gets into it. */
const COPY: Record<Exclude<ChannelPlatform, "whatsapp">, {label: ManageKey; empty: ManageKey}> = {
    slack: {label: "channels.manage.channels", empty: "channels.manage.emptySlack"},
    telegram: {label: "channels.manage.groups", empty: "channels.manage.emptyGroups"},
    discord: {label: "channels.manage.channels", empty: "channels.manage.emptyDiscord"},
    teams: {label: "channels.manage.chats", empty: "channels.manage.emptyTeams"},
}

/** The channels or groups it is in. Private chats are the "Direct messages" switch, not a row. */
export const PlacesSection = ({
    platform,
    handle,
    places,
    behavior,
    invite,
    onAdd,
}: {
    platform: Exclude<ChannelPlatform, "whatsapp">
    /** What a person types to invite or mention the bot. */
    handle: string
    places: ChannelPlaces
    behavior: ChannelBehaviorState | null
    invite: DiscordInvite
    /** Opens "Add channels" (Slack). */
    onAdd?: () => void
}) => {
    const t = useT(channelsAdvancedCatalog, channelsManageCatalog)
    const copy = COPY[platform]
    const {url} = invite
    const addToServer: GroupLabelAction | undefined = url
        ? {
              kind: "text",
              label: t("channels.manage.addToServer"),
              icon: <ArrowSquareOutIcon data-icon="inline-start" />,
              onSelect: () => window.open(url, "_blank", "noopener,noreferrer"),
          }
        : undefined
    const label = {
        children: t(copy.label),
        action: onAdd
            ? {kind: "add" as const, label: t("channels.manage.addChannel"), onSelect: onAdd}
            : addToServer,
    }

    /** Why it does not answer in a place that it is in. */
    const offReason = (space: ChannelSpace): string | undefined => {
        if (!behavior) return undefined
        if (!behavior.group) return t(PLACE_KEYS[platform].switchedOff)
        return behavior.spaceIds !== null && !behavior.spaceIds.includes(space.id)
            ? t("channels.manage.offInAdvanced")
            : undefined
    }

    const row = (space: ChannelSpace) => {
        const reason = offReason(space)
        return (
            <ListRow
                key={space.id}
                mark={<IconTile>{placeIcon(space.kind, platform)}</IconTile>}
                title={
                    space.unnamed
                        ? t(
                              space.kind === "topic"
                                  ? "channels.manage.unnamedChannel"
                                  : "channels.manage.unnamedGroup",
                          )
                        : placeName(platform, space.kind, space.name)
                }
                tooltip={space.unnamed ? space.externalId : undefined}
                disabledReason={reason}
                end={{
                    kind: "value",
                    text: reason ? t("channels.manage.off") : t("channels.manage.mentionsOnly"),
                }}
            />
        )
    }

    const shared = places.spaces?.filter((space) => space.kind !== "private")
    return (
        <>
            {places.failed ? (
                <LabelledBlock label={label}>
                    <LoadErrorBanner
                        tone="warning"
                        text={t("channels.manage.loadSpacesFailed", {
                            platform: platformLabel(platform),
                        })}
                        onRetry={() => void places.reload()}
                        retrying={places.retrying}
                    />
                </LabelledBlock>
            ) : (
                <ListGroup label={label} foldKey={shared ? "rows" : "loading"}>
                    {!shared ? (
                        [0, 1].map((index) => (
                            <ListRowSkeleton key={`loading-${index}`} index={index} end />
                        ))
                    ) : shared.length ? (
                        shared.map(row)
                    ) : (
                        <EmptyRow
                            key="empty"
                            icon={hasChannels(platform) ? <HashIcon /> : <UsersThreeIcon />}
                        >
                            {[
                                t(copy.empty, {handle}),
                                platform === "discord"
                                    ? t("channels.manage.discordPrivateChannelHint")
                                    : null,
                            ]
                                .filter(Boolean)
                                .join(" ")}
                        </EmptyRow>
                    )}
                </ListGroup>
            )}
            {invite.failed ? (
                <LoadErrorBanner
                    tone="warning"
                    text={t("channels.manage.loadInviteFailed")}
                    onRetry={() => void invite.reload()}
                    retrying={invite.retrying}
                />
            ) : null}
        </>
    )
}
