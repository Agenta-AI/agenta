import {type ReactNode, useMemo} from "react"

import {useT} from "@agenta/i18n"
import agentConfigCatalog from "@agenta/i18n/catalogs/entityUi.agentConfig"
import {
    ConfigAccordionSection,
    PANEL_ACTION_CLASS,
    PanelSection,
} from "@agenta/ui/components/presentational"
import {IconTile, ListRow} from "@agenta/ui/composed"
import {SkillIcon} from "@agenta/ui/icons"
import {SkeletonBlock} from "@agenta/ui/ui"
import {
    CpuIcon,
    FileTextIcon,
    HardDrivesIcon,
    ShieldCheckIcon,
    WrenchIcon,
} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {mdPreview} from "../DrillInView/SchemaControls/agentTemplate/itemDescriptors"

import {
    AGENT_CONFIG_ROW_TITLES,
    agentConfigSummary,
    DEFAULT_TOOLS_COPY,
    instructionsSummaryDetail,
    mcpSummaryDetail,
    permissionsSummaryDetail,
    skillsSummaryDetail,
    type AgentConfigToolsCopy,
} from "./agentConfigSummary"
import {SectionLoadError} from "./SectionLoadError"
import {agentLatestRevisionAtomFamily} from "./state"

const INSTRUCTIONS_FILE = "AGENTS.md"

interface ConfigRow {
    key: string
    icon: ReactNode
    title: string
    summary: string
    status: "default" | "complete" | "warning"
    /** Expands in place instead of leaving for the editor. */
    expands?: boolean
}

/** Empty rows offer an action only when the host provides an editor. */
const emptyAction = (label: string) => ({summary: label, status: "default" as const})
// "default", not "complete": complete tints the icon green, and a read-only card full of
// green checkmark-colored icons reads as noise. Grey is the resting state; only the
// required-but-empty warning keeps a color.
const stated = (summary: string) => ({summary, status: "default" as const})

/** The tools row's noun; a host that calls it something else passes its own. */
export type AgentConfigSummaryCopy = AgentConfigToolsCopy

const DEFAULT_COPY: AgentConfigSummaryCopy = DEFAULT_TOOLS_COPY

export interface AgentConfigSummaryCardProps {
    appId: string
    /** Opens the editing surface (the playground on desktop). Absent = read-only host (mobile):
     * the Edit action and the row-level "opens elsewhere" affordances are hidden. */
    onEdit?: () => void
    /** Overrides the tools row's wording; defaults to the "tool" noun oss/ee use. */
    copy?: Partial<AgentConfigSummaryCopy>
}

