import {useRef} from "react"

import {useT} from "@agenta/i18n"
import channelsActionsCatalog from "@agenta/i18n/catalogs/channels.actions"
import channelsAdvancedCatalog from "@agenta/i18n/catalogs/channels.advanced"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {
    EmptyRow,
    FieldSkeleton,
    ListGroup,
    ListGroupSkeleton,
    LoadErrorBanner,
} from "@agenta/ui/composed"
import {PaperPlaneTiltIcon} from "@agenta/ui/icons"
import {HashIcon, UsersThreeIcon} from "@phosphor-icons/react"

import {hasChannels} from "./helpers"
import {LabelledBlock, placeName, SwitchRow} from "./manage/parts"
import {PlaceChoice} from "./manage/PlaceChoice"
import {PLACE_KEYS} from "./manage/placeCopy"
import {useSettingNotSaved, useToolSettings} from "./manage/useToolSettings"
import type {ChannelBehaviorState, ChannelPlatform, ChannelSpace, ChannelsActions} from "./types"

export interface ChannelAnswersInProps {
    /** Where the agent answers now; null while it loads. */
    behavior: ChannelBehaviorState | null
    /** It did not load. */
    failure?: {retrying: boolean; onRetry: () => void}
    /** The channels (or groups) the bot is in that have a place row, for the checklist. */
    channels: ChannelSpace[]
    /** Save "Channels it answers in": null for every channel, else the chosen space ids. */
    onSave: (channels: string[] | null) => Promise<void>
    /** True while any save of where it answers runs (this choice or a switch). */
    busy?: boolean
    /** This choice is the one that saves. */
    saving?: boolean
}

export interface ChannelAdvancedSectionProps {
    platform: ChannelPlatform
    connectionId: string
    actions: ChannelsActions
    /** "Channels it answers in"; left out where the agent answers only in DMs. */
    answersIn?: ChannelAnswersInProps
}

const placesIcon = (platform: ChannelPlatform) =>
    hasChannels(platform) ? <HashIcon /> : <UsersThreeIcon />

/**
 * "Channels it answers in" ("Groups it answers in" on Telegram). A channel left unchecked stays
 * listed in the view, marked Off, and one that the bot joins later is off until it is checked.
 */
const AnswersInChoice = ({
    platform,
    connectionId,
    answersIn,
}: {
    platform: ChannelPlatform
    connectionId: string
    answersIn: ChannelAnswersInProps
}) => {
    const t = useT(channelsActionsCatalog, channelsAdvancedCatalog)
    const notSaved = useSettingNotSaved(connectionId)
    const {behavior, failure, channels, onSave, busy = false, saving = false} = answersIn
    const keys = PLACE_KEYS[platform]
    const title = t(keys.answersIn)

    const save = async (next: string[] | null): Promise<boolean> => {
        try {
            await onSave(next)
            return true
        } catch {
            notSaved(() => void latest.current(next))
            return false
        }
    }
    const latest = useRef(save)
    latest.current = save

    if (failure)
        return (
            <LabelledBlock label={{children: title, tone: "field"}}>
                <LoadErrorBanner
                    tone="warning"
                    text={t("channels.actions.readBehaviorFailed")}
                    onRetry={failure.onRetry}
                    retrying={failure.retrying}
                />
            </LabelledBlock>
        )
    if (behavior === null) return <FieldSkeleton label={title} control="scope" />
    if (!behavior.group)
        return (
            <ListGroup label={{children: title, tone: "field", help: t(keys.answersInHelp)}}>
                <EmptyRow icon={placesIcon(platform)}>{t(keys.switchedOff)}</EmptyRow>
            </ListGroup>
        )
    return (
        <PlaceChoice
            title={title}
            help={t(keys.answersInHelp)}
            icon={placesIcon(platform)}
            all={{label: t(keys.all), note: t(keys.allNote)}}
            onlyNote={t(keys.onlyNote)}
            stored={behavior.spaceIds}
            places={channels.map((channel) => ({
                id: channel.id,
                name: placeName(platform, channel.kind, channel.name),
            }))}
            emptyText={t(keys.noneYet)}
            noneText={t(keys.noneCheckedAnswers)}
            hint={t(keys.joinsLater)}
            saving={saving}
            disabled={busy}
            onSave={save}
            testId="channels-advanced-answers"
        />
    )
}

/**
 * The "Advanced" level: what the agent's channel tools may do through this bot (post outside the
 * conversation that woke it, search and read), and where it answers. It loads when it opens.
 */
export const ChannelAdvancedSection = ({
    platform,
    connectionId,
    actions,
    answersIn,
}: ChannelAdvancedSectionProps) => {
    const t = useT(channelsActionsCatalog, channelsAdvancedCatalog, commonCatalog)
    const keys = PLACE_KEYS[platform]
    const tools = useToolSettings(platform, connectionId, actions)
    const {settings, saving} = tools

    if (tools.failed)
        return (
            <LoadErrorBanner
                tone="warning"
                text={t("channels.actions.readBotSettingsFailed")}
                onRetry={() => void tools.reload()}
                retrying={tools.retrying}
            />
        )
    if (!settings)
        return (
            <div
                role="status"
                aria-busy
                aria-label={t("common.loading")}
                className="flex min-w-0 flex-col gap-4"
            >
                <ListGroupSkeleton label rows={1} />
                <FieldSkeleton control="scope" />
            </div>
        )
    return (
        <div className="ag-pane-swap flex min-w-0 flex-col gap-4" data-testid="channels-advanced">
            <ListGroup
                label={{children: t("channels.advanced.posting"), help: t(keys.canPostHelp)}}
            >
                <SwitchRow
                    icon={<PaperPlaneTiltIcon />}
                    title={t("channels.advanced.canPostOutside")}
                    checked={
                        saving?.canPostOutsideConversation ?? settings.canPostOutsideConversation
                    }
                    saving={saving?.canPostOutsideConversation !== undefined}
                    disabled={saving !== null}
                    onChange={(next) => void tools.save({canPostOutsideConversation: next})}
                    testId="channels-advanced-post"
                />
            </ListGroup>
            <PlaceChoice
                title={t(keys.readTitle)}
                help={platform === "telegram" ? t("channels.advanced.telegramReadHelp") : undefined}
                icon={placesIcon(platform)}
                all={{label: t(keys.readAll), note: t(keys.readAllNote)}}
                onlyNote={t(keys.readOnlyNote)}
                stored={settings.readableSpaceKeys}
                places={
                    tools.channels?.map((channel) => ({
                        id: channel.key,
                        name: placeName(platform, channel.kind, channel.name),
                    })) ?? null
                }
                placesFailure={
                    tools.channelsFailed
                        ? {
                              text: t("channels.advanced.listChannelsFailed"),
                              retrying: tools.channelsRetrying,
                              onRetry: () => void tools.reloadChannels(),
                          }
                        : undefined
                }
                emptyText={t(keys.noneYet)}
                noneText={t(keys.noneCheckedRead)}
                saving={saving?.readableSpaceKeys !== undefined}
                disabled={saving !== null}
                onSave={(next) => tools.save({readableSpaceKeys: next})}
                testId="channels-advanced-read"
            />
            {answersIn ? (
                <AnswersInChoice
                    platform={platform}
                    connectionId={connectionId}
                    answersIn={answersIn}
                />
            ) : null}
        </div>
    )
}
