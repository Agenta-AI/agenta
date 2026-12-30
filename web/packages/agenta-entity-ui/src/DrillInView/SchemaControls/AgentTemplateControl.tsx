/**
 * The Agent tab: every section of an agent's configuration, in one order. Its `value` is the
 * agent template (`parameters.agent`), and the schema decides which sections exist. This file
 * holds the state the sections share and what a row opens; each section draws its own rows, in
 * `agentTemplate/sections/`.
 */
import {memo, useCallback, useContext, useEffect, useMemo, useRef, useState} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {removeAgentDrive} from "@agenta/entities/drive"
import {
    toolActionAvailabilityKey,
    useToolActionAvailability,
    useToolIntegrationDetail,
} from "@agenta/entities/gatewayTool"
import {readMcpConnectionSlug} from "@agenta/entities/mcpEndpoint"
import type {SchemaProperty} from "@agenta/entities/shared"
import {
    agentRequirementsAtomFamily,
    isPersonalRequirement,
    modelRequirement,
    requirementForItem,
} from "@agenta/entities/workflow"
import {
    agentItemIdentity,
    stableStringify,
    unnamedGatewayAccounts,
} from "@agenta/entities/workflow/commitDiff"
import {getActiveLanguage, useT, type CatalogKey} from "@agenta/i18n"
import agentDrivesCatalog from "@agenta/i18n/catalogs/entityUi.agentDrives"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {draftConfigChangeSignalAtom, openAgentConfigSectionAtom} from "@agenta/shared/state"
import {stripAgentaMetadataDeep} from "@agenta/shared/utils"
import type {RowBadge} from "@agenta/ui/composed"
import {cn} from "@agenta/ui/styles"
import {
    useViewOpener,
    type ConfigItemRef,
    type ViewDef,
    type ViewTarget,
} from "@agenta/ui/view-stack"
import {useAtom, useAtomValue} from "jotai"

import {readSecretBindings} from "../../secret/secretBindings"
import {secretAttachView} from "../../secret/views/secretAttachView"
import {providerConnectionView} from "../../secretProvider/views/providerViews"
import {useOptionalDrillIn} from "../components/MoleculeDrillInContext"

import {isReadOnlySkill} from "./agentTemplate/agentConfigScope"
import {AgentTemplateSectionList} from "./agentTemplate/AgentTemplateSectionList"
import {
    integrationItemRef,
    removeIntegrationByRef,
    toolItemRef,
} from "./agentTemplate/configItemRef"
import {
    asObj,
    embedRevisionVersion,
    isEmbedRefSkill,
    isStaticSkill,
    staticEmbedSlug,
} from "./agentTemplate/itemDescriptors"
import {isIncomplete, type ListItemKind} from "./agentTemplate/itemIssues"
import {removeMcpByRef} from "./agentTemplate/mcpRail"
import {withRequirement} from "./agentTemplate/needsSetup"
import {modelNeedsSetupMessage, needsSetupLabel} from "./agentTemplate/needsSetupText"
import {usePhoneSections} from "./agentTemplate/phoneSections"
import {useAgentSectionChanges} from "./agentTemplate/sectionChanges"
import {advancedSection} from "./agentTemplate/sections/AdvancedSection"
import {agentMcpSection} from "./agentTemplate/sections/AgentMcpSection"
import {drivesSection, useAgentDriveRows} from "./agentTemplate/sections/DrivesSection"
import {instructionsSection} from "./agentTemplate/sections/InstructionsSection"
import {integrationsSection} from "./agentTemplate/sections/IntegrationsSection"
import {modelSection} from "./agentTemplate/sections/ModelSection"
import {permissionsSection} from "./agentTemplate/sections/PermissionsSection"
import {useSecretsSection} from "./agentTemplate/sections/SecretsSection"
import {skillsSection} from "./agentTemplate/sections/SkillsSection"
import {subagentsSection} from "./agentTemplate/sections/SubagentsSection"
import {
    CONFIG_SECTION_KEYS,
    type AgentTemplateSectionDescriptor,
    type ConfigSectionKey,
    type SectionResult,
} from "./agentTemplate/sections/types"
import {statusBadge, worstStatus, type ItemRowStatus} from "./agentTemplate/statusBadge"
import {selectPlainTools, selectSubagentTools} from "./agentTemplate/toolSelection"
import {AgentEditorContext, type AgentEditor} from "./agentTemplate/useAgentConfigWriter"
import {useAgentTools} from "./agentTemplate/useAgentTools"
import {useModelHarness} from "./agentTemplate/useModelHarness"
import {useSkillRemoval} from "./agentTemplate/useSkillRemoval"
import {advancedView} from "./agentTemplate/views/advancedViews"
import {configItemView} from "./agentTemplate/views/configItemView"
import {driveAttachView} from "./agentTemplate/views/driveAttachView"
import {instructionsView} from "./agentTemplate/views/instructionsView"
import {integrationAddView} from "./agentTemplate/views/integrationAddView"
import {integrationView} from "./agentTemplate/views/integrationView"
import {mcpAddView} from "./agentTemplate/views/mcpAddView"
import {mcpRepairView, type McpRepairViewParams} from "./agentTemplate/views/mcpRepairView"
import {mcpServerView} from "./agentTemplate/views/mcpServerView"
import {modelView} from "./agentTemplate/views/modelView"
import {RemoveFromAgentDialog} from "./agentTemplate/views/RemoveFromAgentDialog"
import {skillAddView} from "./agentTemplate/views/skillAddView"
import {skillItemRef, skillView} from "./agentTemplate/views/skillView"
import {subagentAddView} from "./agentTemplate/views/subagentAddView"
import {subagentView} from "./agentTemplate/views/subagentView"
import {modelIdFromConfig} from "./connectionUtils"
import {useSectionMarks} from "./sectionMarks"
import {
    integrationRowIndices,
    integrationRowLabel,
    parseGatewayEntry,
    type GatewayEntry,
    type IntegrationRow,
} from "./toolUtils"

