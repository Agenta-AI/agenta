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
import agentDrivesCatalog from "@agenta/i18n/catalogs/entityUi.agentDrives"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import {ChoiceSwitch} from "@agenta/ui/composed"
import {
    Badge,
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
import {useViewForm, useViewTitle, type ViewProps} from "@agenta/ui/view-stack"
import {LockSimple, Plus} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {DriveFormDialog} from "../../../../drive/DriveFormDialog"
import {useDriveNames} from "../../../../drive/useDriveNames"
import {useAgentConfigScope} from "../agentConfigScope"
import {useAgentDriveRows} from "../sections/DrivesSection"
import {useAgentConfigWriter} from "../useAgentConfigWriter"

import type {DriveAttachViewParams} from "./driveAttachView"
import {RemovedItemState} from "./RemovedItemState"
import {RemoveFromAgentDialog} from "./RemoveFromAgentDialog"
import {RemoveFromAgentFooter} from "./RemoveFromAgentFooter"

const DRIVE_FIELD_ID = "agent-drive-attach-drive"
/** The select's "Create new drive" entry; never a slug (slugs have no underscore). */
const NEW_DRIVE = "__new_drive__"

/** A lock for a private drive; a shared drive, the usual case, shows nothing. */
const PrivateChip = ({mount}: {mount: Mount}) => {
    const t = useT(settingsDrivesCatalog)
    if (driveVisibility(mount) !== "private") return null
    return (
        <Badge icon={<LockSimple />} className="shrink-0">
            {t("settings.drives.private")}
        </Badge>
    )
}

/**
 * Attach a drive, or change the access of a listed one (its row opened the view). The list offers
 * the project's drives the agent does not list yet; a shared agent cannot use a private drive, so
 * it sees shared drives only.
 */
const DriveAttachViewBody = ({params, target, nav}: ViewProps<DriveAttachViewParams>) => {
    const t = useT(agentDrivesCatalog, settingsDrivesCatalog)
    const writer = useAgentConfigWriter(target.kind === "agent_draft" ? target.revisionId : "")
    const {permissions} = useDrillInUI()
    const isOwnedDrive = useAgentConfigScope()?.isOwnedDrive
    const drives = useAgentDriveRows(writer.agent, writer.revisionId)
    const editing = params.slug
        ? drives.rows.find((row) => row.slug === params.slug && !row.home)
        : undefined
    const artifactId = useAtomValue(workflowMolecule.selectors.workflowId(writer.revisionId)) ?? ""
    const sharing = useAtomValue(agentSharingQueryAtomFamily(artifactId))
    const agentPrivate = sharing.data?.sharing.policy.visibility === "private"
    const projectMounts = useAtomValue(projectMountsQueryAtom)
    const canCreate = Boolean(permissions?.canEditMounts) && !writer.readOnly && !params.slug

    const [picked, setPicked] = useState("")
    const [pickedAccess, setPickedAccess] = useState<DriveAccess | null>(null)
    const [creating, setCreating] = useState(false)
    const [confirming, setConfirming] = useState(false)
    const slug = params.slug ?? picked
    const access = pickedAccess ?? editing?.access ?? "read"
    const mounts = projectMounts.data ?? []
    const {names, loading: namesLoading} = useDriveNames(mounts)
    // A listed drive's title waits for its name, so the stored name does not flash first.
    useViewTitle(
        params.slug
            ? editing && !drives.loading
                ? editing.name
                : ""
            : t("entityUi.agentDrives.attachTitle"),
    )

    const listed = new Set(drives.rows.map((row) => row.slug))
    const options = params.slug
        ? mounts.filter((mount) => mount.slug === params.slug)
        : mounts.filter(
              (mount) =>
                  mount.slug &&
                  !listed.has(mount.slug) &&
                  // A slug the agent's code reserves cannot be attached; the server refuses it.
                  !isOwnedDrive?.(mount.slug) &&
                  (agentPrivate || driveVisibility(mount) !== "private"),
          )
    // Shared drives first: they are what an agent attaches; other agents' own drives come after.
    const optionGroups = [
        {
            key: "shared",
            label: t("settings.drives.sharedDrives"),
            mounts: options.filter((mount) => !mount.agent_id),
        },
        {
            key: "agent",
            label: t("settings.drives.agentDrives"),
            mounts: options.filter((mount) => Boolean(mount.agent_id)),
        },
    ].filter((group) => group.mounts.length > 0)
    const full = drives.rows.length >= MAX_AGENT_DRIVES
    // Without a known legacy home, the first attach would write a list that drops it.
    const homeKnown = drives.legacyHomeSlug !== undefined

    useViewForm({
        dirty: editing ? access !== editing.access : Boolean(picked),
        valid: !writer.readOnly && (editing ? true : Boolean(picked) && !full && homeKnown),
        saveWhenClean: editing ? true : undefined,
        leaveDescription: t("entityUi.agentDrives.attachLeaveDescription"),
        saveLabel: editing ? undefined : t("entityUi.agentDrives.attach"),
        save: async () => {
            writer.update((agent) =>
                editing
                    ? setAgentDriveAccess(agent, editing.slug, access)
                    : attachAgentDrive(
                          agent,
                          {slug: picked, access},
                          drives.legacyHomeSlug ?? null,
                      ),
            )
            return true
        },
    })

    if (params.slug && !editing && !drives.loading) {
        return (
            <RemovedItemState
                message={t("entityUi.agentDrives.removedState")}
                onBack={() => void nav.back()}
            />
        )
    }

    return (
        <div className="flex flex-col gap-3 px-4 py-3">
            <Field label={t("entityUi.agentDrives.drive")} htmlFor={DRIVE_FIELD_ID}>
                {projectMounts.isPending || namesLoading ? (
                    <SkeletonBlock
                        role="status"
                        aria-busy
                        className="h-control w-full rounded-control"
                    />
                ) : (
                    <Select
                        value={slug}
                        onValueChange={(value) => {
                            if (value === NEW_DRIVE) setCreating(true)
                            else setPicked(value)
                        }}
                        disabled={Boolean(params.slug) || writer.readOnly}
                    >
                        <SelectTrigger
                            id={DRIVE_FIELD_ID}
                            size="compact"
                            className="[&>span:first-child]:flex [&>span:first-child]:min-w-0 [&>span:first-child]:flex-1 [&>span:first-child]:items-center [&>span:first-child]:gap-2"
                        >
                            <SelectValue placeholder={t("entityUi.agentDrives.selectDrive")} />
                        </SelectTrigger>
                        <SelectContent>
                            {/* First, so a long list of agent drives does not bury it. */}
                            {canCreate ? (
                                <>
                                    <SelectItem
                                        value={NEW_DRIVE}
                                        className="[&>span:first-child]:flex [&>span:first-child]:items-center [&>span:first-child]:gap-2"
                                    >
                                        <Plus
                                            size={14}
                                            aria-hidden
                                            className="shrink-0 text-muted-foreground"
                                        />
                                        <span>{t("entityUi.agentDrives.createNewDrive")}</span>
                                    </SelectItem>
                                    {options.length > 0 ? <SelectSeparator /> : null}
                                </>
                            ) : null}
                            {optionGroups.map((group, index) => (
                                <SelectGroup key={group.key}>
                                    {index > 0 ? <SelectSeparator /> : null}
                                    {/* Editing shows the one listed drive: a heading says nothing. */}
                                    {params.slug ? null : <SelectLabel>{group.label}</SelectLabel>}
                                    {group.mounts.map((mount) => (
                                        <SelectItem
                                            key={mount.id}
                                            value={mount.slug ?? ""}
                                            className="[&>span:first-child]:flex [&>span:first-child]:items-center [&>span:first-child]:gap-2"
                                        >
                                            <span className="min-w-0 truncate">
                                                {names[mount.id]}
                                            </span>
                                            <span className="ml-auto flex">
                                                <PrivateChip mount={mount} />
                                            </span>
                                        </SelectItem>
                                    ))}
                                </SelectGroup>
                            ))}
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

            {editing && !writer.readOnly ? (
                <RemoveFromAgentFooter onClick={() => setConfirming(true)} />
            ) : null}
            <RemoveFromAgentDialog
                open={confirming}
                name={editing?.name ?? ""}
                body={t("entityUi.agentDrives.removeBody")}
                onConfirm={() => {
                    setConfirming(false)
                    if (editing) writer.update((agent) => removeAgentDrive(agent, editing.slug))
                    // The form belongs to the drive that is gone: leave without asking.
                    nav.cancel()
                }}
                onCancel={() => setConfirming(false)}
            />
            {creating ? (
                <DriveFormDialog
                    onSaved={(mount) => {
                        if (mount.slug) setPicked(mount.slug)
                    }}
                    onClosed={() => setCreating(false)}
                />
            ) : null}
        </div>
    )
}

export default DriveAttachViewBody
