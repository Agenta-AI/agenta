import {useCallback, useMemo, useState} from "react"

import type {SlashCommandSection} from "@agenta/editor/rich-chat-input"
import {agentModelCandidatesAtomFamily, workflowMolecule} from "@agenta/entities/workflow"
import {
    buildConnectionPickerRows,
    listPickerGroups,
    pickerSelectionFrom,
    selectedModelRowKey,
    describeMcp,
    describeSkill,
    describeTool,
    harnessMetaFor,
    modelDisplayName,
    permissionPolicyLabel,
    permissionPolicyOptionsForSchema,
    permissionPolicySchema,
    DEFAULT_PERMISSION_POLICY,
    providerForModel,
    vaultPickedProviderFamily,
    readAgentItems,
    readHarnessKind,
    readModelId,
    readModelConnection,
    readModelConnectionSlug,
    readRunnerPermission,
    skillCommandName,
    toolName,
    withHarnessKind,
    withModel,
    withRunnerPermission,
    type ItemDescriptor,
    type PermissionPolicy,
} from "@agenta/entity-ui/drill-in"
import {parseGatewayTool} from "@agenta/entity-ui/tool-utils"
import {createT, useT} from "@agenta/i18n"
import chatSlashCommandsCatalog from "@agenta/i18n/catalogs/chat.slashCommands"
import providerListCatalog from "@agenta/i18n/catalogs/entityUi.providerList"
import {CLIENT_TOOL_NAMES} from "@agenta/shared/clientTools"
import {draftConfigChangeSignalAtom} from "@agenta/shared/state"
import {skillDisplayName} from "@agenta/shared/utils"
// Same icons the config panel gives these sections (AgentTemplateControl / itemKinds).
import {Compass, Cpu, HardDrives, Plus, ShieldCheck, Wrench} from "@phosphor-icons/react"
import {useAtomValue, useSetAtom} from "jotai"

/**
 * Platform ops the agent drives itself (`commit_revision`, `list_connections`, schedules,
 * channels). A person never names one in a `/` hint, so the palette leaves them out of its tool
 * list. This set decides nothing else: whether a tool asks first is the agent configuration's
 * call.
 */
const SLASH_HIDDEN_PLATFORM_OPS: ReadonlySet<string> = new Set([
    "discover_tools",
    "query_workflows",
    "query_spans",
    "test_run",
    "commit_revision",
    "annotate_trace",
    "discover_triggers",
    "create_schedule",
    "create_subscription",
    "list_schedules",
    "list_subscriptions",
    "list_deliveries",
    "list_connections",
    "test_subscription",
    "remove_schedule",
    "remove_subscription",
    "pause_schedule",
    "resume_schedule",
    "pause_subscription",
    "resume_subscription",
    "list_channel_destinations",
    "send_channel_message",
    "read_channel_messages",
    "search_channel_messages",
])

/** Which picker the palette drilled into, or null when the palette is just a list. */
export type SlashPicker = "model" | "permissions" | null

/** What opened the picker: its `/` command, or a control outside the palette (the model button). */
export type SlashPickerOrigin = "command" | "direct"

/**
 * The `/` palette for the agent chat composer.
 *
 * `/model` (and the composer's model button) drills into a picker whose apply writes the agent
 * config through `updateConfiguration`, the draft write the Configuration Model section makes too.
 * Auto-save (`agentAutoCommit`) commits that write as a new version. Tools and skills insert
 * their name as plain text: the request carries text and file parts only, so an inserted name is
 * a hint the agent usually follows, never a dispatch. Nothing in the UI may claim otherwise.
 */
const tNow = createT(chatSlashCommandsCatalog)

