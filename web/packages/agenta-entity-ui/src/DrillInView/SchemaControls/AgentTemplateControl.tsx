/**
 * AgentTemplateControl
 *
 * The agent playground's left config panel. It renders the whole agent config as a set
 * of collapsible accordion sections (Model, Instructions, Integrations, Subagents,
 * MCP servers, Skills, Secrets, Permissions, Advanced), built on the reusable {@link ConfigAccordionSection} primitive
 * so the same pattern can roll out to other config surfaces.
 *
 * Dispatched from `x-ag-type: "agent-template"` / `x-ag-type-ref: "agent-template"` (see
 * SchemaPropertyRenderer). Its `value` IS the agent template (the `parameters.agent` object,
 * just as the prompt control's value is the prompt template): the portable definition
 * (instructions/llm/tools/mcps/skills) is FLAT on it, and the execution parts
 * (harness/runner/sandbox) are nested sub-objects. It reuses the existing schema controls rather
 * than inventing new ones: the model selector (GroupedChoiceControl), the integration and
 * subagent lists (ToolManagementList + SubagentList), the MCP server editor (McpServerItemControl), enum
 * selects (harness, sandbox, permission policy), and a textarea (agents_md). The shape is the
 * `agent-template` catalog type generated from the SDK model (AgentTemplateSchema in
 * agenta.sdk.utils.types); the agent service ships a thin `x-ag-type-ref` the playground resolves
 * and reads back (services/oss/src/agent).
 *
 * Sections are schema-driven: each renders only when its field exists in the resolved
 * schema, so the panel tracks the backend contract instead of hard-coding fields.
 */
import {memo, useCallback, useContext, useEffect, useMemo, useRef, useState} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {removeAgentDrive} from "@agenta/entities/drive"
import {
    toolActionAvailabilityKey,
    useToolActionAvailability,
    useToolIntegrationDetail,
} from "@agenta/entities/gatewayTool"
import type {SchemaProperty} from "@agenta/entities/shared"
import {
    agentRequirementsAtomFamily,
    isPersonalRequirement,
    modelRequirement,
    requirementAtPath,
    requirementForItem,
} from "@agenta/entities/workflow"
import {
    agentItemIdentity,
    hasUnnamedGatewayAccount,
    stableStringify,
} from "@agenta/entities/workflow/commitDiff"
import {createT, getActiveLanguage, useT, type CatalogKey} from "@agenta/i18n"
import agentTemplateCatalog from "@agenta/i18n/catalogs/entityUi.agentTemplate"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import {draftConfigChangeSignalAtom, openAgentConfigSectionAtom} from "@agenta/shared/state"
import {stripAgentaMetadataDeep} from "@agenta/shared/utils"
import {useRecentFlag, type SectionIndicatorTone} from "@agenta/ui/components/presentational"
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
import {useOptionalDrillIn} from "../components/MoleculeDrillInContext"

import {useAutoExpandOnPopulate} from "./agentSectionAutoExpand"
import {isReadOnlyOpenedSkill, isReadOnlySkill} from "./agentTemplate/agentConfigScope"
import {
    AgentTemplateSectionList,
    type AgentTemplateSectionDescriptor,
} from "./agentTemplate/AgentTemplateSectionList"
import {
    embedRevisionVersion,
    isEmbedRefSkill,
    isStaticSkill,
    staticEmbedSlug,
} from "./agentTemplate/itemDescriptors"
import {ITEM_KINDS, type ItemKind} from "./agentTemplate/itemKinds"
import {integrationItemRef, removeIntegrationByRef} from "./agentTemplate/itemKinds/tool"
import type {ItemRowStatus} from "./agentTemplate/ItemRow"
import {removeMcpByRef} from "./agentTemplate/mcpRail"
import {needsSetupStatus} from "./agentTemplate/needsSetup"
import {modelNeedsSetupMessage, needsSetupLabel} from "./agentTemplate/needsSetupText"
import {SectionChangeBody} from "./agentTemplate/SectionChangeBody"
import {
    revertPathsTo,
    useAgentSectionChanges,
    type PanelSectionKey,
} from "./agentTemplate/sectionChanges"
import {advancedSection} from "./agentTemplate/sections/AdvancedSection"
import {agentMcpSection} from "./agentTemplate/sections/AgentMcpSection"
import {drivesSection, useAgentDriveRows} from "./agentTemplate/sections/DrivesSection"
import {instructionsSection} from "./agentTemplate/sections/InstructionsSection"
import {integrationsSection} from "./agentTemplate/sections/IntegrationsSection"
import {ModelHarnessSectionBody} from "./agentTemplate/sections/ModelHarnessSectionBody"
import {modelSection} from "./agentTemplate/sections/ModelSection"
import {permissionsSection} from "./agentTemplate/sections/PermissionsSection"
import {secretsSection} from "./agentTemplate/sections/SecretsSection"
import {skillsSection} from "./agentTemplate/sections/SkillsSection"
import {subagentsSection} from "./agentTemplate/sections/SubagentsSection"
import {removeSubagentByRef} from "./agentTemplate/subagentReference"
import {selectSubagentTools} from "./agentTemplate/ToolManagementList"
import {AgentEditorContext, type AgentEditor} from "./agentTemplate/useAgentConfigWriter"
import {useAgentTools} from "./agentTemplate/useAgentTools"
import {useConfigItemDrawer} from "./agentTemplate/useConfigItemDrawer"
import {useModelHarness} from "./agentTemplate/useModelHarness"
import {advancedView, type AdvancedViewParams} from "./agentTemplate/views/advancedViews"
import {driveAttachView} from "./agentTemplate/views/driveAttachView"
import {instructionsView} from "./agentTemplate/views/instructionsView"
import {integrationAddView} from "./agentTemplate/views/integrationAddView"
import {integrationView} from "./agentTemplate/views/integrationView"
import {mcpAddView} from "./agentTemplate/views/mcpAddView"
import {mcpServerView} from "./agentTemplate/views/mcpServerView"
import {modelView} from "./agentTemplate/views/modelView"
import {RemoveFromAgentDialog} from "./agentTemplate/views/RemoveFromAgentDialog"
import {skillAddView} from "./agentTemplate/views/skillAddView"
import {skillItemRef, skillView} from "./agentTemplate/views/skillView"
import {subagentAddView} from "./agentTemplate/views/subagentAddView"
import {subagentView} from "./agentTemplate/views/subagentView"
import {ConfigItemDrawer} from "./ConfigItemDrawer"
import {modelIdFromConfig} from "./connectionUtils"
import {SkillFormSkeleton} from "./DrawerSkeletons"
import {JsonObjectEditor} from "./JsonObjectEditor"
import {useSectionMarks} from "./sectionMarks"
import {
    distinctIntegrationRows,
    integrationRowIndices,
    integrationRowLabel,
    parseGatewayEntry,
    type GatewayEntry,
    type IntegrationRow,
} from "./toolUtils"
import {useAgentTriggers} from "./TriggerManagementSection"

