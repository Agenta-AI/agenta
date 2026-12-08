/**
 * Drives: the drives the agent lists (`drives`, with `home_drive`), a section after Skills. A row
 * shows the drive's name over its path in the session folder, and its access as an icon. A click
 * opens "Attach a drive" to change the access; the bin asks first. Every change edits the draft,
 * and the agent's Save commits it. The home drive has no remove and does not open: it stays read
 * and write.
 */
import {useState, type ReactNode} from "react"

import {
    AGENT_FILES_DIR,
    agentDriveConfig,
    agentDrivesStateForParameters,
    driveDir,
    MAX_AGENT_DRIVES,
    type DriveAccess,
} from "@agenta/entities/drive"
import type {Mount} from "@agenta/entities/session"
import {workflowMolecule} from "@agenta/entities/workflow"
import {createT, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentDrivesCatalog from "@agenta/i18n/catalogs/entityUi.agentDrives"
import modelHarnessCatalog from "@agenta/i18n/catalogs/entityUi.modelHarness"
import {SimpleTooltip} from "@agenta/ui/composed"
import {HardDrive, House, LockSimple, PencilSimple, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useDriveNames} from "../../../../drive/useDriveNames"
import {ItemRow, ItemRowSkeleton} from "../ItemRow"
import {SectionAddButton} from "../SectionAddButton"
import {SectionEmpty} from "../SectionEmpty"
import {RemoveFromAgentDialog} from "../views/RemoveFromAgentDialog"

import type {SectionIndicatorFor, SectionResult} from "./types"

const tNow = createT(commonCatalog, modelHarnessCatalog, agentDrivesCatalog)

/** One drive the agent lists. `mount` is null while it loads and when it is not available. */
export interface AgentDriveRow {
    slug: string
    access: DriveAccess
    home: boolean
    mount: Mount | null
    /** The name the row shows: an agent's own drive goes by its agent's name. */
    name: string
    /** No active drive with this slug that the member may open: an archived or hidden drive. */
    missing: boolean
}

export interface AgentDriveRows {
    rows: AgentDriveRow[]
    loading: boolean
    /** The home drive of a configuration without a `drives` list, which the first attach keeps:
     * null when it has none, undefined while the lookup is in flight or failed. */
    legacyHomeSlug: string | null | undefined
}

/** The rows of the agent's drives, the home drive first when the configuration names one. */
export const useAgentDriveRows = (
    agent: Record<string, unknown>,
    revisionId: string,
): AgentDriveRows => {
    const artifactId = useAtomValue(workflowMolecule.selectors.workflowId(revisionId)) ?? ""
    const parameters = {agent}
    const state = useAtomValue(agentDrivesStateForParameters(parameters, artifactId))
    const config = agentDriveConfig(parameters)
    const {names, loading: namesLoading} = useDriveNames([
        ...(state.homeMount ? [state.homeMount] : []),
        ...state.linked.map((drive) => drive.mount),
    ])
    if (!config) {
        const home = state.homeMount
        return {
            rows: home?.slug
                ? [
                      {
                          slug: home.slug,
                          access: "read-write",
                          home: true,
                          mount: home,
                          name: names[home.id] || home.slug,
                          missing: false,
                      },
                  ]
                : [],
            loading: state.isPending || namesLoading,
            legacyHomeSlug: state.isPending || state.isError ? undefined : (home?.slug ?? null),
        }
    }
    const known = !state.isPending && !state.isError
    const rows = config.entries.map((entry): AgentDriveRow => {
        const mount = state.linked.find((drive) => drive.slug === entry.slug)?.mount ?? null
        return {
            ...entry,
            home: entry.slug === config.homeSlug,
            mount,
            name: (mount && names[mount.id]) || entry.slug,
            missing: known && !mount,
        }
    })
    // The home drive first, as the files pane shows it.
    rows.sort((a, b) => Number(b.home) - Number(a.home))
    return {rows, loading: state.isPending || namesLoading, legacyHomeSlug: null}
}

export interface DrivesSectionParams {
    sectionIndicator: SectionIndicatorFor
    revisionId: string | null
    drives: AgentDriveRows
    disabled?: boolean
    /** Opens "Attach a drive": a new drive, or the listed drive `slug`. */
    openAttach: (slug?: string) => void
    removeDrive: (slug: string) => void
    /** A drive the agent's code owns: no change, no remove. */
    isOwnedDrive?: (slug: string) => boolean
}

export const drivesSection = ({
    sectionIndicator,
    revisionId,
    drives,
    disabled,
    openAttach,
    removeDrive,
    isOwnedDrive,
}: DrivesSectionParams): SectionResult => {
    if (!revisionId) return false
    const count = drives.rows.length
    const full = count >= MAX_AGENT_DRIVES
    const attachLabel = tNow("entityUi.agentDrives.attachTitle")
    return {
        key: "drives",
        icon: <HardDrive size={14} />,
        title: tNow("entityUi.agentDrives.drives"),
        summary: count ? tNow("entityUi.modelHarness.attachedCount", {count}) : tNow("common.none"),
        empty: count === 0 && !drives.loading,
        phoneSummary: drives.rows.map((row) => row.name).join(", ") || tNow("common.none"),
        indicator: sectionIndicator("drives"),
        extra: !disabled ? (
            <SectionAddButton
                label={attachLabel}
                tooltip={full ? tNow("entityUi.agentDrives.limitReached") : undefined}
                disabled={full}
                onClick={(event) => {
                    // The button sits in the section header, which toggles on click.
                    event.stopPropagation()
                    openAttach()
                }}
            />
        ) : undefined,
        emptyAction: !disabled ? {label: attachLabel, onClick: () => openAttach()} : undefined,
        phoneAction:
            !disabled && !full
                ? {
                      label: attachLabel,
                      icon: <Plus className="size-3.5" />,
                      onClick: () => openAttach(),
                  }
                : undefined,
        defaultOpen: false,
        content: (
            <DrivesSectionBody
                drives={drives}
                disabled={disabled}
                openAttach={openAttach}
                removeDrive={removeDrive}
                isOwnedDrive={isOwnedDrive}
            />
        ),
    }
}

/** The access of a row as one icon, its word in the tooltip and for a screen reader. */
const AccessIcon = ({label, children}: {label: string; children: ReactNode}) => (
    <SimpleTooltip title={label}>
        <span
            role="img"
            aria-label={label}
            className="mr-1.5 inline-flex text-muted-foreground [&_svg]:size-3.5"
        >
            {children}
        </span>
    </SimpleTooltip>
)

export const DrivesSectionBody = ({
    drives,
    disabled,
    openAttach,
    removeDrive,
    isOwnedDrive,
}: {
    drives: AgentDriveRows
    disabled?: boolean
    openAttach: (slug?: string) => void
    removeDrive: (slug: string) => void
    isOwnedDrive?: (slug: string) => boolean
}) => {
    const t = useT(agentDrivesCatalog)
    const [removing, setRemoving] = useState<string | null>(null)

    if (drives.loading) {
        return (
            <div role="status" aria-busy className="flex flex-col gap-2">
                <ItemRowSkeleton count={Math.max(drives.rows.length, 1)} />
            </div>
        )
    }
    if (drives.rows.length === 0)
        return <SectionEmpty>{t("entityUi.agentDrives.noDrives")}</SectionEmpty>

    return (
        <div className="flex flex-col gap-2">
            {drives.rows.map((row) => {
                // The code creates its own drive at the first run, so it is never "missing".
                const owned = Boolean(isOwnedDrive?.(row.slug))
                const missing = row.missing && !owned
                const path = `${row.home ? AGENT_FILES_DIR : driveDir(row.slug)}/`
                const access = row.home ? (
                    <AccessIcon label={t("entityUi.agentDrives.home")}>
                        <House />
                    </AccessIcon>
                ) : row.access === "read" ? (
                    <AccessIcon label={t("entityUi.agentDrives.readOnly")}>
                        <LockSimple />
                    </AccessIcon>
                ) : (
                    <AccessIcon label={t("entityUi.agentDrives.readWrite")}>
                        <PencilSimple />
                    </AccessIcon>
                )
                return (
                    <div key={row.slug} title={`${row.name}\n${path}`}>
                        <ItemRow
                            descriptor={{
                                name: row.name,
                                monoName: false,
                                description: path,
                                monoDescription: true,
                                mono: "",
                                icon: <HardDrive size={14} />,
                                avatarClassName: "bg-secondary text-muted-foreground",
                                tags: [],
                                typeLabel: "",
                                subtitle: "",
                            }}
                            status={
                                missing
                                    ? {
                                          tone: "invalid",
                                          label: t("entityUi.agentDrives.notAvailable"),
                                      }
                                    : undefined
                            }
                            extra={missing ? undefined : access}
                            disabled={disabled}
                            onEdit={
                                row.home || missing || owned
                                    ? undefined
                                    : () => openAttach(row.slug)
                            }
                            onRemove={row.home || owned ? undefined : () => setRemoving(row.slug)}
                        />
                    </div>
                )
            })}
            <RemoveFromAgentDialog
                open={removing !== null}
                name={drives.rows.find((row) => row.slug === removing)?.name ?? ""}
                body={t("entityUi.agentDrives.removeBody")}
                onConfirm={() => {
                    if (removing) removeDrive(removing)
                    setRemoving(null)
                }}
                onCancel={() => setRemoving(null)}
            />
        </div>
    )
}