type AgentTemplateKey = CatalogKey<typeof agentTemplateCatalog>

const INCOMPLETE_TIP: Record<ListItemKind, AgentTemplateKey> = {
    tool: "entityUi.agentTemplate.toolMissingName",
    mcp: "entityUi.agentTemplate.serverMissingName",
    skill: "entityUi.agentTemplate.skillMissingName",
}

/** The sections with one value: a change there has no row of its own to mark. */
const EDITED_TIP: Partial<Record<ConfigSectionKey, AgentTemplateKey>> = {
    "model-harness": "entityUi.agentTemplate.draftModelHarness",
    instructions: "entityUi.agentTemplate.draftInstructions",
    permissions: "entityUi.agentTemplate.draftPermissions",
    advanced: "entityUi.agentTemplate.draftAdvanced",
}

// Stand-ins for a host with no skill registry: the hooks must not depend on data.
const NO_HEAD_VERSIONS: Record<string, string> = {}
const useNoHeadVersions = () => NO_HEAD_VERSIONS
const NO_ARCHIVED_SLUGS: ReadonlySet<string> = new Set()
const useNoArchivedSlugs = () => NO_ARCHIVED_SLUGS

const NO_CONFIG: Record<string, unknown> = {}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

export interface AgentTemplateControlProps {
    schema?: SchemaProperty | null
    value?: Record<string, unknown> | null
    onChange: (value: Record<string, unknown>) => void
    disabled?: boolean
    className?: string
}