const tNow = createT(agentTemplateCatalog)

// Tooltip copy for the config-panel draft/validation indicators.
type AgentTemplateKey = CatalogKey<typeof agentTemplateCatalog>

const INVALID_ITEM_TIP: Record<ItemKind, AgentTemplateKey> = {
    tool: "entityUi.agentTemplate.toolMissingName",
    mcp: "entityUi.agentTemplate.serverMissingName",
    skill: "entityUi.agentTemplate.skillMissingName",
}
const DRAFT_TIP: Record<string, AgentTemplateKey> = {
    "model-harness": "entityUi.agentTemplate.draftModelHarness",
    instructions: "entityUi.agentTemplate.draftInstructions",
    tools: "entityUi.agentTemplate.draftTools",
    subagents: "entityUi.agentTemplate.draftSubagents",
    mcp: "entityUi.agentTemplate.draftMcp",
    skills: "entityUi.agentTemplate.draftSkills",
    advanced: "entityUi.agentTemplate.draftAdvanced",
    permissions: "entityUi.agentTemplate.draftPermissions",
}

export interface AgentTemplateControlProps {
    schema?: SchemaProperty | null
    label?: string
    value?: Record<string, unknown> | null
    onChange: (value: Record<string, unknown>) => void
    description?: string
    withTooltip?: boolean
    disabled?: boolean
    className?: string
}

// The four list sections whose open-state is controlled so the accordion can auto-expand when
// the agent populates them (see `useAutoExpandOnPopulate`).
/** Stable no-op stand-in when no skills bridge is wired (hook order must not depend on data). */
const useNoHeadVersions = (): Record<string, string> => EMPTY_HEAD_VERSIONS
const NO_ARCHIVED_SLUGS: ReadonlySet<string> = new Set()
const useNoArchivedSlugs = (): ReadonlySet<string> => NO_ARCHIVED_SLUGS
const EMPTY_HEAD_VERSIONS: Record<string, string> = {}

const CONTROLLED_SECTION_KEYS = new Set(["tools", "subagents", "mcp", "skills", "triggers"])

