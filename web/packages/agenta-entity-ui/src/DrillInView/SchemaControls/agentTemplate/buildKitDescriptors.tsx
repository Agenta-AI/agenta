/**
 * Build-kit presentation: the user-facing copy for every row of the playground build kit, and the
 * `describe*` classifiers that turn an overlay entry into an {@link ItemDescriptor}.
 *
 * The overlay is model-facing config — a platform tool arrives as `{type:"platform", op}` and an
 * embed as an `@ag.embed` reference — so the wire carries no readable name or description and this
 * table supplies both. Wording follows the chat skin's platform glossary (`PLATFORM_TERMS` in
 * @agenta/chat) so a tool reads the same in this list as it does in the transcript: a revision is
 * "changes", a span is a "run", a subscription is a "trigger", a session is "this chat".
 *
 * Kept beside itemDescriptors.tsx for the same reason: the table and the classifiers that read it
 * live together.
 */
import {createT, type CatalogKey} from "@agenta/i18n"
import buildKitCatalog from "@agenta/i18n/catalogs/entityUi.buildKit"
import {Wrench} from "@phosphor-icons/react"

import type {ItemDescriptor} from "./itemDescriptors"

const t = createT(buildKitCatalog)

type BuildKitKey = CatalogKey<typeof buildKitCatalog>

interface BuildKitCopy {
    name: string
    description: string
}

interface BuildKitCopyKeys {
    name: BuildKitKey
    description: BuildKitKey
}

/** The reserved prefix on an Agenta-owned embed slug, dropped before the slug is read out. */
const AGENTA_SLUG_PREFIX = "__ag__"

/** Sentence-case a `verb_noun` or `verb-noun` key: `pause_schedule` -> "Pause schedule". Deliberately not
 * `humanizeActionKey`, which is for provider action keys and carries their acronym table. */
function humanizeKey(key: string): string {
    const words = key
        .replace(AGENTA_SLUG_PREFIX, "")
        .split(/[-_\s]+/)
        .filter(Boolean)
    if (words.length === 0) return key
    return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(" ")
}

const WIRE_KEY = /^[a-z0-9]+([-_][a-z0-9]+)*$/

/** Copy for the ops the build kit ships. A missing op falls back to a humanized `op`. */
const BUILD_KIT_TOOL_COPY: Record<string, BuildKitCopyKeys> = {
    list_channel_destinations: {
        name: "entityUi.buildKit.listChannelDestinationsName",
        description: "entityUi.buildKit.listChannelDestinationsDescription",
    },
    send_channel_message: {
        name: "entityUi.buildKit.sendChannelMessageName",
        description: "entityUi.buildKit.sendChannelMessageDescription",
    },
    read_channel_messages: {
        name: "entityUi.buildKit.readChannelMessagesName",
        description: "entityUi.buildKit.readChannelMessagesDescription",
    },
    search_channel_messages: {
        name: "entityUi.buildKit.searchChannelMessagesName",
        description: "entityUi.buildKit.searchChannelMessagesDescription",
    },
    discover_tools: {
        name: "entityUi.buildKit.discoverToolsName",
        description: "entityUi.buildKit.discoverToolsDescription",
    },
    read_config: {
        name: "entityUi.buildKit.readConfigName",
        description: "entityUi.buildKit.readConfigDescription",
    },
    commit_revision: {
        name: "entityUi.buildKit.commitRevisionName",
        description: "entityUi.buildKit.commitRevisionDescription",
    },
    annotate_trace: {
        name: "entityUi.buildKit.annotateTraceName",
        description: "entityUi.buildKit.annotateTraceDescription",
    },
    query_spans: {
        name: "entityUi.buildKit.querySpansName",
        description: "entityUi.buildKit.querySpansDescription",
    },
    test_run: {
        name: "entityUi.buildKit.testRunName",
        description: "entityUi.buildKit.testRunDescription",
    },
    rename_session: {
        name: "entityUi.buildKit.renameSessionName",
        description: "entityUi.buildKit.renameSessionDescription",
    },
    suggest_replies: {
        name: "entityUi.buildKit.suggestRepliesName",
        description: "entityUi.buildKit.suggestRepliesDescription",
    },
    rename_agent: {
        name: "entityUi.buildKit.renameAgentName",
        description: "entityUi.buildKit.renameAgentDescription",
    },
    discover_triggers: {
        name: "entityUi.buildKit.discoverTriggersName",
        description: "entityUi.buildKit.discoverTriggersDescription",
    },
    create_schedule: {
        name: "entityUi.buildKit.createScheduleName",
        description: "entityUi.buildKit.createScheduleDescription",
    },
    create_subscription: {
        name: "entityUi.buildKit.createSubscriptionName",
        description: "entityUi.buildKit.createSubscriptionDescription",
    },
    list_schedules: {
        name: "entityUi.buildKit.listSchedulesName",
        description: "entityUi.buildKit.listSchedulesDescription",
    },
    list_deliveries: {
        name: "entityUi.buildKit.listDeliveriesName",
        description: "entityUi.buildKit.listDeliveriesDescription",
    },
    test_subscription: {
        name: "entityUi.buildKit.testSubscriptionName",
        description: "entityUi.buildKit.testSubscriptionDescription",
    },
    remove_schedule: {
        name: "entityUi.buildKit.removeScheduleName",
        description: "entityUi.buildKit.removeScheduleDescription",
    },
    remove_subscription: {
        name: "entityUi.buildKit.removeSubscriptionName",
        description: "entityUi.buildKit.removeSubscriptionDescription",
    },
    // The Agenta tools too, so both lists name a tool the same way (CONS-02).
    get_current_session: {
        name: "entityUi.buildKit.getCurrentSessionName",
        description: "entityUi.buildKit.getCurrentSessionDescription",
    },
    list_subscriptions: {
        name: "entityUi.buildKit.listSubscriptionsName",
        description: "entityUi.buildKit.listSubscriptionsDescription",
    },
    check_skill_updates: {
        name: "entityUi.buildKit.checkSkillUpdatesName",
        description: "entityUi.buildKit.checkSkillUpdatesDescription",
    },
    apply_skill_update: {
        name: "entityUi.buildKit.applySkillUpdateName",
        description: "entityUi.buildKit.applySkillUpdateDescription",
    },
    start_session: {
        name: "entityUi.buildKit.startSessionName",
        description: "entityUi.buildKit.startSessionDescription",
    },
    send_session_message: {
        name: "entityUi.buildKit.sendSessionMessageName",
        description: "entityUi.buildKit.sendSessionMessageDescription",
    },
    set_wakeup: {
        name: "entityUi.buildKit.setWakeupName",
        description: "entityUi.buildKit.setWakeupDescription",
    },
    wait_for_sessions: {
        name: "entityUi.buildKit.waitForSessionsName",
        description: "entityUi.buildKit.waitForSessionsDescription",
    },
    cancel_session: {
        name: "entityUi.buildKit.cancelSessionName",
        description: "entityUi.buildKit.cancelSessionDescription",
    },
    list_sessions: {
        name: "entityUi.buildKit.listSessionsName",
        description: "entityUi.buildKit.listSessionsDescription",
    },
    read_session: {
        name: "entityUi.buildKit.readSessionName",
        description: "entityUi.buildKit.readSessionDescription",
    },
    read_session_spans: {
        name: "entityUi.buildKit.readSessionSpansName",
        description: "entityUi.buildKit.readSessionSpansDescription",
    },
    // Drives were renamed volumes. The ops keep their wire names; only the copy says "volume".
    create_drive: {
        name: "entityUi.buildKit.createDriveName",
        description: "entityUi.buildKit.createDriveDescription",
    },
    list_drives: {
        name: "entityUi.buildKit.listDrivesName",
        description: "entityUi.buildKit.listDrivesDescription",
    },
    list_agent_drives: {
        name: "entityUi.buildKit.listAgentDrivesName",
        description: "entityUi.buildKit.listAgentDrivesDescription",
    },
    read_drive: {
        name: "entityUi.buildKit.readDriveName",
        description: "entityUi.buildKit.readDriveDescription",
    },
    write_drive: {
        name: "entityUi.buildKit.writeDriveName",
        description: "entityUi.buildKit.writeDriveDescription",
    },
}

