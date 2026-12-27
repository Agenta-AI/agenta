import {useCallback, useMemo, useState} from "react"

import {driveMountsQueryFamily, useMountDrive} from "@agenta/entities/drive"
import {sessionMountsQueryFamily} from "@agenta/entities/session"
import {
    DriveExplorerSkeleton,
    DriveLinkContext,
    type DriveLinkItem,
    type DriveLinks,
    useCopyText,
} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import chatMobileSessionsCatalog from "@agenta/i18n/catalogs/chat.mobileSessions"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import settingsDrivesCatalog from "@agenta/i18n/catalogs/settings.drives"
import {
    DRIVE_QUERY_PARAM,
    formatDriveParam,
    parseDriveParam,
    readQueryParam,
    replaceQueryParam,
    SESSION_QUERY_PARAM,
    shareUrlWithQueryParam,
} from "@agenta/shared/utils"
import {LoadError} from "@agenta/ui/components/presentational"
import {useIsPhone} from "@agenta/ui/phone"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import {drivesUrl} from "@/lib/context"

import {useBindProjectContext} from "../context/useBindProjectContext"
import {useProjectPermission} from "../context/useProjectPermission"
import {PageBackBar} from "../page-layout/PageBackBar"
import {PageLayout} from "../page-layout/PageLayout"
import {useSettingsNavScope} from "../settings/settingsNavScope"

import {DriveUnavailable} from "./states/DriveUnavailable"

// The tree and its renderers load with the page body, not with the route.
const DriveExplorer = dynamic(
    () => import("@agenta/entity-ui/drive").then((m) => m.DriveExplorer),
    {ssr: false, loading: () => <DriveExplorerSkeleton withChrome showTree={false} />},
)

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
    const t = useT(navigationCatalog, settingsDrivesCatalog, chatMobileSessionsCatalog)
    useBindProjectContext(projectId)
    const router = useRouter()
    const phone = useIsPhone()
    const scope = useSettingsNavScope(workspaceId, projectId)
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
    const copiedLabel = t("chat.mobileSessions.linkCopied")
    const copy = useCopyText()
    const links = useMemo<DriveLinks>(
        () => ({
            copyLink: (item) =>
                copy(shareUrlWithQueryParam(DRIVE_QUERY_PARAM, driveParam(item)), copiedLabel),
        }),
        [copy, copiedLabel],
    )
    const rootLabel = mount?.name || driveSlug
    const crumbs = useMemo(
        () => ({
            parent: {label: drivesLabel, onNavigate: () => void router.push(drivesHref)},
            root: rootLabel,
        }),
        [router, drivesHref, drivesLabel, rootLabel],
    )

    // The lookup throws on a failed request, so a spent retry is `isError` with no data; a lookup
    // that kept an earlier answer still shows the drive.
    const lookupFailed = !query.isPending && !query.data && (query.isError || query.data === null)
    let body
    if (query.isPending) {
        body = <DriveExplorerSkeleton withChrome showTree={false} phone={phone} />
    } else if (lookupFailed) {
        body = (
            <LoadError
                framed
                title={t("settings.drives.loadFailed")}
                onRetry={() => void query.refetch()}
            />
        )
    } else if (!mount) {
        body = <DriveUnavailable drivesHref={drivesHref} />
    } else {
        body = (
            <DriveLinkContext.Provider value={links}>
                <DriveExplorer
                    drive={drive}
                    scope="app"
                    initialPath={initial?.path ?? null}
                    folderHint={initial?.folder ? initial.path : null}
                    onSelectionChange={onSelectionChange}
                    chrome
                    crumbs={crumbs}
                    browseEmpty
                    initialShowTree={false}
                    treePersistKey="drive-page"
                    readOnly={phone || !canEdit}
                    touch={phone}
                />
            </DriveLinkContext.Provider>
        )
    }

    return (
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            scope={scope}
            title={rootLabel}
            screen={{
                header: <PageBackBar back={{label: drivesLabel, href: drivesHref}} />,
            }}
        >
            {body}
        </PageLayout>
    )
}
