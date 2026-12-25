/** The default permissions and the per-tool choices of Agenta tools and of the build kit. */
import {createT, type CatalogKey} from "@agenta/i18n"
import buildKitCatalog from "@agenta/i18n/catalogs/entityUi.buildKit"

import type {PermissionPolicyOption} from "./PermissionPolicySelect"
import type {PermissionPresetOption} from "./ToolPermissionBody"

const t = createT(buildKitCatalog)

type BuildKitKey = CatalogKey<typeof buildKitCatalog>

export const TOOL_PRESETS = ["ask_writes", "allow_all", "always_ask", "deny_all", "custom"] as const
export type ToolPreset = (typeof TOOL_PRESETS)[number]
/** A preset a person can pick; "custom" only reads back what the tools add up to. */
export type PickedPreset = Exclude<ToolPreset, "custom">

export const isPickedPreset = (value: string): value is PickedPreset =>
    value !== "custom" && TOOL_PRESETS.some((preset) => preset === value)

const PRESET_TEXT: Record<ToolPreset, {label: BuildKitKey; help: BuildKitKey}> = {
    ask_writes: {
        label: "entityUi.buildKit.presetAllowReads",
        help: "entityUi.buildKit.presetAllowReadsHelp",
    },
    allow_all: {
        label: "entityUi.buildKit.presetAllowAll",
        help: "entityUi.buildKit.presetAllowAllHelp",
    },
    always_ask: {
        label: "entityUi.buildKit.presetAskAll",
        help: "entityUi.buildKit.presetAskAllHelp",
    },
    deny_all: {label: "entityUi.buildKit.presetOff", help: "entityUi.buildKit.presetOffHelp"},
    custom: {label: "entityUi.buildKit.presetCustom", help: "entityUi.buildKit.presetCustomHelp"},
}

export const toolPresetLabel = (preset: ToolPreset): string => t(PRESET_TEXT[preset].label)

/** The presets in the active language. `fixed`: no tool can be turned off. */
export const toolPresetOptions = ({fixed}: {fixed: boolean}): PermissionPresetOption[] =>
    TOOL_PRESETS.filter((preset) => !(fixed && preset === "deny_all")).map((value) => ({
        value,
        label: toolPresetLabel(value),
        help: t(PRESET_TEXT[value].help),
        ...(value === "custom" ? {disabled: true, separatorBefore: true} : {}),
    }))

const TOOL_CHOICES = [
    {
        value: "allow",
        title: "entityUi.buildKit.toolAllow",
        help: "entityUi.buildKit.toolAllowHelp",
    },
    {value: "ask", title: "entityUi.buildKit.toolAsk", help: "entityUi.buildKit.toolAskHelp"},
    {value: "deny", title: "entityUi.buildKit.toolOff", help: "entityUi.buildKit.toolOffHelp"},
] as const satisfies readonly {value: string; title: BuildKitKey; help: BuildKitKey}[]

export type ToolChoice = (typeof TOOL_CHOICES)[number]["value"]

/** What one tool can be set to, in the active language. */
export const toolChoiceOptions = (
    without: readonly ToolChoice[] = [],
): readonly PermissionPolicyOption[] =>
    TOOL_CHOICES.filter(({value}) => !without.includes(value)).map(({value, title, help}) => ({
        value,
        title: t(title),
        help: t(help),
    }))