export function useChatSlashCommands({
    entityId,
    /** Onboarding runs on an uncommitted agent with a different Enter — no palette there. */
    suspended,
    /** Fires as a picker opens, so the host can hand it the keyboard. */
    onPickerOpen,
    /** Host gate for `/new` — onboarding holds you in the founding conversation. */
    newSessionLocked,
    /** Starts a fresh session; omit it and the palette offers no `/new` at all. */
    onNewSession,
}: {
    entityId: string
    suspended?: boolean
    onPickerOpen?: () => void
    newSessionLocked?: boolean
    onNewSession?: () => void
}) {
    const t = useT(chatSlashCommandsCatalog)
    const tProviders = useT(providerListCatalog)
    // Strings, not `t`: a language change makes new ones, and the groups follow.
    const builtinLabel = tProviders("entityUi.providerList.agenta")
    const builtinTag = tProviders("entityUi.providerList.builtIn")
    const config = useAtomValue(
        useMemo(() => workflowMolecule.selectors.configuration(entityId), [entityId]),
    )
    const parametersSchema = useAtomValue(
        useMemo(() => workflowMolecule.selectors.parametersSchema(entityId), [entityId]),
    )
    const candidateState = useAtomValue(agentModelCandidatesAtomFamily(true))
    const capabilities = candidateState.capabilities
    const setConfiguration = useSetAtom(workflowMolecule.actions.updateConfiguration)
    const raiseDraftSignal = useSetAtom(draftConfigChangeSignalAtom)

    const [picker, setPicker] = useState<SlashPicker>(null)
    const [pickerOrigin, setPickerOrigin] = useState<SlashPickerOrigin>("command")

    /**
     * Clear the command, then open the picker a frame later. Clearing schedules a Lexical
     * reconcile that re-asserts the editor's selection; if the picker is already up it has just
     * autofocused itself, reads that as focus leaving, and dismisses immediately.
     */
    const openPicker = useCallback(
        (which: Exclude<SlashPicker, null>, origin: SlashPickerOrigin = "command") => {
            onPickerOpen?.()
            requestAnimationFrame(() => {
                setPickerOrigin(origin)
                setPicker(which)
            })
        },
        [onPickerOpen],
    )

    const currentModel = readModelId(config)
    // A vault-hosted model is only reachable THROUGH its named connection, so every
    // availability check needs the slug and the secrets, exactly as the drawer passes them.
    const currentConnectionSlug = readModelConnectionSlug(config)
    const currentHarness = readHarnessKind(config)
    const currentPermission = readRunnerPermission(config)
    const currentPermissionLabel =
        permissionPolicyLabel(currentPermission ?? DEFAULT_PERMISSION_POLICY) ??
        t("chat.slashCommands.allowReads")
    const currentModelLabel = modelDisplayName(capabilities, currentHarness, currentModel)

    /**
     * Policies this agent's schema permits, and whether it declares the field at all — the drawer
     * hides its control when it does not, so the palette must not offer a shortcut to it. A schema
     * that has not loaded yet is unknown, not absent: keep the command rather than flicker it away.
     */
    const permissionOptions = useMemo(
        () => permissionPolicyOptionsForSchema(parametersSchema),
        [parametersSchema],
    )
    const permissionsAvailable =
        (!parametersSchema || permissionPolicySchema(parametersSchema) !== null) &&
        permissionOptions.length > 0

    /**
     * The same model source the config drawer uses: one group per stored connection (and per
     * subscription), each listing its models crossed with the harnesses that may drive them.
     * Built from one recipe with `useModelHarness` so the two pickers cannot list different models
     * for the same agent.
     */
    const currentConnection = readModelConnection(config)
    const currentConnectionMode = currentConnection?.mode ?? "agenta"
    const currentConnectionNamespace = currentConnection?.namespace ?? null
    const {modelGroups, currentModelKey} = useMemo(() => {
        const rows =
            candidateState.status === "ready"
                ? buildConnectionPickerRows({
                      candidates: candidateState.candidates,
                      connections: candidateState.connections,
                      capabilities,
                  })
                : []
        // The exact row the config points at: the same model can sit on a built-in and a
        // customer-funded connection, and only one of them is what this agent pays with.
        const currentModelKey = selectedModelRowKey(rows, {
            modelId: currentModel,
            slug: currentConnectionSlug,
            namespace: currentConnectionNamespace,
            mode: currentConnectionMode,
            harness: currentHarness,
        })
        // The same grouped list as the Model view: built-in models first, named "Agenta".
        const modelGroups = listPickerGroups(rows, {label: builtinLabel, tag: builtinTag})
        return {modelGroups, currentModelKey}
    }, [
        candidateState,
        capabilities,
        currentModel,
        currentHarness,
        currentConnectionSlug,
        currentConnectionNamespace,
        currentConnectionMode,
        builtinLabel,
        builtinTag,
    ])
    // With neither source the drawer falls back to a schema-driven picker, which this palette does
    // not host — so offer no `/model` at all rather than a command that opens an empty panel.
    const modelAvailable = modelGroups.length > 0

    const write = useCallback(
        (
            next: Record<string, unknown> | null,
            summary: string,
            // The config accordion's own keys, so the section the write landed in pulses for
            // attention while the user's eyes are still on the chat.
            sectionKeys: string[] = ["model-harness"],
        ) => {
            if (!next) return
            setConfiguration(entityId, next)
            raiseDraftSignal({
                revisionId: entityId,
                sectionKeys,
                origin: "slash-command",
                summary,
                at: Date.now(),
            })
        },
        [entityId, raiseDraftSignal, setConfiguration],
    )

    /**
     * Apply a picked model. A connection row's option carries its connection slug, mode, provider
     * family and harness in `metadata`. Read them off the PICKED option rather than re-deriving
     * from the model id — duplicate ids exist across providers/connections — and mirror the drawer's
     * provider rule: a vault pick resolves to the model FAMILY, since a connection's own kind
     * (bedrock/…) would fail the harness check.
     *
     * A row names a model AND the harness that runs it, so both are written in one patch chain.
     */
    const applyModel = useCallback(
        (modelId: string, option?: {metadata?: Record<string, unknown>}) => {
            const selection = pickerSelectionFrom(modelId, option?.metadata)
            const harness = selection.harness ?? currentHarness
            // A row naming a connection carries what to persist in its own metadata, but the two
            // sources spell it differently: a connection row the already-resolved family, the
            // fallback catalog menu the connection's raw KIND. Run a non-empty one through the
            // drawer's resolver (a deployment kind is never a valid provider); an EMPTY one is the
            // row saying the slug is the whole route (a custom OpenAI-compatible connection), so
            // never re-derive a family behind its back.
            const provider = selection.slug
                ? selection.provider
                    ? vaultPickedProviderFamily(modelId, selection.provider, capabilities, harness)
                    : null
                : (selection.provider ?? providerForModel(capabilities, harness, modelId))
            const label = modelDisplayName(capabilities, harness, modelId)
            const base =
                selection.harness && selection.harness !== currentHarness
                    ? (withHarnessKind(config, selection.harness) ?? config)
                    : config
            write(
                withModel(base, {
                    modelId,
                    provider,
                    mode: selection.mode,
                    slug: selection.slug,
                    namespace: selection.namespace,
                }),
                selection.harness && selection.harness !== currentHarness
                    ? tNow("chat.slashCommands.modelSetToHarness", {
                          label,
                          harness: harnessMetaFor(selection.harness).label,
                      })
                    : tNow("chat.slashCommands.modelSetTo", {label}),
            )
            setPicker(null)
        },
        [capabilities, config, currentHarness, write],
    )

    const applyPermission = useCallback(
        (policy: PermissionPolicy) => {
            const label = permissionPolicyLabel(policy) ?? policy
            write(
                withRunnerPermission(config, policy),
                tNow("chat.slashCommands.permissionsSetTo", {label}),
                ["permissions"],
            )
            setPicker(null)
        },
        [config, write],
    )

    const sections = useMemo<SlashCommandSection[]>(() => {
        if (suspended) return []
        const {tools, mcps, skills} = readAgentItems(config)

        /**
         * A palette row from a config item. The row is keyed on a TYPEABLE token, not the
         * descriptor's display name — a descriptor reads as prose ("Static skill"), and inserting
         * that would put text into the message that the palette could never match again. An item
         * with no token is dropped rather than shown as something you cannot type.
         */
        const row = (
            descriptor: ItemDescriptor,
            token: string | undefined,
            index: number,
            prefix: string,
        ) => {
            if (!token || /\s/.test(token)) return null
            return {
                key: `${prefix}-${token}-${index}`,
                label: `/${token}`,
                // The descriptor's prose name is worth showing when it says more than the token.
                description:
                    descriptor.description ??
                    (descriptor.name === token || descriptor.name === skillDisplayName(token)
                        ? undefined
                        : descriptor.name),
                tail:
                    typeof descriptor.tags[0] === "string"
                        ? descriptor.tags[0]
                        : descriptor.tags[0]?.label,
                icon:
                    prefix === "skill" ? (
                        <Compass size={14} />
                    ) : prefix === "mcp" ? (
                        <HardDrives size={14} />
                    ) : (
                        <Wrench size={14} />
                    ),
                kind: "insert" as const,
            }
        }

        /**
         * A connected-app tool as `integration.action`. Its wire name is a long slug
         * (`tools__composio__gmail__GMAIL_SEND_EMAIL__conn1`) — unreadable in a message and painful
         * to type, and the inserted text is a hint for the model rather than a wire identifier.
         */
        const gatewayToken = (tool: unknown): string | undefined => {
            const parsed = parseGatewayTool(tool)
            if (!parsed) return undefined
            return `${parsed.integration}.${parsed.action.toLowerCase()}`
        }

        /** A config entry's own slug/name — what the backend matches, so what we insert. */
        const entryToken = (entry: unknown): string | undefined => {
            if (!entry || typeof entry !== "object") return undefined
            const record = entry as Record<string, unknown>
            for (const key of ["slug", "name"]) {
                const value = record[key]
                if (typeof value === "string" && value) return value
            }
            return undefined
        }

        const compact = <T,>(rows: (T | null)[]) =>
            rows.filter((entry): entry is T => entry !== null)

        /**
         * Tools and MCP servers are withheld from the palette for now. The rows are still built
         * below — hiding them is a display decision, not a retraction of the feature, so bringing
         * them back is flipping this one flag rather than rewriting the mapping.
         */
        const SHOW_TOOLS = false

        const commandItems = compact([
            modelAvailable
                ? {
                      key: "model",
                      label: "/model",
                      description: t("chat.slashCommands.modelDescription"),
                      tail: currentModelLabel ? `${currentModelLabel} ›` : "›",
                      icon: <Cpu size={14} />,
                      kind: "open" as const,
                      onSelect: () => openPicker("model"),
                  }
                : null,
            permissionsAvailable
                ? {
                      key: "permissions",
                      label: "/permissions",
                      description: t("chat.slashCommands.permissionsDescription"),
                      tail: `${currentPermissionLabel} ›`,
                      icon: <ShieldCheck size={14} />,
                      kind: "open" as const,
                      onSelect: () => openPicker("permissions"),
                  }
                : null,
            // The palette's shortcut for the session rail's `+`: it mirrors that button, gate
            // included, and a host that has no such button offers no row.
            onNewSession && !newSessionLocked
                ? {
                      key: "new",
                      label: "/new",
                      description: t("chat.slashCommands.newDescription"),
                      icon: <Plus size={14} />,
                      kind: "action" as const,
                      onSelect: () => onNewSession(),
                  }
                : null,
        ])

        const skillItems = compact(
            skills.map((skill, i) =>
                row(describeSkill(skill), skillCommandName(skill), i, "skill"),
            ),
        )
        /**
         * Platform ops (`commit_revision`, `list_connections`, schedules) and browser-fulfilled
         * client tools are runtime plumbing the agent drives itself — never something a user hints
         * at.
         */
        const isPlumbing = (tool: unknown, token: string | undefined) => {
            const type = (tool as Record<string, unknown> | null)?.type
            if (type === "platform") return true
            return !!token && (SLASH_HIDDEN_PLATFORM_OPS.has(token) || CLIENT_TOOL_NAMES.has(token))
        }

        const toolItems = compact([
            ...tools.map((tool, i) => {
                const token = gatewayToken(tool) ?? toolName(tool) ?? entryToken(tool)
                if (isPlumbing(tool, token)) return null
                return row(describeTool(tool), token, i, "tool")
            }),
            ...mcps.map((mcp, i) => row(describeMcp(mcp), entryToken(mcp), i, "mcp")),
        ])

        return [
            {key: "commands", title: t("chat.slashCommands.commands"), items: commandItems},
            {key: "skills", title: t("chat.slashCommands.skills"), items: skillItems},
            ...(SHOW_TOOLS
                ? [{key: "tools", title: t("chat.slashCommands.tools"), items: toolItems}]
                : []),
        ].filter((section) => section.items.length > 0)
    }, [
        config,
        currentHarness,
        currentModelLabel,
        currentPermissionLabel,
        modelAvailable,
        newSessionLocked,
        onNewSession,
        openPicker,
        permissionsAvailable,
        suspended,
        t,
    ])

    return {
        sections,
        picker,
        pickerOrigin,
        closePicker: useCallback(() => setPicker(null), []),
        openModelPicker: useCallback(() => openPicker("model", "direct"), [openPicker]),
        modelGroups,
        currentModel,
        currentModelKey,
        currentConnectionSlug,
        currentHarness,
        currentPermission,
        permissionOptions,
        capabilities,
        applyModel,
        applyPermission,
    }
}
