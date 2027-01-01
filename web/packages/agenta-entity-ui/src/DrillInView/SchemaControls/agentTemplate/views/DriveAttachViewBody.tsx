import {useState} from "react"

import {useDrillInUI} from "@agenta/editor/drill-in"
import {
    attachAgentDrive,
    driveVisibility,
    MAX_AGENT_DRIVES,
    projectMountsQueryAtom,
    removeAgentDrive,
    setAgentDriveAccess,
    type DriveAccess,
} from "@agenta/entities/drive"
import type {Mount} from "@agenta/entities/session"
import {agentSharingQueryAtomFamily} from "@agenta/entities/sharing"
import {workflowMolecule} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import agentDrivesCatalog from "@agenta/i18n/catalogs/entityUi.agentDrives"
import integrationViewsCatalog from "@agenta/i18n/catalogs/entityUi.integrationViews"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import {firstReadFailed} from "@agenta/shared/utils"
import {ChoiceSwitch, LoadErrorBanner, ScopeChip} from "@agenta/ui/composed"
import {RobotIcon as Robot, TrashIcon as Trash} from "@agenta/ui/icons"
import {PaneBody, PaneConfirmDialog, usePaneFeatures} from "@agenta/ui/pane"
import {
    Field,
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {useViewForm, useViewHeader, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {HardDrive, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {AgentGlyph} from "../../../../agent/agentIcon"
import {DriveFormDialog} from "../../../../drive/DriveFormDialog"
import {useDriveNames} from "../../../../drive/useDriveNames"
import {useAgentDriveRows} from "../sections/DrivesSection"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {DriveAttachViewParams} from "./driveAttachView"
import {RemovedItemState} from "./RemovedItemState"

const DRIVE_FIELD_ID = "agent-drive-attach-drive"
/** The select's "Create new volume" entry; never a slug (slugs have no underscore). */
const NEW_DRIVE = "__new_drive__"
const ITEM_CLASS =
    "[&>span:first-child]:flex [&>span:first-child]:min-w-0 [&>span:first-child]:items-center [&>span:first-child]:gap-2"
const GLYPH = {size: 14, "aria-hidden": true, className: "shrink-0 text-muted-foreground"} as const

const isPrivate = (mount: Mount) => driveVisibility(mount) === "private"

/**
 * Attach a volume, or change the access of a listed one (its row opened the view). The list offers
 * the project's volumes the agent does not list yet; a shared agent cannot use a private one, so
 * it sees shared volumes only.
 */
const DriveAttachViewBody = ({params, target, nav}: ViewProps<DriveAttachViewParams>) => {
    const t = useT(
        agentDrivesCatalog,
        settingsDrivesCatalog,
        commonCatalog,
        integrationViewsCatalog,
    )
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {permissions} = useDrillInUI()
    const {scopeChip} = usePaneFeatures()
    const drives = useAgentDriveRows(writer.agent, writer.revisionId)
    const editing = params.slug
        ? drives.rows.find((row) => row.slug === params.slug && !row.home)
        : undefined
    const removed = Boolean(params.slug) && !editing && !drives.loading
    const artifactId = useAtomValue(workflowMolecule.selectors.workflowId(writer.revisionId)) ?? ""
    const sharing = useAtomValue(agentSharingQueryAtomFamily(artifactId))
    const agentPrivate = sharing.data?.sharing.policy.visibility === "private"
    const projectMounts = useAtomValue(projectMountsQueryAtom)
    const canCreate = Boolean(permissions?.canEditMounts) && !writer.readOnly

    // The name comes along: a volume made here is picked before the project's list has it.
    const [picked, setPicked] = useState<{slug: string; name: string} | null>(null)
    const [pickedAccess, setPickedAccess] = useState<DriveAccess | null>(null)
    const [creating, setCreating] = useState(false)
    const [removing, setRemoving] = useState(false)
    const access = pickedAccess ?? editing?.access ?? "read"
    const mounts = projectMounts.data ?? []
    const mountsFailed = !params.slug && firstReadFailed(projectMounts)
    const {names, loading: namesLoading} = useDriveNames(mounts)
    const shown = params.slug ? editing : picked
    const loading = params.slug ? drives.loading : projectMounts.isPending || namesLoading

    // A listed volume's title waits for its name, so the stored name does not flash first.
    useViewTitle(
        !params.slug
            ? t("entityUi.agentDrives.attachTitle")
            : drives.loading
              ? null
              : (editing?.name ?? params.slug),
    )
    useViewHeader({
        menu:
            editing && !writer.readOnly
                ? [
                      {
                          key: "remove",
                          label: t("entityUi.integrationViews.removeFromAgent"),
                          icon: <Trash />,
                          tone: "destructive",
                          onSelect: () => setRemoving(true),
                      },
                  ]
                : undefined,
    })

    const listed = new Set(drives.rows.map((row) => row.slug))
    const options = mounts.flatMap((mount) =>
        mount.slug && !listed.has(mount.slug) && (agentPrivate || !isPrivate(mount))
            ? [{mount, slug: mount.slug}]
            : [],
    )
    // Project volumes first: they are what an agent attaches; other agents' own come after.
    const optionGroups = [
        {
            key: "project",
            label: t("entityUi.agentDrives.projectDrives"),
            options: options.filter(({mount}) => !mount.agent_id),
        },
        {
            key: "agent",
            label: t("settings.drives.agentDrives"),
            options: options.filter(({mount}) => Boolean(mount.agent_id)),
        },
    ].filter((group) => group.options.length > 0)

    const full = drives.rows.length >= MAX_AGENT_DRIVES
    // Without a known legacy home, the first attach would write a list that drops it.
    const homeUnknown = drives.legacyHomeSlug === undefined
    const dirty = editing ? access !== editing.access : Boolean(picked)
    const blockedReason = full
        ? t("entityUi.agentDrives.limitReached")
        : homeUnknown && !drives.loading
          ? t("entityUi.agentDrives.homeUnknown")
          : undefined

    const missingPick = picked && !homeUnknown ? null : t("entityUi.agentDrives.selectDrive")
    const listProblem = mountsFailed ? t("settings.drives.loadFailed") : missingPick
    useViewForm({
        dirty,
        blocked: params.slug ? null : (blockedReason ?? listProblem),
        leaveDescription: params.slug
            ? undefined
            : t("entityUi.agentDrives.attachLeaveDescription"),
        saveLabel: params.slug ? undefined : t("entityUi.agentDrives.attach"),
        actionRow: removed || writer.readOnly ? false : undefined,
        save: async () =>
            writer.save((agent) => {
                if (editing) return setAgentDriveAccess(agent, editing.slug, access)
                if (!picked) return agent
                return attachAgentDrive(
                    agent,
                    {slug: picked.slug, access},
                    drives.legacyHomeSlug ?? null,
                )
            }),
    })

    if (removed)
        return (
            <RemovedItemState
                icon={<HardDrive />}
                message={t("entityUi.agentDrives.removedState")}
                onBack={() => void nav.back()}
            />
        )

    const pick = (value: string) => {
        if (value === NEW_DRIVE) {
            setCreating(true)
            return
        }
        const option = options.find(({slug}) => slug === value)
        if (option) setPicked({slug: option.slug, name: names[option.mount.id] || option.slug})
    }

    if (mountsFailed)
        return (
            <PaneBody>
                <LoadErrorBanner
                    text={t("settings.drives.loadFailed")}
                    onRetry={() => void projectMounts.refetch()}
                    retrying={projectMounts.isFetching}
                />
            </PaneBody>
        )

    return (
        <PaneBody>
            <Field label={t("entityUi.agentDrives.drive")} htmlFor={DRIVE_FIELD_ID}>
                {loading ? (
                    <SkeletonBlock
                        role="status"
                        aria-busy
                        aria-label={t("common.loading")}
                        shape="soft"
                        className="h-control w-full in-data-[part-size=phone]:h-[var(--phone-field)]"
                    />
                ) : (
                    <Select
                        value={shown?.slug ?? ""}
                        onValueChange={pick}
                        disabled={Boolean(params.slug) || writer.readOnly}
                    >
                        <SelectTrigger id={DRIVE_FIELD_ID}>
                            <SelectValue placeholder={t("entityUi.agentDrives.selectDrive")}>
                                {shown ? (
                                    <span className="flex min-w-0 items-center gap-2">
                                        <HardDrive {...GLYPH} />
                                        <span className="min-w-0 truncate">{shown.name}</span>
                                    </span>
                                ) : undefined}
                            </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            {optionGroups.map((group, index) => (
                                <SelectGroup key={group.key}>
                                    {index > 0 ? <SelectSeparator /> : null}
                                    <SelectLabel>{group.label}</SelectLabel>
                                    {group.options.map(({mount, slug}) => (
                                        <SelectItem
                                            key={mount.id}
                                            value={slug}
                                            className={ITEM_CLASS}
                                        >
                                            {mount.agent_id ? (
                                                <AgentGlyph
                                                    workflowId={mount.agent_id}
                                                    size={12}
                                                    bare={false}
                                                    fallback={<Robot size={12} />}
                                                    className="size-5 shrink-0 justify-center rounded-sm"
                                                />
                                            ) : (
                                                <HardDrive {...GLYPH} />
                                            )}
                                            <span className="min-w-0 truncate">
                                                {names[mount.id] || slug}
                                            </span>
                                            {isPrivate(mount) && scopeChip ? (
                                                <ScopeChip value="me" />
                                            ) : null}
                                        </SelectItem>
                                    ))}
                                </SelectGroup>
                            ))}
                            {canCreate ? (
                                <>
                                    {options.length > 0 ? <SelectSeparator /> : null}
                                    <SelectItem value={NEW_DRIVE} className={ITEM_CLASS}>
                                        <Plus {...GLYPH} />
                                        <span>{t("entityUi.agentDrives.createNewDrive")}</span>
                                    </SelectItem>
                                </>
                            ) : options.length === 0 ? (
                                <div className="flex flex-col items-center gap-1 px-3 py-4 text-center text-label">
                                    <span className="font-medium text-foreground">
                                        {t("entityUi.agentDrives.noDrivesYet")}
                                    </span>
                                    <span className="text-muted-foreground">
                                        {t("entityUi.agentDrives.askAdmin")}
                                    </span>
                                </div>
                            ) : null}
                        </SelectContent>
                    </Select>
                )}
            </Field>

            <Field label={t("entityUi.agentDrives.access")}>
                <ChoiceSwitch<DriveAccess>
                    value={access}
                    choices={[
                        {
                            value: "read",
                            label: t("entityUi.agentDrives.readOnly"),
                            note: t("entityUi.agentDrives.readOnlyNote"),
                        },
                        {
                            value: "read-write",
                            label: t("entityUi.agentDrives.readWrite"),
                            note: t("entityUi.agentDrives.readWriteNote"),
                        },
                    ]}
                    onChange={setPickedAccess}
                    disabled={writer.readOnly}
                    aria-label={t("entityUi.agentDrives.access")}
                />
            </Field>

            <PaneConfirmDialog
                open={removing}
                onOpenChange={setRemoving}
                title={t("entityUi.integrationViews.removeTitle", {name: editing?.name ?? ""})}
                description={t("entityUi.agentDrives.removeBody")}
                confirmLabel={t("common.remove")}
                tone="destructive"
                onConfirm={() => {
                    if (editing) writer.update((agent) => removeAgentDrive(agent, editing.slug))
                    // The form belongs to the volume that is gone: leave without asking.
                    nav.cancel()
                }}
            />
            {creating ? (
                <DriveFormDialog
                    onSaved={(mount) => {
                        if (mount.slug)
                            setPicked({slug: mount.slug, name: mount.name || mount.slug})
                    }}
                    onClosed={() => setCreating(false)}
                />
            ) : null}
        </PaneBody>
    )
}

export default DriveAttachViewBody
