import {useCallback, useMemo, useState} from "react"

import {driveMountsQueryFamily, useDriveDirtyGuard, useMountDrive} from "@agenta/entities/drive"
import {sessionMountsQueryFamily} from "@agenta/entities/session"
import {DriveExplorerFallback, type DriveLinkItem} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import {
    DRIVE_QUERY_PARAM,
    formatDriveParam,
    parseDriveParam,
    readQueryParam,
    replaceQueryParam,
    SESSION_QUERY_PARAM,
} from "@agenta/shared/utils"
import {LoadError} from "@agenta/ui/components/presentational"
import {PaneLayoutProvider, type PaneLayout} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import {drivesUrl} from "@/lib/context"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {useProjectPermission} from "../context/useProjectPermission"
import {PageBackBar} from "../page-layout/PageBackBar"
import {PageLayout} from "../page-layout/PageLayout"

import {DriveUnavailable} from "./states/DriveUnavailable"

// The tree and its renderers load with the page body, not with the route.
const DriveExplorer = dynamic(
    () => import("@agenta/entity-ui/drive").then((m) => m.DriveExplorer),
    {ssr: false, loading: () => <DriveExplorerFallback />},
)

const PAGE: PaneLayout = {kind: "page"}
const PHONE: PaneLayout = {kind: "phone"}

const driveParam = ({path, isFolder}: DriveLinkItem) => formatDriveParam({path, folder: isFolder})

/**
 * One drive in the file viewer, as a page under Settings > Drives. The selection is mirrored in
 * `?drive=`: read once when the page opens, written on each selection. A session's drive also
 * carries `?session_id=`, which the mounts lookup needs to find it.
 */
export const DrivePageScreen = ({
    workspaceId,
    projectId,
    driveSlug,
}: {
    workspaceId: string
    projectId: string
    driveSlug: string
}) => {
    const t = useT(navigationCatalog, settingsDrivesCatalog)
    useBindProjectContext(projectId)
    useDriveDirtyGuard()
    const router = useRouter()
    const phone = useIsPhone()
    const canEdit = useProjectPermission(projectId, "edit_mounts")
    const drivesHref = drivesUrl({workspaceId, projectId})

    // A session's drive is listed only with its session, so its link names the session too.
    const sessionId = router.query[SESSION_QUERY_PARAM]
    const query = useAtomValue(
        typeof sessionId === "string" && sessionId
            ? sessionMountsQueryFamily(sessionId)
            : driveMountsQueryFamily(driveSlug),
    )
    const mount = query.data?.find((item) => item.slug === driveSlug) ?? null
    const drive = useMountDrive(mount)

    // The link the page opened with; later selections only write it.
    const [initial] = useState(() => parseDriveParam(readQueryParam(DRIVE_QUERY_PARAM)))
    const onSelectionChange = useCallback(
        (item: DriveLinkItem) => replaceQueryParam(DRIVE_QUERY_PARAM, driveParam(item)),
        [],
    )
    const drivesLabel = t("navigation.settings.drives")
    const rootLabel = mount?.name || driveSlug
    const parent = useMemo(
        () => ({label: drivesLabel, onOpen: () => void router.push(drivesHref)}),
        [router, drivesHref, drivesLabel],
    )

    // The lookup throws on a failed request, so a spent retry is `isError` with no data; a lookup
    // that kept an earlier answer still shows the drive.
    const lookupFailed = !query.isPending && !query.data && (query.isError || query.data === null)
    const backBar = <PageBackBar back={{label: drivesLabel, href: drivesHref}} />
    // The explorer's own bar goes back to the drives; the other bodies have none.
    let header
    let body
    if (query.isPending) {
        body = <DriveExplorerFallback onBack={parent.onOpen} />
    } else if (lookupFailed) {
        header = backBar
        body = (
            <LoadError
                framed
                title={t("settings.drives.loadFailed")}
                onRetry={() => void query.refetch()}
            />
        )
    } else if (!mount) {
        header = backBar
        body = <DriveUnavailable drivesHref={drivesHref} />
    } else {
        body = (
            <DriveExplorer
                drive={drive}
                scope="app"
                initialPath={initial?.path ?? null}
                folderHint={initial?.folder ? initial.path : null}
                onSelectionChange={onSelectionChange}
                parent={parent}
                rootLabel={rootLabel}
                readOnly={!canEdit}
            />
        )
    }

    return (
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            title={rootLabel}
            screen={{header}}
        >
            <PaneLayoutProvider layout={phone ? PHONE : PAGE}>{body}</PaneLayoutProvider>
        </PageLayout>
    )
}
