/** The `/` palette's spec: its trigger, its label and its Enter verb. */
import {createT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"

import type {PaletteSpec} from "./palette"
import type {SlashCommandSection} from "./slashCommands"

const tNow = createT(uiChatInputCatalog)

export const slashPaletteSpec = (sections: SlashCommandSection[]): PaletteSpec => ({
    key: "slash",
    trigger: "/",
    allowSlashInQuery: false,
    get label() {
        return tNow("ui.chatInput.commands")
    },
    sections,
    filterMode: "label",
    get pickVerb() {
        return tNow("ui.chatInput.select")
    },
    emptyText: (query) => tNow("ui.chatInput.noCommand", {query}),
    get emptyLabel() {
        return tNow("ui.chatInput.commandsAndSkills")
    },
})