export const AgentTemplateControl = memo(function AgentTemplateControl({
    schema,
    value,
    onChange,
    disabled,
    className,
}: AgentTemplateControlProps) {
    const t = useT(agentTemplateCatalog)
    const {
        gatewayTools,
        workflowReference,
        skills: skillsBridge,
        permissions,
        onWorkflowRevisionCommitted,
    } = useDrillInUI()
    const config = value ?? NO_CONFIG

    // A write that ends later (a schema lookup, a dialog) builds on the configuration of then.
    const configRef = useRef(config)
    useEffect(() => {
        configRef.current = config
    }, [config])

    const revisionId = useOptionalDrillIn<unknown>()?.entityId ?? null
    // A row opens a view in the host's stack, or in a dialog where the host has none.
    const views = useViewOpener()
    const openView = views.open
    const hostEditor = useContext(AgentEditorContext)
    const scope = hostEditor?.scope
    // The views of the dialog follow this revision and this edit right.
    const editor = useMemo<AgentEditor | null>(
        () => (revisionId ? {...hostEditor, revisionId, readOnly: Boolean(disabled)} : null),
        [hostEditor, revisionId, disabled],
    )
    const open = useCallback(
        <P, R>(view: ViewDef<P, R>, params: P) => {
            const target: ViewTarget | null = revisionId ? {kind: "agent_draft", revisionId} : null
            if (target) void openView(view, params, target)
        },
        [openView, revisionId],
    )

    // Undefined for a field the schema leaves out: its section does not show.
    const fields = schema?.properties as Record<string, SchemaProperty> | undefined
    const fieldTitle = (field: string, fallback: string): string => {
        // The schema's titles are English; in another language the translated label wins.
        if (getActiveLanguage() !== "en") return fallback
        const title: unknown = fields?.[field]?.title
        // A nested model carries its class name ("_InstructionsSchema") as its title.
        return typeof title === "string" && title.trim() && !title.startsWith("_")
            ? title
            : fallback
    }

    const mh = useModelHarness({
        schema,
        config,
        onChange,
        disabled,
        revisionId,
        normalizeSandbox: true,
    })
    const {tools, integrationRows} = useAgentTools({config, onChange})
    const mcpServers = useMemo(() => listOf(config.mcps), [config.mcps])
    const skills = useMemo(() => listOf(config.skills), [config.skills])
    const subagentTools = useMemo(
        () => selectSubagentTools(tools, integrationRows),
        [tools, integrationRows],
    )
    const drives = useAgentDriveRows(config, revisionId ?? "")
    const removeSkill = useSkillRemoval(revisionId ?? "")
    const bindings = useMemo(() => readSecretBindings(config), [config])

    // What the server says is not ready. Null until it answers; a person's own sign-in is not here.
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId ?? ""))
    const modelReq = modelRequirement(requirements?.filter((r) => !isPersonalRequirement(r)) ?? [])

    // ── What a row opens ──────────────────────────────────────────────────────
    const openModel = useCallback(() => open(modelView, {}), [open])
    const {modelName, picker} = mh
    const openModelRow = () => {
        // A set model whose provider has no key: the key's form is the fix.
        if (modelReq && modelName && picker.provider && !picker.slug && picker.mode === "agenta")
            void openView(providerConnectionView, {kind: picker.provider}, {kind: "project"})
        else openModel()
    }
    // A request from elsewhere (the chat's "Connect a model") opens the view once; never queued.
    const [requested, setRequested] = useAtom(openAgentConfigSectionAtom)
    useEffect(() => {
        if (!requested) return
        if (requested === "model-harness") openModel()
        else open(advancedView, {})
        setRequested(null)
    }, [requested, open, openModel, setRequested])

    const openIntegrationRow = (row: IntegrationRow) =>
        open(integrationView, {item: integrationItemRef(row)})

    // ── Row badges ────────────────────────────────────────────────────────────
    const changes = useAgentSectionChanges(revisionId, config)
    const {committed, draft} = changes
    // Unchanged values match first, so a removed entry never marks the ones after it as edited.
    const saved = useMemo(() => {
        const index = (list: unknown, kind: ListItemKind) =>
            new Map(
                listOf(list).map((entry, i) => [
                    agentItemIdentity(kind, entry, i),
                    stableStringify(entry),
                ]),
            )
        return {
            tool: index(committed?.tools, "tool"),
            mcp: index(committed?.mcps, "mcp"),
            skill: index(committed?.skills, "skill"),
        }
    }, [committed])
    const statusOf = (
        kind: ListItemKind,
        item: unknown,
        index: number,
    ): ItemRowStatus | undefined => {
        if (isIncomplete(kind, item))
            return {
                ...(kind === "skill"
                    ? {tone: "incomplete", label: t("entityUi.agentTemplate.incomplete")}
                    : {tone: "invalid", label: t("entityUi.agentTemplate.invalid")}),
                tooltip: t(INCOMPLETE_TIP[kind]),
            }
        if (!committed) return undefined
        const current = stableStringify(stripAgentaMetadataDeep(item))
        if ([...saved[kind].values()].includes(current)) return undefined
        return saved[kind].has(agentItemIdentity(kind, item, index))
            ? {
                  tone: "edited",
                  label: t("entityUi.agentTemplate.edited"),
                  tooltip: t("entityUi.agentTemplate.editedNotSaved"),
              }
            : {
                  tone: "new",
                  label: t("entityUi.agentTemplate.new"),
                  tooltip: t("entityUi.agentTemplate.addedSinceLastVersion"),
              }
    }

    // A connected-app tool whose action the catalog no longer has, marked before it is opened.
    const gatewayEntries = useMemo(() => {
        const entries = new Map<number, GatewayEntry>()
        tools.forEach((tool, index) => {
            const entry = parseGatewayEntry(tool)
            if (entry) entries.set(index, entry)
        })
        return entries
    }, [tools])
    const actionAvailability = useToolActionAvailability(
        useMemo(
            () =>
                gatewayTools?.enabled
                    ? [...gatewayEntries.values()].flatMap((entry) =>
                          entry.kind === "action" && entry.action.encoding === "canonical"
                              ? [
                                    {
                                        integrationKey: entry.action.integration,
                                        actionKey: entry.action.action,
                                    },
                                ]
                              : [],
                      )
                    : [],
            [gatewayEntries, gatewayTools?.enabled],
        ),
    )
    const unnamedAccounts = useMemo(() => unnamedGatewayAccounts(tools), [tools])
    const toolStatusFor = (item: unknown, index: number): ItemRowStatus | undefined => {
        // Auto-save waits for the name of an account beside another one of its app.
        if (unnamedAccounts.has(index))
            return {
                tone: "invalid",
                label: t("entityUi.agentTemplate.invalid"),
                tooltip: t("entityUi.agentTemplate.integrationMissingName"),
            }
        const status = statusOf("tool", item, index)
        const entry = gatewayEntries.get(index)
        if (status?.tone === "invalid" || !entry) return status
        if (
            entry.kind === "action" &&
            entry.action.encoding === "canonical" &&
            actionAvailability[
                toolActionAvailabilityKey(entry.action.integration, entry.action.action)
            ] === "missing"
        )
            return {
                tone: "invalid",
                label: t("entityUi.agentTemplate.unresolved"),
                tooltip: t("entityUi.agentTemplate.unresolvedTip"),
            }
        const ref = entry.kind === "connection" ? entry.connection : entry.action
        const req = requirements
            ? requirementForItem(requirements, {
                  kinds: ["app_connection"],
                  slug: ref.connection,
                  integration: ref.integration,
              })
            : undefined
        return withRequirement(status, req)
    }

    const useHeadVersions = skillsBridge?.useHeadVersions ?? useNoHeadVersions
    const headVersions = useHeadVersions()
    const useArchivedSlugs = skillsBridge?.useArchivedSlugs ?? useNoArchivedSlugs
    const archivedSlugs = useArchivedSlugs()
    const skillStatusFor = (item: unknown, index: number): ItemRowStatus | undefined => {
        const status = statusOf("skill", item, index)
        if (status || !isEmbedRefSkill(item) || isStaticSkill(item)) return status
        const slug = staticEmbedSlug(asObj(item) ?? {})
        if (slug && archivedSlugs.has(slug))
            return {
                tone: "invalid",
                label: t("entityUi.agentTemplate.skillArchived"),
                tooltip: t("entityUi.agentTemplate.skillArchivedTip"),
            }
        const pinned = embedRevisionVersion(asObj(item) ?? {})
        const head = slug ? headVersions[slug] : undefined
        return pinned && head && Number(pinned) < Number(head)
            ? {
                  tone: "incomplete",
                  label: t("entityUi.agentTemplate.updateAvailable"),
                  tooltip: t("entityUi.agentTemplate.updateAvailableTip"),
              }
            : undefined
    }

    const plainTools = scope?.ownsPlainTools ? [] : selectPlainTools(tools, integrationRows)

    // ── The rows of a list section, as its one row on a phone ─────────────────
    const tDrives = useT(agentDrivesCatalog)
    const onPhone = usePhoneSections() !== null
    const rowStatusesOf = (key: ConfigSectionKey): (ItemRowStatus | undefined)[] => {
        switch (key) {
            case "tools":
                return [...integrationRows.flatMap(integrationRowIndices), ...plainTools].map(
                    (index) => toolStatusFor(tools[index], index),
                )
            case "subagents":
                return subagentTools.map(({item, index}) => toolStatusFor(item, index))
            case "mcp":
                return mcpServers.map((item, index) =>
                    withRequirement(
                        statusOf("mcp", item, index),
                        requirementForItem(requirements ?? [], {
                            kinds: ["mcp_server", "mcp_sign_in"],
                            slug: readMcpConnectionSlug(asObj(item) ?? {}),
                        }),
                    ),
                )
            case "skills":
                return skills.map((item, index) =>
                    isStaticSkill(item) ? undefined : skillStatusFor(item, index),
                )
            case "secrets":
                return bindings.map((binding) =>
                    withRequirement(
                        undefined,
                        requirementForItem(requirements ?? [], {
                            kinds: ["secret"],
                            slug: binding.secret.slug,
                        }),
                    ),
                )
            case "drives":
                return drives.rows.map((row) =>
                    row.missing
                        ? {tone: "invalid", label: tDrives("entityUi.agentDrives.notAvailable")}
                        : undefined,
                )
            case "model-harness":
            case "instructions":
            case "permissions":
            case "advanced":
                return []
        }
    }

    // ── Section badges: one each, the most urgent first ───────────────────────
    const signal = useAtomValue(draftConfigChangeSignalAtom)
    const marks = useSectionMarks()
    const badgeOf = (key: ConfigSectionKey): RowBadge | undefined => {
        if (key === "model-harness" && !modelIdFromConfig(config.llm))
            return {
                kind: "status",
                tone: "destructive",
                label: t("entityUi.agentTemplate.required"),
                tooltip: t("entityUi.agentTemplate.noModelSelected"),
            }
        if (key === "model-harness" && modelReq)
            return {
                kind: "status",
                tone: "warning",
                label: needsSetupLabel(),
                tooltip: modelNeedsSetupMessage(),
            }
        const rows = onPhone ? worstStatus(rowStatusesOf(key))?.status : undefined
        if (rows?.tone === "invalid" || rows?.tone === "incomplete") return statusBadge(rows)
        if (draft.keys.has(key)) {
            // Changed from another pane (the chat's "Always allow"), until it is saved.
            if (signal?.revisionId === revisionId && signal?.sectionKeys.includes(key))
                return {
                    kind: "status",
                    tone: "info",
                    label: t("entityUi.agentTemplate.pending"),
                    tooltip: t("entityUi.agentTemplate.changedHerePending", {
                        summary: signal.summary ?? t("entityUi.agentTemplate.changedHere"),
                    }),
                }
            const tip = EDITED_TIP[key]
            if (tip)
                return {
                    kind: "status",
                    tone: "info",
                    label: t("entityUi.agentTemplate.edited"),
                    tooltip: t(tip),
                }
        }
        if (rows) return statusBadge(rows)
        const mark = marks.badgeOf(key)
        if (mark || !changes.agent?.keys.has(key)) return mark
        const {version} = changes.agent
        return {
            kind: "status",
            tone: "info",
            label: t("entityUi.agentTemplate.updatedByAgent"),
            tooltip: version ? t("entityUi.agentTemplate.updatedByAgentIn", {version}) : undefined,
        }
    }

    const badges: Record<ConfigSectionKey, RowBadge | undefined> = {
        "model-harness": badgeOf("model-harness"),
        instructions: badgeOf("instructions"),
        tools: badgeOf("tools"),
        mcp: badgeOf("mcp"),
        skills: badgeOf("skills"),
        secrets: badgeOf("secrets"),
        subagents: badgeOf("subagents"),
        drives: badgeOf("drives"),
        permissions: badgeOf("permissions"),
        advanced: badgeOf("advanced"),
    }

    // ── Remove an integration ─────────────────────────────────────────────────
    const tViews = useT(integrationViewsCatalog)
    const [removing, setRemoving] = useState<IntegrationRow | null>(null)
    const {integration: removingDetail} = useToolIntegrationDetail(removing?.integration ?? "")
    const removeIntegration = () => {
        if (!removing) return
        const latest = configRef.current
        onChange({
            ...latest,
            tools: removeIntegrationByRef(listOf(latest.tools), integrationItemRef(removing)),
        })
        setRemoving(null)
    }

    // A hook, so it runs whether or not the section shows.
    const secrets = useSecretsSection({
        bindings,
        revisionId,
        disabled,
        canEditSecrets: permissions?.canEditSecrets ?? false,
        openAttach: (envVar?: string) => open(secretAttachView, {envVar}),
        onRevisionCommitted: onWorkflowRevisionCommitted,
        saveDraft: hostEditor?.saveDraft,
    })

    const results: Record<ConfigSectionKey, SectionResult> = {
        "model-harness": modelSection({
            t,
            mh,
            config,
            badge: badges["model-harness"],
            openModel: openModelRow,
        }),
        instructions: instructionsSection({
            hasInstructions: Boolean(fields?.instructions),
            title: fieldTitle("instructions", t("entityUi.agentTemplate.instructions")),
            agentsMd: agentsMdOf(config),
            badge: badges.instructions,
            openInstruction: () => open(instructionsView, {file: "AGENTS.md" as const}),
        }),
        tools: integrationsSection({
            t,
            hasTools: Boolean(fields?.tools),
            disabled,
            openAddIntegration: gatewayTools?.enabled
                ? () => open(integrationAddView, {})
                : undefined,
            tools,
            integrationRows,
            otherTools: plainTools,
            toolStatusFor,
            gatewayToolsEnabled: Boolean(gatewayTools?.enabled),
            openIntegrationRow,
            openToolItem: (index: number, item: unknown) =>
                open(configItemView, {item: toolItemRef(item, index)}),
            askRemoveIntegration: setRemoving,
        }),
        mcp: agentMcpSection({
            t,
            hasMcp: Boolean(fields?.mcps) && (mh.mcpSupported || mh.catalogFailure !== null),
            catalogFailure: mh.catalogFailure,
            fieldTitle,
            disabled,
            mcpServers,
            openAddMcpServer: revisionId ? () => open(mcpAddView, {}) : undefined,
            openMcpServer: (item: ConfigItemRef) => open(mcpServerView, {item}),
            openRepair: (params: McpRepairViewParams) => open(mcpRepairView, params),
            removeMcpServer: (item: ConfigItemRef) => {
                const latest = configRef.current
                onChange({...latest, mcps: removeMcpByRef(listOf(latest.mcps), item)})
            },
            removeMcpServerAt: (index: number) => {
                const latest = configRef.current
                onChange({...latest, mcps: listOf(latest.mcps).filter((_, i) => i !== index)})
            },
            mcpStatusFor: (item: unknown, index: number) => statusOf("mcp", item, index),
        }),
        skills: skillsSection({
            t,
            hasSkills: Boolean(fields?.skills),
            fieldTitle,
            disabled,
            readOnlySkill: (skill: unknown) => isReadOnlySkill(skill, scope),
            ownedSkill: (skill: unknown) => Boolean(scope?.isOwnedSkill(skill)),
            skills,
            removeSkill,
            handleAddSkill: () => open(skillAddView, {}),
            openSkillItem: (index: number) => open(skillView, {item: skillItemRef(skills, index)}),
            skillStatusFor,
        }),
        secrets,
        subagents: subagentsSection({
            hasTools: Boolean(fields?.tools),
            disabled,
            openAddSubagents:
                workflowReference?.enabled && revisionId
                    ? () => open(subagentAddView, {})
                    : undefined,
            workflowReference,
            subagentTools,
            openSubagent: (item: ConfigItemRef) => open(subagentView, {item}),
            toolStatusFor,
        }),
        drives:
            Boolean(fields?.drives) &&
            drivesSection({
                revisionId,
                drives,
                disabled,
                onPhone,
                openAttach: (slug?: string) => open(driveAttachView, {slug}),
                removeDrive: (slug: string) => onChange(removeAgentDrive(configRef.current, slug)),
            }),
        permissions: permissionsSection({t, mh, disabled}),
        advanced: advancedSection({
            t,
            mh,
            badge: badges.advanced,
            sandboxChanged: draft.sandboxChanged,
            openAdvanced: () => open(advancedView, {}),
        }),
    }
    const sections = CONFIG_SECTION_KEYS.flatMap((key): AgentTemplateSectionDescriptor[] => {
        const section = results[key]
        // A container with a scope (the builder) shows only the sections it lists.
        if (!section || (scope && !scope.sections.has(key))) return []
        return [{...section, badge: badges[key]}]
    })

    return (
        <div className={cn("flex flex-col", className)} {...marks.handlers}>
            <AgentTemplateSectionList sections={sections} />
            <AgentEditorContext.Provider value={editor}>{views.dialog}</AgentEditorContext.Provider>
            <RemoveFromAgentDialog
                open={removing !== null}
                name={integrationRowLabel(
                    removingDetail?.name || removing?.integration || "",
                    removing?.account,
                )}
                // A person's own account names no project connection.
                body={
                    removing?.entry?.accountSource === "user"
                        ? tViews("entityUi.integrationViews.accountsStay")
                        : tViews("entityUi.integrationViews.connectionStays")
                }
                onConfirm={removeIntegration}
                onCancel={() => setRemoving(null)}
            />
        </div>
    )
})

const agentsMdOf = (config: Record<string, unknown>): string => {
    const text = asObj(config.instructions)?.agents_md
    return typeof text === "string" ? text : ""
}
