/**
 * Volumes: the drives the agent lists (`drives`, with `home_drive`). A row opens the volume to
 * change its access; the bin asks first. Every change edits the draft. The home drive has no remove
 * and does not open: it stays read and write.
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
import configItemsCatalog from "@agenta/i18n/catalogs/entityUi.configItems"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import {
    Banner,
    EmptyRow,
    IconTile,
    ListRow,
    RowBadgeView,
    type ListRowAction,
    type ListRowEnd,
} from "@agenta/ui/composed"
import {TrashIcon as Trash} from "@agenta/ui/icons"
import {PaneConfirmDialog} from "@agenta/ui/pane"
import {HardDrive} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useDriveNames} from "../../../../drive/useDriveNames"
import {usePhoneSections} from "../phoneSections"

import {loadingRows} from "./loadingRows"
import type {SectionResult} from "./types"

const tNow = createT(commonCatalog, agentDrivesCatalog, settingsDrivesCatalog)
const DOCS_HREF = "https://docs.agenta.ai/reference/agents/files-and-attachments"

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
    /** The home drive of a legacy configuration did not load, so the rows are unknown. */
    failure: {retrying: boolean; onRetry: () => void} | null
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
            failure:
                state.isError && !home
                    ? {retrying: state.isFetching, onRetry: state.refetch}
                    : null,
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
    return {rows, loading: state.isPending || namesLoading, legacyHomeSlug: null, failure: null}
}

export interface DrivesSectionParams {
    revisionId: string | null
    drives: AgentDriveRows
    disabled?: boolean
    /** Opens "Attach a volume": a new volume, or the listed one `slug`. */
    openAttach: (slug?: string) => void
    removeDrive: (slug: string) => void
    onPhone: boolean
}

export const drivesSection = ({
    revisionId,
    drives,
    disabled = false,
    openAttach,
    removeDrive,
    onPhone,
}: DrivesSectionParams): SectionResult => {
    if (!revisionId) return false
    const full = drives.rows.length >= MAX_AGENT_DRIVES
    return {
        key: "drives",
        icon: <HardDrive />,
        title: tNow("entityUi.agentDrives.drives"),
        phoneSummary: drives.rows.map((row) => row.name).join(", ") || tNow("common.none"),
        // A phone hides its button at the limit; the desktop says why the "+" is off.
        add:
            disabled || (full && onPhone)
                ? undefined
                : {
                      kind: "action",
                      label: tNow("entityUi.agentDrives.attachTitle"),
                      disabledReason: full ? tNow("entityUi.agentDrives.limitReached") : undefined,
                      onSelect: () => openAttach(),
                  },
        lines: onPhone ? 2 : 1,
        foldKey: drives.loading ? "loading" : "volumes",
        content: driveRows({drives, disabled, openAttach, removeDrive}),
    }
}

type DriveRowsParams = Pick<DrivesSectionParams, "drives" | "openAttach" | "removeDrive"> & {
    disabled: boolean
}

const driveRows = ({drives, ...rest}: DriveRowsParams): ReactNode => {
    if (drives.loading) return loadingRows(Math.max(drives.rows.length, 1), tNow("common.loading"))
    if (drives.failure)
        return [
            <Banner
                key="failed"
                tone="destructive"
                actions={[
                    {
                        label: tNow("common.retry"),
                        busy: drives.failure.retrying,
                        onSelect: drives.failure.onRetry,
                    },
                ]}
            >
                {tNow("settings.drives.loadFailed")}
            </Banner>,
        ]
    if (drives.rows.length === 0)
        return [
            <EmptyRow key="empty" icon={<HardDrive />} docsHref={DOCS_HREF}>
                {tNow("entityUi.agentDrives.empty")}
            </EmptyRow>,
        ]
    return drives.rows.map((row) => <DriveRow key={row.slug} row={row} {...rest} />)
}

const DriveRow = ({
    row: {slug, name, home, access, missing},
    disabled,
    openAttach,
    removeDrive,
}: Omit<DriveRowsParams, "drives"> & {row: AgentDriveRow}) => {
    const t = useT(agentDrivesCatalog, configItemsCatalog, integrationViewsCatalog, commonCatalog)
    const onPhone = usePhoneSections() !== null
    const [removing, setRemoving] = useState(false)
    const path = `${home ? AGENT_FILES_DIR : driveDir(slug)}/`
    const accessWord =
        access === "read" ? t("entityUi.agentDrives.readOnly") : t("entityUi.agentDrives.readWrite")
    const remove: ListRowAction | undefined =
        disabled || home || onPhone
            ? undefined
            : {
                  key: "remove",
                  label: t("entityUi.configItems.removeName", {name}),
                  icon: <Trash />,
                  onSelect: () => setRemoving(true),
              }
    const end: ListRowEnd | undefined = missing
        ? {
              kind: "badge",
              badge: {
                  kind: "status",
                  tone: "destructive",
                  label: t("entityUi.agentDrives.notAvailable"),
              },
          }
        : {kind: "value", text: onPhone ? accessWord : path}
    // A volume that is not available opens on a phone, where its menu has the remove.
    const opens = !disabled && !home && (!missing || onPhone)
    return (
        <>
            <ListRow
                mark={
                    <IconTile>
                        <HardDrive />
                    </IconTile>
                }
                title={name}
                titleChip={
                    onPhone && home ? (
                        <RowBadgeView
                            badge={{
                                kind: "status",
                                tone: "default",
                                label: t("entityUi.agentDrives.home"),
                            }}
                        />
                    ) : undefined
                }
                meta={onPhone ? <span className="font-mono">{path}</span> : undefined}
                tooltip={
                    <>
                        <span className="font-mono">{path}</span>
                        {` · ${home ? t("entityUi.agentDrives.home") : accessWord}`}
                    </>
                }
                end={end}
                actions={remove && [remove]}
                onOpen={opens ? () => openAttach(slug) : undefined}
            />
            <PaneConfirmDialog
                open={removing}
                onOpenChange={setRemoving}
                title={t("entityUi.integrationViews.removeTitle", {name})}
                description={t("entityUi.agentDrives.removeBody")}
                confirmLabel={t("common.remove")}
                tone="destructive"
                onConfirm={() => removeDrive(slug)}
            />
        </>
    )
}