export const AgentTemplateControl = memo(function AgentTemplateControl({
    schema,
    value,
    onChange,
    withTooltip,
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
    const config = (value ?? {}) as Record<string, unknown>
    // The agent's secret attachments (`sandbox.credentials`), for the Secrets section.
    const secretBindings = useMemo(() => readSecretBindings(config), [config])

    // Latest config, so an async write (e.g. after a schema lookup) doesn't clobber concurrent edits.
    const configRef = useRef(config)
    useEffect(() => {
        configRef.current = config
    }, [config])

    // The open revision id (from drill-in context): the views' target, harness-capability
    // inspection (inside useModelHarness) and bound-trigger scoping all key off it.
    const drillIn = useOptionalDrillIn<unknown>()
    const revisionId = drillIn?.entityId ?? null
    // Rows and "+" open views: in the container's stack, or, in a host with none, in a drawer.
    const views = useViewOpener()
    const openView = views.open
    // The host's editor says whether the agent answers in a channel; a view in this drawer reads
    // it the same way as a view in the host's own stack.
    const outerEditor = useContext(AgentEditorContext)
    const hasChannel = outerEditor?.hasChannel
    // What the container lets this pane show and change (the builder's scope), for every view.
    const scope = outerEditor?.scope
    const editor = useMemo<AgentEditor | null>(
        () =>
            revisionId
                ? {revisionId, readOnly: Boolean(disabled), hasChannel, ...(scope ? {scope} : {})}
                : null,
        [revisionId, disabled, hasChannel, scope],
    )
    const viewTarget = useMemo<ViewTarget | null>(
        () => (revisionId ? {kind: "agent_draft", revisionId} : null),
        [revisionId],
    )

    const openAddIntegration = useCallback(() => {
        if (viewTarget) void openView(integrationAddView, {}, viewTarget)
    }, [openView, viewTarget])
    const openModel = useCallback(() => {
        if (viewTarget) void openView(modelView, {}, viewTarget)
    }, [openView, viewTarget, disabled])
    // The integration whose remove dialog is open (F06 f2).
    const [removingIntegration, setRemovingIntegration] = useState<IntegrationRow | null>(null)
    const tViews = useT(integrationViewsCatalog)
    const {integration: removingDetail} = useToolIntegrationDetail(
        removingIntegration?.integration ?? "",
    )
    // Shared draft-then-save drawer for tools, MCP servers, and skills (writes via ITEM_KINDS).
    // Nothing is registered at save any more. An MCP item names a connection that already
    // exists, created by the connect journey, so committing one writes the reference and
    // nothing else.
    const prepareItemCommit = useCallback(
        async (_kind: ItemKind, item: Record<string, unknown>) => item,
        [],
    )
    const {
        editing,
        draft,
        setDraft,
        jsonInvalid,
        setJsonInvalid,
        openCreate,
        openEdit,
        closeEditor,
        commitDraft,
        commitError,
        committing,
        removeItem,
        draftInvalid,
        draftUnchanged,
    } = useConfigItemDrawer({config, onChange, prepareCommit: prepareItemCommit})

    // The instructions file list (one AGENTS.md today): a row opens the editor view.
    const openInstruction = useCallback(() => {
        if (viewTarget) void openView(instructionsView, {file: "AGENTS.md" as const}, viewTarget)
    }, [openView, viewTarget, disabled])

    // Advanced, or one of its parts, opens its view: in the container's stack, or in a drawer of
    // its own.
    const openAdvanced = useCallback(
        (view: ViewDef<AdvancedViewParams>) => {
            if (viewTarget) void openView(view, {}, viewTarget)
        },
        [openView, viewTarget],
    )
    const openSection = useCallback(
        (key: "model-harness" | "advanced") => {
            if (key === "model-harness") openModel()
            else openAdvanced(advancedView)
        },
        [openModel, openAdvanced],
    )
    // A secret row and the Secrets "+" open "Attach a secret".
    const openSecretAttach = useCallback(
        (envVar?: string) => {
            if (viewTarget) void openView(secretAttachView, {envVar}, viewTarget)
        },
        [openView, viewTarget],
    )

    // A drive row and the Drives "+" open "Attach a drive".
    const openDriveAttach = useCallback(
        (slug?: string) => {
            if (viewTarget) void openView(driveAttachView, {slug}, viewTarget)
        },
        [openView, viewTarget],
    )
    const agentDrives = useAgentDriveRows(config, revisionId ?? "")
    const removeDrive = useCallback(
        (slug: string) => onChange(removeAgentDrive(configRef.current, slug)),
        [onChange],
    )

    // `config` IS the agent template (`parameters.agent`); `schema` is the `agent-template` type and
    // decides which sections exist. Portable fields (instructions / llm / tools / mcps / skills) are
    // FLAT; execution parts (harness / runner / sandbox) are nested sub-objects (see useModelHarness).
    const props = (schema?.properties ?? {}) as Record<string, SchemaProperty>

    // The server's needs-setup check for this saved revision; null until it answers.
    // A personal requirement belongs to each person who runs the agent, so the editor skips it.
    // The path and item lookups skip it themselves; the section summaries below filter it here.
    const requirements = useAtomValue(agentRequirementsAtomFamily(revisionId ?? ""))
    const editorRequirements = useMemo(
        () => requirements?.filter((r) => !isPersonalRequirement(r)) ?? null,
        [requirements],
    )
    const modelReq = editorRequirements ? modelRequirement(editorRequirements) : undefined
    const secretReq = requirements
        ? requirementAtPath(requirements, "sandbox.credentials")
        : undefined
    const mcpNeedsSetup = Boolean(
        editorRequirements?.some((r) => r.kind === "mcp_server" || r.kind === "mcp_sign_in"),
    )
    // Trigger count for the section auto-expand/summary state (the Triggers UI itself now lives in
    // the sibling AgentOperationsSections; this shares the same deduped query).
    const {count: triggerCount} = useAgentTriggers(revisionId)

    // ── Agent self-commit: surface WHAT the agent just changed ──────────────────────────
    // The chat raises the signal (with the outgoing revision's parameters) when the agent
    // commits itself and the playground switches in place. Once this control renders the
    // NEW revision, diff the configs per section and mark the changed ones. The computed
    // set is FROZEN on first non-empty result so the user's own subsequent edits don't
    // drift into the "agent changed this" indication. Dismiss (or the next commit) clears.
    // Both change sources for this revision, computed ONCE (see `sectionChanges`): `draft` is the
    // durable live-vs-committed diff, `agent` is the frozen self-commit diff. Every consumer —
    // header indicators, the drawers' property marks — reads this same result.
    const sectionChanges = useAgentSectionChanges(revisionId, config)
    const agentChangedKeys = sectionChanges.agent?.panelKeys ?? null
    const agentChangeIndicator = useCallback(
        (sectionKey: string) => {
            if (!agentChangedKeys?.has(sectionKey as PanelSectionKey)) return undefined
            const version = sectionChanges.agentVersion
            return {
                tone: "agent" as const,
                tooltip: version
                    ? tNow("entityUi.agentTemplate.updatedByAgentIn", {version})
                    : tNow("entityUi.agentTemplate.updatedByAgent"),
            }
        },
        [agentChangedKeys, sectionChanges.agentVersion],
    )

    // ── Draft change from another pane (e.g. "always allow" in the approval dock) ────────
    // A user-initiated, UNCOMMITTED write to this revision's draft config already shows the
    // section's static "draft" dot (headerIndicator). When the write came from another pane,
    // make THAT dot pulse briefly for attention — the user acted in the dock, not here — instead
    // of adding a competing indicator. Rides on whatever tone the section already carries.
    const draftSignal = useAtomValue(draftConfigChangeSignalAtom)
    const draftActive = Boolean(draftSignal && revisionId && draftSignal.revisionId === revisionId)
    // Covers the two 1.8s pulse sweeps (~3.6s) plus a small buffer, so the ripple/shimmer finish
    // on their invisible end frame before unmounting — no end-of-pulse flash.
    const draftRecent = useRecentFlag(draftActive ? draftSignal!.at : null, 3900)
    const withDraftPulse = useCallback(
        (
            sectionKey: string,
            base: {tone: SectionIndicatorTone; tooltip?: React.ReactNode} | undefined,
        ): {tone: SectionIndicatorTone; tooltip?: React.ReactNode; pulse?: boolean} | undefined => {
            if (!draftActive || !draftRecent || !draftSignal!.sectionKeys.includes(sectionKey)) {
                return base
            }
            if (base) return {...base, pulse: true}
            return {
                tone: "draft",
                tooltip: tNow("entityUi.agentTemplate.changedHerePending", {
                    summary: draftSignal!.summary ?? tNow("entityUi.agentTemplate.changedHere"),
                }),
                pulse: true,
            }
        },
        [draftActive, draftRecent, draftSignal],
    )

    // Model & harness + Advanced own a lot of coupled, stateful logic (the model/connection state
    // feeds both sections), so they live in their own hook that returns the summaries + bodies.
    //
    // TWO instances, on purpose:
    //  - `mh` is bound to the live entity — it drives the section header summaries.
    //  - A second one runs inside `ModelHarnessSectionBody` for the inline change bodies, below the
    //    changed-paths and focus providers it reads, and only while such a body is on screen.
    const mh = useModelHarness({
        schema,
        config,
        onChange,
        disabled,
        withTooltip,
        revisionId,
        normalizeSandbox: true,
    })

    // Tool add/remove (inline function, builtin, gateway, workflow reference) lives in its own hook.
    const {tools, integrationRows, migrateIntegrationEntries} = useAgentTools({
        config,
        onChange,
        openCreate,
    })

    /**
     * Open one integration's view. Migration runs HERE, on the click, and never on a page load:
     * viewing an untouched agent must not rewrite it. An integration whose legacy entries name two
     * or more connections is left alone and the view says why.
     */
    const openIntegrationPermissions = useCallback(
        (row: IntegrationRow) => {
            migrateIntegrationEntries({
                provider: row.provider,
                integration: row.integration,
                account: row.account,
            })
            if (viewTarget)
                void openView(integrationView, {item: integrationItemRef(row)}, viewTarget)
        },
        [migrateIntegrationEntries, openView, viewTarget, disabled],
    )

    // The subagents, each keeping its index in `tools`: edit and remove address it by index.
    const subagentTools = useMemo(
        () => selectSubagentTools(tools, integrationRows),
        [tools, integrationRows],
    )
    // Each section counts only the kind it renders; what renders nowhere is counted nowhere.
    // Apps, not accounts: two Gmail accounts are one integration in the count.
    const integrationCount = distinctIntegrationRows(integrationRows).length
    const subagentCount = subagentTools.length

    // External HTTP MCP servers from the saved agent template.
    const mcpServers = useMemo(
        () => (Array.isArray(config.mcps) ? (config.mcps as unknown[]) : []),
        [config.mcps],
    )
    // "+" and a server row open views, as Integrations does.
    const openAddMcpServer = viewTarget
        ? () => void openView(mcpAddView, {}, viewTarget)
        : undefined
    const openMcpServer = useCallback(
        (item: ConfigItemRef) => {
            if (viewTarget) void openView(mcpServerView, {item}, viewTarget)
        },
        [openView, viewTarget],
    )
    const removeMcpServer = useCallback(
        (item: ConfigItemRef) => {
            const latest = configRef.current
            onChange({
                ...latest,
                mcps: removeMcpByRef(
                    Array.isArray(latest.mcps) ? (latest.mcps as unknown[]) : [],
                    item,
                ),
            })
        },
        [onChange],
    )

    // Skills: a flat array of inline SKILL.md packages or `@ag.embed` references the backend inlines.
    const skills = useMemo(
        () => (Array.isArray(config.skills) ? (config.skills as unknown[]) : []),
        [config.skills],
    )
    // A skill row opens the skill view: an agent-only skill by its name, a registry skill by its
    // embed slug. A host with no registry body keeps the JSON round-trip for an embed.
    const openSkillItem = useCallback(
        (kind: ItemKind, index: number, item: unknown) => {
            const ref = skillItemRef(item)
            if (ref && viewTarget && (!isEmbedRefSkill(item) || skillsBridge?.RegistrySkillBody)) {
                void openView(skillView, {item: ref}, viewTarget)
                return
            }
            openEdit(kind, index, item)
        },
        [openEdit, openView, skillsBridge, viewTarget],
    )
    // "+" opens "Add skills"; a host with no skills bridge keeps the inline editor.
    const handleAddSkill = useCallback(() => {
        if (skillsBridge?.enabled && viewTarget) void openView(skillAddView, {}, viewTarget)
        else openCreate("skill", ITEM_KINDS.skill.createSeed())
    }, [openCreate, openView, skillsBridge, viewTarget])

    // Controlled open-state for the list sections so the accordion can react to the agent
    // populating a section. Seeded once from the initial counts; the edge hook below flips it.
    const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>(() => ({
        // Integrations open also when empty: its "No integrations yet" line shows (canvas F02).
        tools: true,
        subagents: subagentCount > 0,
        mcp: mcpServers.length > 0,
        // Skills start closed (canvas S02 opens Instructions and Integrations only).
        skills: false,
        triggers: triggerCount > 0,
    }))
    const setSectionOpenByKey = useCallback(
        (key: string, open: boolean) =>
            setSectionOpen((m) => (m[key] === open ? m : {...m, [key]: open})),
        [],
    )
    const sectionCounts = useMemo(
        () => ({
            tools: integrationCount,
            subagents: subagentCount,
            mcp: mcpServers.length,
            skills: skills.length,
            triggers: triggerCount,
        }),
        [integrationCount, subagentCount, mcpServers.length, skills.length, triggerCount],
    )
    useAutoExpandOnPopulate(sectionCounts, setSectionOpenByKey)

    // Remote request to open a section's view (e.g. the chat's connect-a-model banner → the Model view).
    const rootRef = useRef<HTMLDivElement>(null)
    const [openSectionRequest, setOpenSectionRequest] = useAtom(openAgentConfigSectionAtom)
    useEffect(() => {
        if (!openSectionRequest) return
        // Always clears the request: it opens the view once and is never queued.
        if (openSectionRequest === "mcp") {
            setSectionOpenByKey("mcp", true)
            rootRef.current
                ?.querySelector('[data-config-section="mcp"]')
                ?.scrollIntoView({block: "start"})
        } else openSection(openSectionRequest)
        setOpenSectionRequest(null)
    }, [openSectionRequest, openSection, setSectionOpenByKey, setOpenSectionRequest])
    // ``instructions.agents_md`` is the one instruction document (flat on the template).
    const instructions =
        config.instructions && typeof config.instructions === "object"
            ? (config.instructions as Record<string, unknown>)
            : {}
    const agentsMd = (instructions.agents_md as string | null | undefined) ?? null

    const hasInstructions = Boolean(props.instructions)
    const hasTools = Boolean(props.tools)
    const hasMcp = Boolean(props.mcps) && mh.mcpSupported
    const hasSkills = Boolean(props.skills)
    const hasDrives = Boolean(props.drives)

    // Per-field section headers read their label from the template schema (`props.<field>.title`),
    // so a field rename propagates without editing this file; the literal is a fallback. Composite
    // sections (Model & harness, Advanced) and Triggers keep their FE labels, and icons aren't in
    // the schema.
    //
    // Guard: schema-gen emits the wrapper class name as `title` for single nested-model fields
    // (e.g. `instructions` -> "_InstructionsSchema"), so reject leading-underscore titles and fall
    // back to the literal. List fields (tools/mcps/skills) carry real titles and pass through.
    const fieldTitle = useCallback(
        (field: string, fallback: string): string => {
            // The schema's titles are English; in another language the translated label wins.
            if (getActiveLanguage() !== "en") return fallback
            const title = (props[field] as {title?: unknown} | undefined)?.title
            return typeof title === "string" && title.trim() && !title.startsWith("_")
                ? title
                : fallback
        },
        [props],
    )

    // ── Draft + validation indicators ─────────────────────────────────────────
    // Committed (server) template to diff the live config against. Null for a never-saved
    // draft — then only validation (not draft) indicators show.
    // The same committed baseline the section diff uses (see `useAgentSectionChanges`) — read once
    // there rather than subscribing to `serverConfiguration` a second time and re-unwrapping it.
    const committed = sectionChanges.committed

    // Header rollup: which sections changed vs the commit — from the shared diff above, so the
    // grouping matches the classifier's (model+harness together; advanced = runner/sandbox/params)
    // and the indicators, the drawers' property marks, and any summary can never disagree.
    const draftSectionKeys = sectionChanges.draft.panelKeys

    // Revert for the PANEL's own inline bodies: writes the entity draft straight through `onChange`,
    // matching how the panel's other inline sections (Tools, Instructions) already behave.
    const panelChangedPaths = useMemo(
        () => ({
            ...sectionChanges.draft,
            revert: disabled
                ? undefined
                : (paths: string[]) => onChange(revertPathsTo(config, committed, paths)),
        }),
        [sectionChanges.draft, onChange, config, committed, disabled],
    )
    // The inline body for a drawer-backed section: its own controls, narrowed to what changed — the
    // same affordance as the Connect-key field, with a different filter (see SectionChangeBody).
    // The body is a COMPONENT rendered inside the providers, never `mh`'s pre-built output: the hook
    // reads these filters itself, and context resolves at the reader's position.
    const changeBodyFor = useCallback(
        (key: PanelSectionKey) => {
            // The classifier already assigns each changed path to its own section bucket; read this
            // section's paths from there so Advanced never picks up an instructions/tools/mcp/skills edit.
            const section = sectionChanges.draft.sectionsByKey.get(key)
            const sectionPaths = (section?.scalarChanges ?? [])
                .map((c) => c.key)
                .filter(
                    (path) =>
                        key !== "advanced" || (mh.hasExecutionGroup && path === "sandbox.kind"),
                )
            if (!sectionPaths.length) return null
            return (
                <SectionChangeBody
                    paths={sectionPaths}
                    onOpenDetails={() => openSection(key as "model-harness" | "advanced")}
                    disabled={disabled}
                    changes={panelChangedPaths}
                >
                    <ModelHarnessSectionBody
                        section={key as "model-harness" | "advanced"}
                        schema={schema}
                        config={config}
                        onChange={onChange}
                        disabled={disabled}
                        withTooltip={withTooltip}
                        revisionId={revisionId}
                    />
                </SectionChangeBody>
            )
        },
        [
            sectionChanges.draft,
            openSection,
            panelChangedPaths,
            disabled,
            schema,
            config,
            onChange,
            withTooltip,
            revisionId,
            mh.hasExecutionGroup,
        ],
    )

    // Match unchanged values before identity so deleting an earlier item cannot make positional
    // identities mark every surviving row as edited. Identity then distinguishes new from edited.
    const baseMaps = useMemo(() => {
        const build = (list: unknown, kind: ItemKind) =>
            new Map(
                (Array.isArray(list) ? list : []).map(
                    (e, i) => [agentItemIdentity(kind, e, i), stableStringify(e)] as const,
                ),
            )
        return {
            tool: build(committed?.tools, "tool"),
            mcp: build(committed?.mcps, "mcp"),
            skill: build(committed?.skills, "skill"),
        }
    }, [committed])

    const statusForKind = useCallback(
        (kind: ItemKind) =>
            (item: unknown, index: number): ItemRowStatus | undefined => {
                if (ITEM_KINDS[kind].draftInvalid(item as Record<string, unknown>)) {
                    return {
                        tone: "invalid",
                        label: tNow("entityUi.agentTemplate.incomplete"),
                        tooltip: tNow(INVALID_ITEM_TIP[kind]),
                    }
                }
                if (!committed) return undefined
                const currentValue = stableStringify(stripAgentaMetadataDeep(item))
                if ([...baseMaps[kind].values()].includes(currentValue)) return undefined
                const prev = baseMaps[kind].get(agentItemIdentity(kind, item, index))
                if (prev === undefined)
                    return {
                        tone: "new",
                        label: tNow("entityUi.agentTemplate.new"),
                        tooltip: tNow("entityUi.agentTemplate.addedSinceLastVersion"),
                    }
                return {
                    tone: "edited",
                    label: tNow("entityUi.agentTemplate.edited"),
                    tooltip: tNow("entityUi.agentTemplate.editedNotSaved"),
                }
            },
        [committed, baseMaps],
    )

    // ── Connected-app tool resolution ─────────────────────────────────────────
    // Mirrors the tool drawer's fail-safe (a canonical gateway tool whose catalog action 404s
    // shows the raw-JSON warning) so the row is marked BEFORE the drawer is opened. The probe
    // reuses the drawer's query family (low-priority fetch, 5-min cache), and the connection
    // registry is already loaded by the provider — no extra render-critical requests.
    // Both kinds of gateway entry name a connection, so both get the connection checks below. Only
    // an action entry names an action, which is what the availability probe needs.
    const gatewayToolViews = useMemo(() => {
        const views = new Map<number, GatewayEntry>()
        tools.forEach((item, index) => {
            const entry = parseGatewayEntry(item)
            if (entry) views.set(index, entry)
        })
        return views
    }, [tools])
    const actionProbePairs = useMemo(
        () =>
            gatewayTools?.enabled
                ? [...gatewayToolViews.values()].flatMap((v) =>
                      v.kind === "action" && v.action.encoding === "canonical"
                          ? [{integrationKey: v.action.integration, actionKey: v.action.action}]
                          : [],
                  )
                : [],
        [gatewayToolViews, gatewayTools?.enabled],
    )
    const actionAvailability = useToolActionAvailability(actionProbePairs)
    const toolResolutionStatus = useCallback(
        (index: number): ItemRowStatus | undefined => {
            const entry = gatewayToolViews.get(index)
            if (!entry) return undefined
            if (
                entry.kind === "action" &&
                entry.action.encoding === "canonical" &&
                actionAvailability[
                    toolActionAvailabilityKey(entry.action.integration, entry.action.action)
                ] === "missing"
            ) {
                return {
                    tone: "invalid",
                    label: tNow("entityUi.agentTemplate.unresolved"),
                    tooltip: tNow("entityUi.agentTemplate.unresolvedTip"),
                }
            }
            // A missing, turned-off or signed-out connection is the server's needs-setup check.
            if (!requirements) return undefined
            const ref = entry.kind === "connection" ? entry.connection : entry.action
            const req = requirementForItem(requirements, {
                kinds: ["app_connection"],
                slug: ref.connection,
                integration: ref.integration,
            })
            return req ? needsSetupStatus(req) : undefined
        },
        [gatewayToolViews, actionAvailability, requirements],
    )
    // Section rollup counts for the header indicator/tooltips.
    const toolResolutionSummary = useMemo(() => {
        let unresolved = 0
        for (const index of gatewayToolViews.keys()) {
            if (toolResolutionStatus(index)?.tone === "invalid") unresolved += 1
        }
        return {unresolved}
    }, [gatewayToolViews, toolResolutionStatus])

    // A blocking resolution problem outranks draft markers; structural invalid stays first.
    const toolStatusFor = useMemo(() => {
        const base = statusForKind("tool")
        return (item: unknown, index: number): ItemRowStatus | undefined => {
            const baseStatus = base(item, index)
            if (baseStatus?.tone === "invalid") return baseStatus
            return toolResolutionStatus(index) ?? baseStatus
        }
    }, [statusForKind, toolResolutionStatus])
    const mcpStatusFor = useMemo(() => statusForKind("mcp"), [statusForKind])
    // Registry head versions for the pinned-row nudge. The bridge's presence is host-stable,
    // so the conditional hook resolution keeps a stable hook order in practice.
    const useHeadVersions = skillsBridge?.useHeadVersions ?? useNoHeadVersions
    const skillHeadVersions = useHeadVersions()
    const useArchivedSlugs = skillsBridge?.useArchivedSlugs ?? useNoArchivedSlugs
    const archivedSkillSlugs = useArchivedSlugs()
    const skillStatusFor = useMemo(() => {
        const base = statusForKind("skill")
        return (item: unknown, index: number) => {
            const status = base(item, index)
            if (status) return status
            // Gold nudge on pinned embeds the registry has moved past.
            if (!isEmbedRefSkill(item) || isStaticSkill(item)) return undefined
            const record = item as Record<string, unknown>
            // An archived registry skill no longer runs for this agent: mark the row.
            const embedSlug = staticEmbedSlug(record)
            if (embedSlug && archivedSkillSlugs.has(embedSlug))
                return {
                    tone: "invalid" as const,
                    label: tNow("entityUi.agentTemplate.skillArchived"),
                    tooltip: tNow("entityUi.agentTemplate.skillArchivedTip"),
                }
            const pinned = embedRevisionVersion(record)
            if (!pinned) return undefined
            const slug = staticEmbedSlug(record)
            const head = slug ? skillHeadVersions[slug] : undefined
            if (!head || Number(pinned) >= Number(head)) return undefined
            return {
                tone: "incomplete" as const,
                label: tNow("entityUi.agentTemplate.updateAvailable"),
                tooltip: tNow("entityUi.agentTemplate.updateAvailableTip"),
            }
        }
    }, [statusForKind, skillHeadVersions, archivedSkillSlugs])

    // Section headers: a blocking problem (invalid) outranks unsaved edits (draft).
    const sectionInvalidTip = (key: string): string | null => {
        if (key === "model-harness") {
            if (mh.hasModelOrHarness && !modelIdFromConfig(config.llm))
                return t("entityUi.agentTemplate.noModelSelected")
            return null
        }
        if (key === "subagents") {
            return subagentTools.some(({item}) =>
                ITEM_KINDS.tool.draftInvalid(item as Record<string, unknown>),
            )
                ? t("entityUi.agentTemplate.subagentMissingName")
                : null
        }
        if (key === "tools") {
            // Integration entries only: anything else has its own header or renders nowhere.
            const owned = new Set(integrationRows.flatMap(integrationRowIndices))
            if (
                tools.some(
                    (tool, i) =>
                        owned.has(i) &&
                        ITEM_KINDS.tool.draftInvalid(tool as Record<string, unknown>),
                ) ||
                // An account with no name beside another account of its app: auto-save waits.
                hasUnnamedGatewayAccount(tools)
            )
                return t("entityUi.agentTemplate.integrationMissingName")
            if (toolResolutionSummary.unresolved > 0)
                return t("entityUi.agentTemplate.toolUnresolved")
            return null
        }
        if (key === "mcp")
            return mcpServers.some((m) => ITEM_KINDS.mcp.draftInvalid(m as Record<string, unknown>))
                ? t("entityUi.agentTemplate.mcpMissingName")
                : null
        if (key === "skills")
            return skills.some((s) => ITEM_KINDS.skill.draftInvalid(s as Record<string, unknown>))
                ? t("entityUi.agentTemplate.aSkillMissingName")
                : null
        return null
    }
    // Structurally valid but missing setup the section needs to run (amber, ranks below invalid).
    const sectionIncompleteTip = (key: string): string | null => {
        if (key === "model-harness" && modelReq) return modelNeedsSetupMessage()
        // Integrations: no needs-setup dot on the header; the row's "Needs setup" tag says it
        // (canvas F01, F02).
        if (key === "mcp" && mcpNeedsSetup) return needsSetupLabel()
        if (key === "secrets" && secretReq) return needsSetupLabel()
        return null
    }
    const headerIndicator = (
        key: string,
    ): {tone: "draft" | "invalid" | "incomplete"; tooltip?: string} | undefined => {
        const invalid = sectionInvalidTip(key)
        if (invalid !== null) return {tone: "invalid", tooltip: invalid}
        const incomplete = sectionIncompleteTip(key)
        if (incomplete !== null) return {tone: "incomplete", tooltip: incomplete}
        if (draftSectionKeys.has(key as PanelSectionKey))
            return {
                tone: "draft",
                tooltip: t(DRAFT_TIP[key] ?? "entityUi.agentTemplate.unsavedChanges"),
            }
        return undefined
    }
    // Final header indicator for a section: validation/draft state, falling back to the agent's
    // self-commit mark, with the cross-pane draft pulse layered on. One place so the drawers, the
    // marks, and the header can never disagree.
    const sectionIndicator = (key: string) =>
        withDraftPulse(key, headerIndicator(key) ?? agentChangeIndicator(key))

    // "Add subagents" and a subagent row open views, as Integrations does.
    const openAddSubagents =
        workflowReference?.enabled && viewTarget
            ? () => void openView(subagentAddView, {}, viewTarget)
            : undefined
    const openSubagent = useCallback(
        (item: ConfigItemRef) => {
            if (viewTarget) void openView(subagentView, {item}, viewTarget)
        },
        [openView, viewTarget],
    )
    const removeSubagent = useCallback(
        (item: ConfigItemRef) => {
            const latest = configRef.current
            onChange({
                ...latest,
                tools: removeSubagentByRef(
                    Array.isArray(latest.tools) ? (latest.tools as unknown[]) : [],
                    item,
                ),
            })
        },
        [onChange],
    )
    // The Integrations add button: the agent's "Add integration" view, not the shared catalog.
    const addIntegration = gatewayTools?.enabled ? openAddIntegration : undefined

    // The inline "what changed" body for the drawer-backed Advanced section. Null when the section
    // is clean, which is what keeps it a plain drawer-opening row.
    const advancedChangeBody = changeBodyFor("advanced")

    // The props the Model and Permissions section bodies pass on: the live config.
    const bodyProps = {schema, config, onChange, disabled, withTooltip, revisionId}

    // Each config section as a descriptor, so it can be rendered in any layout (accordion /
    // tabs / cards) without duplicating the content. Schema-gated, like before. Each section's
    // header and body live in its own file under `agentTemplate/sections/`.
    const sections = [
        modelSection({
            t,
            mh,
            sectionIndicator,
            config,
            modelReq,
            openModel,
        }),
        instructionsSection({
            t,
            hasInstructions,
            fieldTitle,
            sectionIndicator,
            draftSectionKeys,
            agentsMd,
            openInstruction,
        }),
        integrationsSection({
            t,
            hasTools,
            sectionIndicator,
            disabled,
            openAddIntegration: addIntegration,
            integrationCount,
            tools,
            integrationRows,
            toolStatusFor,
            gatewayToolsEnabled: Boolean(gatewayTools?.enabled),
            openIntegrationRow: openIntegrationPermissions,
            askRemoveIntegration: setRemovingIntegration,
        }),
        subagentsSection({
            t,
            hasTools,
            sectionIndicator,
            disabled,
            openAddSubagents,
            subagentCount,
            workflowReference,
            subagentTools,
            openSubagent,
            removeSubagent,
            removeSubagentAt: (index: number) => removeItem("tool", index),
            toolStatusFor,
        }),
        agentMcpSection({
            t,
            hasMcp,
            fieldTitle,
            sectionIndicator,
            disabled,
            mcpServers,
            openAddMcpServer,
            openMcpServer,
            removeMcpServer,
            removeMcpServerAt: (index: number) => removeItem("mcp", index),
            openForm: (index: number, item: unknown) => openEdit("mcp", index, item),
            mcpStatusFor,
        }),
        skillsSection({
            t,
            hasSkills,
            fieldTitle,
            sectionIndicator,
            disabled,
            readOnlySkill: (skill: unknown) => isReadOnlySkill(skill, scope),
            skills,
            handleAddSkill,
            openSkillItem,
            removeItem,
            closeEditor,
            skillStatusFor,
        }),
        hasDrives &&
            drivesSection({
                sectionIndicator,
                revisionId,
                drives: agentDrives,
                disabled,
                openAttach: openDriveAttach,
                removeDrive,
            }),
        secretsSection({
            sectionIndicator,
            bindings: secretBindings,
            revisionId,
            disabled,
            canEditSecrets: permissions?.canEditSecrets ?? false,
            openAttach: openSecretAttach,
            onRevisionCommitted: onWorkflowRevisionCommitted,
        }),
        permissionsSection({t, mh, sectionIndicator, panelChangedPaths, bodyProps}),
        advancedSection({
            t,
            mh,
            sectionIndicator,
            advancedChangeBody,
            openAdvanced,
        }),
    ]
        .filter(Boolean)
        // A container with a scope (the builder) shows only the sections it lists.
        .filter(
            (section) => !scope || scope.sections.has((section as {key: string}).key),
        ) as AgentTemplateSectionDescriptor[]
    // A container's marks on sections (the builder page's "Changed by the builder").
    const marked = useSectionMarks(sections)

    // Keep the item + instruction drawers MOUNTED while they animate closed. Their editing state
    // goes null on close; retaining the last value and driving `open` off the live state lets the
    // exit transition play (an unmount-on-close drawer just vanishes). Matches the SectionDrawers.
    const lastEditingRef = useRef(editing)
    if (editing) lastEditingRef.current = editing
    const shownEditing = editing ?? lastEditingRef.current

    return (
        <div ref={rootRef} className={cn("flex flex-col", className)} {...marked.handlers}>
            <AgentTemplateSectionList
                sections={marked.sections}
                controlledKeys={CONTROLLED_SECTION_KEYS}
                openByKey={sectionOpen}
                onOpenChange={setSectionOpenByKey}
            />

            {shownEditing
                ? (() => {
                      // One drawer for all three kinds — the per-kind icon/title/form/view rules
                      // come from the ITEM_KINDS registry (replaces three near-identical blocks).
                      const def = ITEM_KINDS[shownEditing.kind]
                      const desc = def.describe(draft)
                      const readOnly =
                          disabled ||
                          (shownEditing.kind === "skill"
                              ? isReadOnlyOpenedSkill(shownEditing, config[def.field], scope)
                              : def.isReadOnly(draft))
                      const Form = def.FormView
                      const itemKey = `${shownEditing.kind}-${shownEditing.mode}-${shownEditing.index}`
                      // Skills state their identity in their own form, and an MCP server's title
                      // already says what it is; both drawers drop the badge and subtitle.
                      const bareChrome =
                          shownEditing.kind === "skill" || shownEditing.kind === "mcp"
                      return (
                          <ConfigItemDrawer
                              open={!!editing}
                              mode={shownEditing.mode}
                              title={def.drawerTitle(draft)}
                              badge={
                                  bareChrome
                                      ? undefined
                                      : {text: desc.typeLabel, color: desc.typeColor}
                              }
                              subtitle={bareChrome ? undefined : desc.subtitle}
                              // Skill and MCP drawers have no note; every other kind keeps it.
                              footerNote={
                                  shownEditing.kind === "skill" || shownEditing.kind === "mcp"
                                      ? undefined
                                      : t("entityUi.agentTemplate.changesApply")
                              }
                              error={commitError}
                              saving={committing}
                              width={def.drawerWidth?.(draft)}
                              contentFlush={Boolean(def.formFlush?.(draft))}
                              loadingBody={
                                  shownEditing.kind === "skill" ? <SkillFormSkeleton /> : undefined
                              }
                              onCancel={closeEditor}
                              onSave={commitDraft}
                              saveDisabled={
                                  draftInvalid ||
                                  draftUnchanged ||
                                  (def.jsonOnly(draft) && jsonInvalid)
                              }
                              jsonOnly={def.jsonOnly(draft)}
                              disabled={readOnly}
                              form={
                                  <Form
                                      key={`form-${itemKey}`}
                                      value={draft}
                                      onChange={(v) => setDraft(v)}
                                      disabled={readOnly}
                                      // Save is inert while the draft is invalid, so there is
                                      // no press to wait for: an edited draft that is missing
                                      // a required field says so in the fields.
                                      showMissing={!draftUnchanged && draftInvalid}
                                  />
                              }
                              json={
                                  <JsonObjectEditor
                                      key={`json-${itemKey}`}
                                      value={draft}
                                      onChange={(v) => setDraft(v as Record<string, unknown>)}
                                      onValidityChange={(valid) => setJsonInvalid(!valid)}
                                      disabled={readOnly}
                                  />
                              }
                          />
                      )
                  })()
                : null}

            {/* A view in this drawer follows the revision on screen and the edit right. */}
            <AgentEditorContext.Provider value={editor}>{views.drawer}</AgentEditorContext.Provider>
            <RemoveFromAgentDialog
                open={removingIntegration !== null}
                name={integrationRowLabel(
                    removingDetail?.name || removingIntegration?.integration || "",
                    removingIntegration?.account,
                )}
                // A per-person entry names no project connection.
                body={
                    removingIntegration?.entry?.accountSource === "user"
                        ? tViews("entityUi.integrationViews.accountsStay")
                        : tViews("entityUi.integrationViews.connectionStays")
                }
                onConfirm={() => {
                    if (!removingIntegration) return
                    const latest = configRef.current
                    onChange({
                        ...latest,
                        tools: removeIntegrationByRef(
                            Array.isArray(latest.tools) ? (latest.tools as unknown[]) : [],
                            integrationItemRef(removingIntegration),
                        ),
                    })
                    setRemovingIntegration(null)
                }}
                onCancel={() => setRemovingIntegration(null)}
            />
        </div>
    )
})
