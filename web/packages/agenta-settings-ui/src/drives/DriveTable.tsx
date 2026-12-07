import {useMemo, useState} from "react"

import {driveVisibility, projectMountsQueryAtom} from "@agenta/entities/drive"
import {type Mount} from "@agenta/entities/session"
import {UserAuthorLabel, useIsCurrentUser} from "@agenta/entities/shared"
import {workflowArtifactQueryAtomFamily, workflowMolecule} from "@agenta/entities/workflow"
import {AgentChip} from "@agenta/entity-ui/agent"
import {useDriveNames} from "@agenta/entity-ui/drive"
import {formatLocale, useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import settingsSharedCatalog from "@agenta/i18n/catalogs/settings.shared"
import {getSettingsSidebarIcon} from "@agenta/settings"
import {LoadError} from "@agenta/ui/components/presentational"
import {IconTile, Segmented, SimpleTooltip} from "@agenta/ui/composed"
import {
    formatListDateTime,
    LIST_COLUMN_WIDTH,
    ListTable,
    ListTableNameCell,
    type ListTableColumn,
    type ListTableGroup,
} from "@agenta/ui/list-table"
import {useIsPhone} from "@agenta/ui/phone"
import {Badge, Button, SkeletonBlock} from "@agenta/ui/ui"
import {
    FolderOpen,
    HardDrive,
    LockSimple,
    PencilSimple,
    Plus,
    Trash,
    UsersThree,
} from "@phosphor-icons/react"
import {atom, useAtomValue} from "jotai"

import {SettingsPageActions} from "../SettingsPageShell"
import {ConnectionsToolbar} from "../shared/ConnectionsToolbar"
import {hoverableRow} from "../shared/hoverableRow"
import {SettingsEmpty} from "../shared/SettingsEmpty"
import {SettingsRowMenu} from "../shared/SettingsRowMenu"
import {usePhoneColumns} from "../shared/usePhoneColumns"

type DriveVisibilityFilter = "all" | "private" | "shared"

export interface DriveTableProps {
    /** Open the drive's page; a row click does the same. */
    onOpen: (mount: Mount) => void
    /** Absent without `edit_mounts`: no Create drive button. */
    onCreate?: () => void
    /** Absent without `edit_mounts`: no Edit entry. */
    onEdit?: (mount: Mount) => void
    /** Absent without `edit_mounts`: no Archive entry. */
    onArchive?: (mount: Mount) => void
}

type T = ReturnType<
    typeof useT<[typeof commonCatalog, typeof settingsDrivesCatalog, typeof settingsSharedCatalog]>
>

const columnsFor = (t: T): ListTableColumn[] => [
    {key: "name", label: t("common.name"), width: LIST_COLUMN_WIDTH.primary},
    {key: "used_by", label: t("settings.drives.usedBy"), width: LIST_COLUMN_WIDTH.name},
    {key: "created_by", label: t("settings.drives.createdBy"), width: LIST_COLUMN_WIDTH.secondary},
    {key: "created_at", label: t("common.created"), width: LIST_COLUMN_WIDTH.name},
    {key: "actions", label: t("common.actions"), srOnly: true, width: LIST_COLUMN_WIDTH.actions},
]
const PHONE_KEYS = ["name", "actions"]

interface DriveRow extends Mount {
    key: string
}

/** `shownName` is the name the row shows. */
const matches = (mount: Mount, term: string, shownName: string | undefined) =>
    !term ||
    [mount.name, mount.slug, shownName].some((value) => value?.toLowerCase().includes(term))

const shownFor = (filter: DriveVisibilityFilter, mount: Mount) => {
    if (filter === "all") return true
    const visibility = driveVisibility(mount)
    return filter === "private" ? visibility === "private" : visibility === "project"
}

/** A lock on a private drive; shared is the usual case and shows nothing. */
const PrivateChip = ({mount}: {mount: Mount}) => {
    const t = useT(settingsDrivesCatalog)
    if (driveVisibility(mount) !== "private") return null
    return (
        <Badge icon={<LockSimple />} className="shrink-0">
            {t("settings.drives.private")}
        </Badge>
    )
}

/** The first agent by Mark and name, then "+N" with the other names on hover. */
const UsedBy = ({mount}: {mount: Mount}) => {
    const t = useT(commonCatalog, settingsDrivesCatalog)
    const ids = (mount.used_by ?? []).flatMap((ref) => (ref.id ? [ref.id] : []))
    const key = ids.join(",")
    const namesAtom = useMemo(
        () =>
            atom((get) => {
                const list = key.split(",").filter(Boolean)
                return {
                    names: list.map((id) => get(workflowMolecule.selectors.artifactName(id)) || ""),
                    firstLoading: Boolean(
                        list[0] && get(workflowArtifactQueryAtomFamily(list[0])).isPending,
                    ),
                }
            }),
        [key],
    )
    const {names = [], firstLoading = false} = useAtomValue(namesAtom) ?? {}
    const [first, ...others] = ids
    if (!first) return <span className="text-label text-muted-foreground">{t("common.none")}</span>
    return (
        <span className="flex min-w-0 items-center gap-2 text-label">
            <AgentChip workflowId={first} size={20} />
            {firstLoading ? (
                <SkeletonBlock className="h-3 w-24" />
            ) : (
                <span className="truncate text-foreground" title={names[0] || undefined}>
                    {names[0]}
                </span>
            )}
            {others.length ? (
                <SimpleTooltip title={names.slice(1).filter(Boolean).join(", ") || undefined}>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                        {t("settings.drives.moreAgents", {count: others.length})}
                    </span>
                </SimpleTooltip>
            ) : null}
        </span>
    )
}

/** "You" for the reader's own drives, else the creator's name. */
const CreatedBy = ({userId}: {userId: string | null | undefined}) => {
    const t = useT(commonCatalog)
    const isYou = useIsCurrentUser(userId ?? undefined)
    return (
        <span className="truncate text-label text-muted-foreground">
            {isYou ? t("common.you") : <UserAuthorLabel userId={userId} fallback="—" />}
        </span>
    )
}

/** Settings → Drives: the project's drives, with who uses them; Visibility narrows. */
export const DriveTable = ({onOpen, onCreate, onEdit, onArchive}: DriveTableProps) => {
    const t = useT(commonCatalog, settingsDrivesCatalog, settingsSharedCatalog)
    const phone = useIsPhone()
    const query = useAtomValue(projectMountsQueryAtom)
    // The names on screen, so a search finds an agent's drive by its agent's name.
    const {names, loading: namesLoading} = useDriveNames(query.data ?? [])
    const [search, setSearch] = useState("")
    const [filter, setFilter] = useState<DriveVisibilityFilter>("all")
    const {columns, shows, wide} = usePhoneColumns(
        useMemo(() => columnsFor(t), [t]),
        PHONE_KEYS,
    )

    const term = search.trim().toLowerCase()
    const groups = useMemo<ListTableGroup<DriveRow>[]>(() => {
        const rows = (query.data ?? [])
            .filter((mount) => shownFor(filter, mount) && matches(mount, term, names[mount.id]))
            .map((mount) => ({...mount, key: mount.id}))
        // Shared drives first: an agent's own drive is one of many and buries them.
        return [
            {
                key: "shared",
                label: t("settings.drives.sharedDrives"),
                rows: rows.filter((row) => !row.agent_id),
            },
            {
                key: "agent",
                label: t("settings.drives.agentDrives"),
                rows: rows.filter((row) => Boolean(row.agent_id)),
            },
        ].filter((group) => group.rows.length > 0)
    }, [query.data, filter, term, t, names])

    const create = onCreate ? (
        <Button disabled={query.isPending} onClick={onCreate}>
            <Plus size={14} />
            {t("settings.drives.createDrive")}
        </Button>
    ) : null

    const icon = getSettingsSidebarIcon("drives")
    const empty =
        term || filter !== "all" ? (
            <SettingsEmpty
                compact
                icon={icon}
                title={t("settings.shared.noMatchTitle")}
                description={t("settings.shared.noMatchSearchBody")}
                action={
                    <Button
                        variant="outline"
                        onClick={() => {
                            setSearch("")
                            setFilter("all")
                        }}
                    >
                        {t("common.clearSearch")}
                    </Button>
                }
            />
        ) : (
            <SettingsEmpty
                compact
                icon={icon}
                title={t("settings.drives.emptyTitle")}
                description={t("settings.drives.emptyBody")}
                action={create}
            />
        )

    const segment = (
        <Segmented
            aria-label={t("settings.drives.visibility")}
            size={phone ? "sm" : "default"}
            block={phone}
            value={filter}
            onChange={(next) => setFilter(next as DriveVisibilityFilter)}
            options={[
                {value: "all", label: t("settings.drives.all")},
                {
                    value: "private",
                    // The word in its own span: a bare text node reads as an icon-only option.
                    label: <span>{t("settings.drives.private")}</span>,
                    icon: <LockSimple size={14} />,
                },
                {
                    value: "shared",
                    label: <span>{t("settings.drives.shared")}</span>,
                    icon: <UsersThree size={14} />,
                },
            ]}
        />
    )

    return (
        <>
            <SettingsPageActions>{create}</SettingsPageActions>
            <ConnectionsToolbar
                search={search}
                onSearchChange={setSearch}
                searchPlaceholder={t("settings.drives.searchDrives")}
                segment={segment}
            />
            {query.isError ? (
                <LoadError
                    framed
                    title={t("settings.drives.loadFailed")}
                    onRetry={() => void query.refetch()}
                />
            ) : (
                <ListTable<DriveRow>
                    columns={columns}
                    groups={groups}
                    wrapRow={hoverableRow}
                    rowKey={(record) => record.key}
                    minWidth={0}
                    showGroupCount
                    onOpenRow={onOpen}
                    // Rows wait for agents' names, so an agent's drive does not show its stored name first.
                    loading={query.isPending || namesLoading}
                    // A phone shows one column: a lone header there says nothing.
                    hideHeader={!wide}
                    skeleton={{mark: true}}
                    empty={empty}
                    renderRow={(record) => (
                        <>
                            <ListTableNameCell
                                mark={
                                    <IconTile size={32} tone="neutral" aria-hidden="true">
                                        <HardDrive />
                                    </IconTile>
                                }
                                title={names[record.id] ?? record.name ?? ""}
                                meta={
                                    record.description ||
                                    (record.agent_id ? t("settings.drives.agentFiles") : undefined)
                                }
                                badge={<PrivateChip mount={record} />}
                            />
                            {shows("used_by") ? <UsedBy mount={record} /> : null}
                            {shows("created_by") ? (
                                <CreatedBy userId={record.created_by_id} />
                            ) : null}
                            {shows("created_at") ? (
                                <span className="truncate text-label tabular-nums text-muted-foreground">
                                    {formatListDateTime(record.created_at, formatLocale())}
                                </span>
                            ) : null}
                            <SettingsRowMenu
                                label={t("settings.drives.driveActions")}
                                items={[
                                    {
                                        key: "open",
                                        label: t("common.open"),
                                        icon: <FolderOpen size={14} />,
                                        onClick: () => onOpen(record),
                                    },
                                    {
                                        key: "edit",
                                        label: t("common.edit"),
                                        icon: <PencilSimple size={14} />,
                                        // An agent's drive shows its agent's name: a rename would not show.
                                        hidden: !onEdit || Boolean(record.agent_id),
                                        onClick: () => onEdit?.(record),
                                    },
                                    {type: "divider"},
                                    {
                                        key: "archive",
                                        label: t("common.archive"),
                                        icon: <Trash size={14} />,
                                        danger: true,
                                        // An agent's own drive: archiving it breaks the agent.
                                        hidden: !onArchive || Boolean(record.agent_id),
                                        onClick: () => onArchive?.(record),
                                    },
                                ]}
                            />
                        </>
                    )}
                />
            )}
        </>
    )
}