/** What this agent IS, in one read-only card, built on the playground panel's own row primitives. */
export const AgentConfigSummaryCard = ({
    appId,
    onEdit,
    copy: copyOverrides,
}: AgentConfigSummaryCardProps) => {
    const t = useT(agentConfigCatalog)
    // Not memoized: the default copy translates when read, so it is read on every render.
    const copy: AgentConfigSummaryCopy = {...DEFAULT_COPY, ...copyOverrides}
    // Configuration lives on a revision, not on the artifact — reading the artifact gave a
    // workflow with no parameters, so every row said "Not set".
    const revisionAtom = useMemo(() => agentLatestRevisionAtomFamily(appId), [appId])
    const revision = useAtomValue(revisionAtom)
    const summary = useMemo(
        () => agentConfigSummary(revision.data?.data?.parameters),
        [revision.data],
    )

    // Model id only. The harness rode along as "· Pi core", which is the one part of this string a
    // narrow row can least afford and the least likely thing anyone is checking here.
    const model = summary.model ?? ""

    // Same order and icons as the playground's config sections, so this reads as a view of that
    // panel rather than a second account of the same settings.
    const rows: ConfigRow[] = [
        {
            key: "model",
            icon: <CpuIcon size={16} />,
            // "Model", not "Model & harness": the harness no longer shows in the summary, and the
            // playground's own section is labelled "Model" too.
            title: AGENT_CONFIG_ROW_TITLES.model,
            // A model is the one required setting, so its absence is a warning rather than a gap.
            ...(summary.model
                ? stated(model)
                : {
                      summary: onEdit
                          ? t("entityUi.agentConfig.chooseAModel")
                          : t("entityUi.agentConfig.notSet"),
                      status: "warning" as const,
                  }),
        },
        {
            key: "instructions",
            icon: <FileTextIcon size={16} />,
            title: AGENT_CONFIG_ROW_TITLES.instructions,
            ...(summary.instructions
                ? stated(instructionsSummaryDetail(summary.instructionWords))
                : emptyAction(instructionsSummaryDetail(null, {canEdit: Boolean(onEdit)}))),
            // The one row whose summary can't stand in for its value — "28 words" says how much,
            // never what — so it expands in place instead of leaving for the editor.
            expands: Boolean(summary.instructions),
        },
        {
            key: "tools",
            icon: <WrenchIcon size={16} />,
            title: copy.toolsTitle,
            ...(summary.tools
                ? stated(copy.toolsCount(summary.tools))
                : emptyAction(onEdit ? copy.toolsAdd : copy.toolsNone)),
        },
        {
            key: "mcps",
            icon: <HardDrivesIcon size={16} />,
            title: AGENT_CONFIG_ROW_TITLES.mcps,
            ...(summary.mcps
                ? stated(mcpSummaryDetail(summary.mcps))
                : emptyAction(mcpSummaryDetail(0, {canEdit: Boolean(onEdit)}))),
        },
        {
            key: "skills",
            icon: <SkillIcon size={16} />,
            title: AGENT_CONFIG_ROW_TITLES.skills,
            ...(summary.skills
                ? stated(skillsSummaryDetail(summary.skills))
                : emptyAction(skillsSummaryDetail(0, {canEdit: Boolean(onEdit)}))),
            // Expands to the skill names — the count alone says how many, never which.
            expands: summary.skillNames.length > 0,
        },
        {
            key: "permissions",
            icon: <ShieldCheckIcon size={16} />,
            title: AGENT_CONFIG_ROW_TITLES.permissions,
            ...stated(permissionsSummaryDetail(summary.permissions)),
        },
    ]

    return (
        <PanelSection
            title={t("entityUi.agentConfig.configuration")}
            bodyClassName="flex flex-col px-4 pb-3"
            extra={
                onEdit ? (
                    <button type="button" onClick={onEdit} className={PANEL_ACTION_CLASS}>
                        {t("entityUi.agentConfig.edit")}
                    </button>
                ) : undefined
            }
        >
            {revision.isPending ? (
                <div className="flex flex-col gap-2 py-1">
                    {rows.map((row) => (
                        <SkeletonBlock key={row.key} active className="h-6 w-full" />
                    ))}
                </div>
            ) : revision.isError ? (
                <SectionLoadError
                    message={t("entityUi.agentConfig.couldNotLoadConfiguration")}
                    onRetry={() => void revision.refetch()}
                />
            ) : (
                rows.map((row) => (
                    <ConfigAccordionSection
                        key={row.key}
                        size="compact"
                        headerBand={row.expands ? "-mx-4 px-4" : undefined}
                        bodyClassName={row.expands ? undefined : ""}
                        icon={row.icon}
                        title={row.title}
                        summary={row.summary}
                        status={row.status}
                        preserveTitle={row.key === "model" || row.key === "permissions"}
                        // `onOpen` is the primitive's "leaves for somewhere else" mode; only the
                        // expanding row (and a read-only host) omits it.
                        onOpen={row.expands || !onEdit ? undefined : onEdit}
                        collapsible={Boolean(row.expands)}
                        defaultOpen={false}
                        // No row rules anywhere in this card: a line inside a section competes
                        // with the line that ends it. Rows separate by spacing.
                        noDivider
                    >
                        {row.expands && row.key === "instructions" ? (
                            <ListRow
                                mark={
                                    <IconTile>
                                        <FileTextIcon />
                                    </IconTile>
                                }
                                title={INSTRUCTIONS_FILE}
                                preview={mdPreview(summary.instructions ?? "")}
                                onOpen={onEdit}
                            />
                        ) : null}
                        {row.expands && row.key === "skills" ? (
                            <div className="flex flex-wrap gap-1.5">
                                {summary.skillNames.map((name) => (
                                    <span
                                        key={name}
                                        className="rounded-md border border-solid border-border-muted bg-secondary px-2 py-px text-caption"
                                    >
                                        {name}
                                    </span>
                                ))}
                            </div>
                        ) : null}
                    </ConfigAccordionSection>
                ))
            )}
        </PanelSection>
    )
}
