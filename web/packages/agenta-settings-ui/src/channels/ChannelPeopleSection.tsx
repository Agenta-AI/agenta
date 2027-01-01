import {useT} from "@agenta/i18n"
import channelsPeopleCatalog from "@agenta/i18n/catalogs/channels.people"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {Banner, ChoiceSwitch, FieldSkeleton, LoadErrorBanner} from "@agenta/ui/composed"
import {UserListIcon} from "@agenta/ui/icons"
import {Field} from "@agenta/ui/ui"
import {UsersThreeIcon} from "@phosphor-icons/react"

import {platformLabel} from "./helpers"
import {LabelledBlock} from "./manage/parts"
import {SlackPeople} from "./manage/SlackPeople"
import {TelegramPeople} from "./manage/TelegramPeople"
import type {ChannelAudience} from "./manage/useChannelAudience"
import type {ChannelsActions} from "./types"

export interface ChannelPeopleSectionProps {
    platform: "slack" | "telegram"
    connectionId: string
    actions: ChannelsActions
    audience: ChannelAudience
    /** The bot's handle, for "Wrote to @bot". */
    handle: string
    /** The Slack workspace name, when known. */
    workspaceName?: string | null
}

/** "Who can message it": everyone, or the people on this agent's list. It saves at once. */
export const ChannelPeopleSection = ({
    platform,
    connectionId,
    actions,
    audience,
    handle,
    workspaceName,
}: ChannelPeopleSectionProps) => {
    const t = useT(channelsPeopleCatalog, commonCatalog)
    const label = t("channels.people.whoCanMessage")
    if (audience.failed)
        return (
            <LabelledBlock label={{children: label, tone: "field"}}>
                <LoadErrorBanner
                    tone="warning"
                    text={t("channels.people.readFailed")}
                    onRetry={() => void audience.reload()}
                    retrying={audience.retrying}
                />
            </LabelledBlock>
        )
    if (audience.people === null) return <FieldSkeleton label={label} control="scope" />
    return (
        <>
            <Field label={label}>
                <ChoiceSwitch
                    aria-label={label}
                    stacked="auto"
                    value={audience.choice}
                    onChange={audience.choose}
                    saving={audience.saving}
                    choices={[
                        {
                            value: "everyone",
                            icon: <UsersThreeIcon />,
                            label: t("common.everyone"),
                            note: t("channels.people.anyoneIn", {
                                platform: platformLabel(platform),
                            }),
                        },
                        {
                            value: "specific",
                            icon: <UserListIcon />,
                            label: t("channels.people.specificPeople"),
                            note: t("channels.people.onlyAdded"),
                        },
                    ]}
                />
            </Field>
            {!audience.restricted ? null : (
                <>
                    {audience.people.length === 0 ? (
                        <Banner tone="warning">{t("channels.people.untilYouAdd", {handle})}</Banner>
                    ) : null}
                    {platform === "slack" ? (
                        <SlackPeople
                            connectionId={connectionId}
                            actions={actions}
                            audience={audience}
                            handle={handle}
                            workspaceName={workspaceName}
                        />
                    ) : (
                        <TelegramPeople
                            connectionId={connectionId}
                            actions={actions}
                            audience={audience}
                        />
                    )}
                </>
            )}
        </>
    )
}