/** Copy for the Agenta-owned tools and skills the kit embeds, keyed by the referenced slug. */
const BUILD_KIT_EMBED_COPY: Record<string, BuildKitCopyKeys> = {
    __ag__request_connection: {
        name: "entityUi.buildKit.requestConnectionName",
        description: "entityUi.buildKit.requestConnectionDescription",
    },
    __ag__request_input: {
        name: "entityUi.buildKit.requestInputName",
        description: "entityUi.buildKit.requestInputDescription",
    },
    __ag__request_secret: {
        name: "entityUi.buildKit.requestSecretName",
        description: "entityUi.buildKit.requestSecretDescription",
    },
    __ag__build_an_agent: {
        name: "entityUi.buildKit.buildAnAgentName",
        description: "entityUi.buildKit.buildAnAgentDescription",
    },
}

/** Every build-kit row wears the same chrome: one list, one kind of thing. */
const buildKitDescriptor = ({name, description}: BuildKitCopy): ItemDescriptor => ({
    name,
    // Prose, never monospace: these are sentences about what a tool does, not identifiers.
    monoName: false,
    description,
    mono: "",
    icon: <Wrench />,
    // No type tag: "platform" and "@ag.embed" are internal vocabulary (#6025).
    tags: [],
    typeLabel: t("entityUi.buildKit.playgroundToolType"),
    subtitle: t("entityUi.buildKit.playgroundOnlyTool"),
})

/** Reads a copy entry in the active language. */
const copyText = ({name, description}: BuildKitCopyKeys): BuildKitCopy => ({
    name: t(name),
    description: t(description),
})

/** Row for a `{type:"platform", op}` overlay tool. */
export function describeBuildKitPlatformTool(op: string): ItemDescriptor {
    const copy = BUILD_KIT_TOOL_COPY[op]
    return buildKitDescriptor(
        copy
            ? copyText(copy)
            : {
                  name: humanizeKey(op),
                  description: t("entityUi.buildKit.playgroundOnlyToolByAgenta"),
              },
    )
}

/** Row for an `@ag.embed` overlay tool or skill. `slug` and `name` come off the wire; the copy
 * table wins so every row is worded the same way. */
export function describeBuildKitEmbed(
    slug: string | undefined,
    name: string | undefined,
): ItemDescriptor {
    const copy = slug ? BUILD_KIT_EMBED_COPY[slug] : undefined
    // A skill's name is a key too ("create-template").
    const readable = name && WIRE_KEY.test(name) ? humanizeKey(name) : name
    return buildKitDescriptor(
        copy
            ? copyText(copy)
            : {
                  // A bare slug would put `__ag__future` on screen, which is the wire name again.
                  name:
                      readable ??
                      (slug ? humanizeKey(slug) : t("entityUi.buildKit.playgroundTool")),
                  description: t("entityUi.buildKit.playgroundOnlyToolByAgenta"),
              },
    )
}
