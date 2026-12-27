import type {CatalogKey} from "@agenta/i18n"
import type channelsAdvancedCatalog from "@agenta/i18n/catalogs/channels.advanced"

import type {ChannelPlatform} from "../types"

type AdvancedKey = CatalogKey<typeof channelsAdvancedCatalog>

/** The words for a platform's shared places: channels on Slack, groups on Telegram and
 *  WhatsApp, chats (team channels and group chats) on Teams. */
interface PlaceKeys {
    answersIn: AdvancedKey
    answersInHelp: AdvancedKey
    switchedOff: AdvancedKey
    all: AdvancedKey
    allNote: AdvancedKey
    onlyNote: AdvancedKey
    noneYet: AdvancedKey
    noneCheckedAnswers: AdvancedKey
    joinsLater: AdvancedKey
    canPostHelp: AdvancedKey
    readTitle: AdvancedKey
    readAll: AdvancedKey
    readAllNote: AdvancedKey
    readOnlyNote: AdvancedKey
    noneCheckedRead: AdvancedKey
}

const GROUP_KEYS: PlaceKeys = {
    answersIn: "channels.advanced.groupsAnswersIn",
    answersInHelp: "channels.advanced.answersInHelp",
    switchedOff: "channels.advanced.groupsSwitchedOff",
    all: "channels.advanced.allGroups",
    allNote: "channels.advanced.everyGroup",
    onlyNote: "channels.advanced.onlyCheckedGroups",
    noneYet: "channels.advanced.noGroupYet",
    noneCheckedAnswers: "channels.advanced.noGroupCheckedAnswers",
    joinsLater: "channels.advanced.groupJoinsLater",
    canPostHelp: "channels.advanced.canPostHelpGroup",
    readTitle: "channels.advanced.canSearchRead",
    readAll: "channels.advanced.allChannels",
    readAllNote: "channels.advanced.everyChannel",
    readOnlyNote: "channels.advanced.onlyCheckedChannels",
    noneCheckedRead: "channels.advanced.noGroupCheckedRead",
}

export const PLACE_KEYS: Record<ChannelPlatform, PlaceKeys> = {
    slack: {
        answersIn: "channels.advanced.channelsAnswersIn",
        answersInHelp: "channels.advanced.answersInHelpSlack",
        switchedOff: "channels.advanced.channelsSwitchedOff",
        all: "channels.advanced.allChannels",
        allNote: "channels.advanced.everyChannel",
        onlyNote: "channels.advanced.onlyCheckedChannels",
        noneYet: "channels.advanced.noChannelYet",
        noneCheckedAnswers: "channels.advanced.noChannelCheckedAnswers",
        joinsLater: "channels.advanced.channelJoinsLater",
        canPostHelp: "channels.advanced.canPostHelpChannel",
        readTitle: "channels.advanced.canSearchRead",
        readAll: "channels.advanced.allChannels",
        readAllNote: "channels.advanced.everyChannel",
        readOnlyNote: "channels.advanced.onlyCheckedChannels",
        noneCheckedRead: "channels.advanced.noChannelCheckedRead",
    },
    telegram: GROUP_KEYS,
    whatsapp: GROUP_KEYS,
    discord: {
        answersIn: "channels.advanced.channelsAnswersIn",
        answersInHelp: "channels.advanced.answersInHelpChannels",
        switchedOff: "channels.advanced.channelsSwitchedOff",
        all: "channels.advanced.allChannels",
        allNote: "channels.advanced.everyChannel",
        onlyNote: "channels.advanced.onlyCheckedChannels",
        noneYet: "channels.advanced.noChannelYet",
        noneCheckedAnswers: "channels.advanced.noChannelCheckedAnswers",
        joinsLater: "channels.advanced.channelJoinsLater",
        canPostHelp: "channels.advanced.canPostHelpChannel",
        readTitle: "channels.advanced.canSearchRead",
        readAll: "channels.advanced.allChannels",
        readAllNote: "channels.advanced.everyChannel",
        readOnlyNote: "channels.advanced.onlyCheckedChannels",
        noneCheckedRead: "channels.advanced.noChannelCheckedRead",
    },
    teams: {
        answersIn: "channels.advanced.chatsAnswersIn",
        answersInHelp: "channels.advanced.answersInHelpTeams",
        switchedOff: "channels.advanced.chatsSwitchedOff",
        all: "channels.advanced.allChats",
        allNote: "channels.advanced.everyChat",
        onlyNote: "channels.advanced.onlyCheckedChats",
        noneYet: "channels.advanced.noChatYet",
        noneCheckedAnswers: "channels.advanced.noChatCheckedAnswers",
        joinsLater: "channels.advanced.chatJoinsLater",
        canPostHelp: "channels.advanced.canPostHelpChat",
        readTitle: "channels.advanced.chatsCanSearchRead",
        readAll: "channels.advanced.allChats",
        readAllNote: "channels.advanced.everyChat",
        readOnlyNote: "channels.advanced.onlyCheckedChats",
        noneCheckedRead: "channels.advanced.noChatCheckedRead",
    },
}
