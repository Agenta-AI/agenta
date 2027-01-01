import {useT, type CatalogKey} from "@agenta/i18n"
import channelsListCatalog from "@agenta/i18n/catalogs/channels.list"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {EmptyRow, IconTile, ListGroup, ListRow} from "@agenta/ui/composed"
import {PhoneIcon, RobotIcon} from "@agenta/ui/icons"
import {HashIcon} from "@phosphor-icons/react"

import {connectionKindLabel, connectionRowText, platformLabel} from "./helpers"
import {platformLogo} from "./icons"
import type {ChannelConnection, ChannelPlatform} from "./types"

export interface ChannelConnectionListProps {
    platform: ChannelPlatform
    /** This agent's connections on the platform. */
    connections: ChannelConnection[]
    hostedHandle?: string
    onSelect: (connectionId: string) => void
    onAdd: () => void
}

type ListText = CatalogKey<typeof channelsListCatalog>

/** What the platform's connections are called, and how to add the first and the next one. */
const TEXTS = {
    slack: {
        label: "channels.list.workspaces",
        addFirst: "channels.list.addFirstWorkspace",
        add: "channels.list.addWorkspace",
        empty: "channels.list.noWorkspaces",
        Icon: HashIcon,
    },
    whatsapp: {
        label: "channels.list.numbers",
        addFirst: "channels.list.addFirstNumber",
        add: "channels.list.addNumber",
        empty: "channels.list.noNumbers",
        Icon: PhoneIcon,
    },
    bot: {
        label: "channels.list.bots",
        addFirst: "channels.list.addBot",
        add: "channels.list.addBot",
        empty: "channels.list.noBots",
        Icon: RobotIcon,
    },
} satisfies Record<
    string,
    Record<"label" | "addFirst" | "add" | "empty", ListText> & {Icon: unknown}
>

/** Every workspace, bot or number this agent answers through on one platform. */
export const ChannelConnectionList = ({
    platform,
    connections,
    hostedHandle,
    onSelect,
    onAdd,
}: ChannelConnectionListProps) => {
    const t = useT(channelsListCatalog, commonCatalog)
    const texts = TEXTS[platform === "slack" || platform === "whatsapp" ? platform : "bot"]
    // The Agenta bot answers as one agent: the next bot is the customer's own.
    const ownBotNext = texts === TEXTS.bot && connections.some((c) => c.kind === "hosted")
    const addText = !connections.length
        ? texts.addFirst
        : ownBotNext
          ? "channels.list.addOwnBot"
          : texts.add

    /** The workspace; the app too when the workspace holds more than one. */
    const nameOf = (connection: ChannelConnection) => {
        const {workspaceName} = connection
        const alone = connections.every(
            (other) => other === connection || other.workspaceName !== workspaceName,
        )
        return platform === "slack" && workspaceName && alone
            ? workspaceName
            : connectionRowText(connection, hostedHandle).title
    }

    return (
        <div data-testid="channels-connection-list">
            <ListGroup
                label={{
                    children: t(texts.label),
                    action: {kind: "add", label: t(addText), onSelect: onAdd},
                }}
                foldKey={platform}
            >
                {connections.length ? (
                    connections.map((connection, index) => {
                        const id = connection.connectionId
                        const {detail} = connectionRowText(connection, hostedHandle)
                        return (
                            <ListRow
                                key={id ?? index}
                                focusKey={id ?? undefined}
                                mark={<IconTile>{platformLogo(platform)}</IconTile>}
                                title={nameOf(connection)}
                                tooltip={detail}
                                end={
                                    connection.status === "revoked"
                                        ? {
                                              kind: "badge",
                                              badge: {
                                                  kind: "status",
                                                  tone: "warning",
                                                  label: t("common.needsAttention"),
                                                  tooltip: detail,
                                              },
                                          }
                                        : {kind: "value", text: connectionKindLabel(connection)}
                                }
                                disabledReason={id ? undefined : t("channels.list.stillSettingUp")}
                                onPick={() => id && onSelect(id)}
                            />
                        )
                    })
                ) : (
                    <EmptyRow key="empty" icon={<texts.Icon />}>
                        {t(texts.empty, {platform: platformLabel(platform)})}
                    </EmptyRow>
                )}
            </ListGroup>
        </div>
    )
}
