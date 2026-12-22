/**
 * Row 1 of the Files pane, spanning content and rail: ‹ › · the icon breadcrumb · view options ·
 * the tree toggle · an optional close. Actions on the path live in row 2 ({@link DriveToolbar}).
 */
import {type DriveId} from "@agenta/entities/drive"
import {useT} from "@agenta/i18n"
import driveExplorerCatalog from "@agenta/i18n/catalogs/entityUi.driveExplorer"
import {getShortcut, shortcutAria, shortcutFaces} from "@agenta/shared/utils"
import {SimpleTooltip as Tooltip} from "@agenta/ui/composed"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Spinner,
} from "@agenta/ui/ui"
import {PaneHeader} from "@agenta/ui/view-stack"
import {
    ArrowClockwise,
    ArrowsInSimple,
    ArrowsOutSimple,
    CaretDoubleRight,
    CaretLeft,
    CaretRight,
    ClockCountdown,
    Copy,
    EyeSlash,
    Funnel,
    GitBranch,
    SidebarSimple,
    X,
} from "@phosphor-icons/react"

import {DriveBreadcrumb, type DriveCrumbs} from "./DriveBreadcrumb"
import {DriveWarningBadge} from "./DriveFileRow"
import {SelectedMark} from "./DriveMenuMark"

/** The chrome's icon button: the kit's ghost icon-sm, muted until hover. */
export const ROW_ICON_BTN = "text-muted-foreground hover:text-foreground"
export const ROW_ICON_BTN_ON = "bg-accent text-foreground"

export interface DriveHeaderProps {
    selectedPath: string | null
    isFolder: boolean
    rootLabel: string
    /** A drive page's own parent crumb and drive root. */
    crumbs?: DriveCrumbs
    onNavigate: (path: string) => void
    canGoBack: boolean
    canGoForward: boolean
    onBack: () => void
    onForward: () => void
    copyText: (text: string, successMessage?: string) => void
    /** Raw ids for the inspector; empty when it is off. */
    ids: DriveId[]
    /** The drive mixes agent and session files, so "Show temporary files" applies. */
    showOrigin: boolean
    showTemporary: boolean
    onToggleTemporary: () => void
    showHidden: boolean
    onToggleHidden: () => void
    inGitScope: boolean
    showGitignored: boolean
    onToggleGitignored: () => void
    treeVisible: boolean
    onToggleTree: () => void
    /** For hosts whose close lives in this row. */
    onClose?: () => void
    /** `panel`: the right-pane X at the row end, as the other pane contents draw it. */
    closeVariant?: "close" | "collapse" | "panel"
    expanded?: boolean
    onToggleExpand?: () => void
    expandPlacement?: "leading" | "before-options"
    partialErrored?: boolean
    onRetry?: () => void
    retrying?: boolean
    /** Row 2's controls on this line (one bar); unset keeps row 2 its own row. */
    toolsRef?: (element: HTMLElement | null) => void
    /** Row 2's view menu carries the filters (a folder is open): no funnel here. */
    filtersInToolbar?: boolean
}

/** With no folder history, Back leaves the drive for the host's parent page. */
const useBackTarget = (canGoBack: boolean, crumbs: DriveCrumbs | undefined) => {
    const t = useT(driveExplorerCatalog)
    const leaveTo = canGoBack ? undefined : crumbs?.parent
    const backLabel = leaveTo
        ? t("entityUi.driveExplorer.backTo", {label: leaveTo.label})
        : t("entityUi.driveExplorer.back")
    return {leaveTo, backLabel}
}

export const DriveHeader = ({
    selectedPath,
    isFolder,
    rootLabel,
    crumbs,
    onNavigate,
    canGoBack,
    canGoForward,
    onBack,
    onForward,
    copyText,
    ids,
    showOrigin,
    showTemporary,
    onToggleTemporary,
    showHidden,
    onToggleHidden,
    inGitScope,
    showGitignored,
    onToggleGitignored,
    treeVisible,
    onToggleTree,
    onClose,
    closeVariant = "close",
    expanded,
    onToggleExpand,
    expandPlacement = "leading",
    partialErrored,
    onRetry,
    retrying,
    toolsRef,
    filtersInToolbar = false,
}: DriveHeaderProps) => {
    const t = useT(driveExplorerCatalog)
    const {leaveTo, backLabel} = useBackTarget(canGoBack, crumbs)
    const expandLabel =
        expandPlacement === "before-options"
            ? expanded
                ? t("entityUi.driveExplorer.restoreFilesPane")
                : t("entityUi.driveExplorer.expandFilesPane")
            : expanded
              ? t("entityUi.driveExplorer.collapseDrawer")
              : t("entityUi.driveExplorer.expandDrawer")
    const expandButton = onToggleExpand ? (
        <Tooltip title={expandLabel}>
            <Button
                variant="ghost"
                size="icon-sm"
                aria-label={expandLabel}
                aria-pressed={expanded}
                onClick={onToggleExpand}
                className={ROW_ICON_BTN}
            >
                {expanded ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
            </Button>
        </Tooltip>
    ) : null
    const backShortcut = getShortcut("drive.back")
    const forwardShortcut = getShortcut("drive.forward")
    const panel = closeVariant === "panel"
    return (
        // The pane header the Configuration pane draws: Widen and Close keep their place across
        // contents. Back's icon sits on the pane's 16 px line.
        // A size container: below 22rem (the default Files pane is 20rem) Forward steps out, so Back,
        // the path and a file's tools still fit on one line. Its shortcut keeps working.
        <PaneHeader
            className="@container/drive-header gap-1 pl-2.25"
            onWiden={
                panel && onToggleExpand
                    ? {wide: Boolean(expanded), onToggle: onToggleExpand}
                    : undefined
            }
            onClose={panel ? onClose : undefined}
            actions={
                <>
                    {toolsRef ? (
                        // No `min-w-0`: the slot never gets narrower than the controls a file view
                        // puts in it, so the path shrinks instead of sitting under them.
                        <div
                            ref={toolsRef}
                            data-header-tools=""
                            className="flex flex-[999_1_0%] items-center justify-end gap-1 empty:hidden has-[[data-fixed-tools]]:shrink-0 has-[[data-fixed-tools]]:basis-auto"
                        />
                    ) : null}
                    <DrivePartialError
                        partialErrored={partialErrored}
                        onRetry={onRetry}
                        retrying={retrying}
                    />
                    {expandPlacement === "before-options" && !panel ? expandButton : null}
                    {filtersInToolbar ? null : (
                        <Tooltip title={t("entityUi.driveExplorer.viewOptions")}>
                            <span className="inline-flex">
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={t("entityUi.driveExplorer.viewOptions")}
                                            className={ROW_ICON_BTN}
                                        >
                                            <Funnel size={14} />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-55">
                                        <DriveViewOptionItems
                                            copyText={copyText}
                                            ids={ids}
                                            showOrigin={showOrigin}
                                            showTemporary={showTemporary}
                                            onToggleTemporary={onToggleTemporary}
                                            showHidden={showHidden}
                                            onToggleHidden={onToggleHidden}
                                            inGitScope={inGitScope}
                                            showGitignored={showGitignored}
                                            onToggleGitignored={onToggleGitignored}
                                        />
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </span>
                        </Tooltip>
                    )}
                    <Tooltip
                        title={
                            treeVisible
                                ? t("entityUi.driveExplorer.hideFileTree")
                                : t("entityUi.driveExplorer.showFileTree")
                        }
                    >
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("entityUi.driveExplorer.showFileTree")}
                            aria-pressed={treeVisible}
                            onClick={onToggleTree}
                            className={treeVisible ? ROW_ICON_BTN_ON : ROW_ICON_BTN}
                        >
                            <SidebarSimple size={14} weight={treeVisible ? "fill" : undefined} />
                        </Button>
                    </Tooltip>
                    {onClose && closeVariant === "collapse" ? (
                        <Tooltip
                            title={
                                <span className="flex items-center gap-1.5">
                                    {t("entityUi.driveExplorer.collapseFiles")}{" "}
                                    <ShortcutKeys id="panel.files" tone="inverse" />
                                </span>
                            }
                        >
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-keyshortcuts={shortcutAria("panel.files")}
                                aria-label={t("entityUi.driveExplorer.collapseFilesPane")}
                                onClick={onClose}
                                className={ROW_ICON_BTN}
                            >
                                <CaretDoubleRight size={14} />
                            </Button>
                        </Tooltip>
                    ) : null}
                </>
            }
        >
            <div className="flex min-w-0 flex-1 items-center gap-0.5">
                {onClose && closeVariant === "close" ? (
                    <Tooltip title={t("entityUi.driveExplorer.close")}>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("entityUi.driveExplorer.close")}
                            onClick={onClose}
                            className={ROW_ICON_BTN}
                        >
                            <X size={14} />
                        </Button>
                    </Tooltip>
                ) : null}
                {expandPlacement === "leading" ? expandButton : null}
                <Tooltip
                    title={backLabel}
                    shortcut={backShortcut && canGoBack ? shortcutFaces(backShortcut) : undefined}
                >
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={backLabel}
                        aria-keyshortcuts={canGoBack ? shortcutAria("drive.back") : undefined}
                        disabled={!canGoBack && !leaveTo}
                        onClick={canGoBack ? onBack : leaveTo?.onNavigate}
                        className={ROW_ICON_BTN}
                    >
                        <CaretLeft size={14} />
                    </Button>
                </Tooltip>
                <Tooltip
                    title={t("entityUi.driveExplorer.forward")}
                    shortcut={forwardShortcut ? shortcutFaces(forwardShortcut) : undefined}
                >
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("entityUi.driveExplorer.forward")}
                        aria-keyshortcuts={shortcutAria("drive.forward")}
                        disabled={!canGoForward}
                        onClick={onForward}
                        className={`${ROW_ICON_BTN} @max-[22rem]/drive-header:hidden`}
                    >
                        <CaretRight size={14} />
                    </Button>
                </Tooltip>
                {/* The crumb takes the row's slack and scrolls sideways when a deep path outgrows it.
                    It may shrink to nothing: on a full row it clips inside its own scroller rather
                    than pushing Back under the file's tools. */}
                <div className="flex min-w-0 flex-1 items-center">
                    <DriveBreadcrumb
                        variant="icons"
                        shown={selectedPath ?? ""}
                        rootLabel={rootLabel}
                        isFile={!isFolder}
                        onNavigate={onNavigate}
                        crumbs={crumbs}
                    />
                </div>
            </div>
        </PaneHeader>
    )
}

type ViewOptionProps = Pick<
    DriveHeaderProps,
    | "copyText"
    | "ids"
    | "showOrigin"
    | "showTemporary"
    | "onToggleTemporary"
    | "showHidden"
    | "onToggleHidden"
    | "inGitScope"
    | "showGitignored"
    | "onToggleGitignored"
>

/** The "View options" entries: file filters, then the inspector's raw ids. */
export const DriveViewOptionItems = ({
    copyText,
    ids,
    showOrigin,
    showTemporary,
    onToggleTemporary,
    showHidden,
    onToggleHidden,
    inGitScope,
    showGitignored,
    onToggleGitignored,
}: ViewOptionProps) => {
    const t = useT(driveExplorerCatalog)
    return (
        <>
            {/* Plain items with a right-side check; `preventDefault` keeps the menu open. */}
            {showOrigin ? (
                <DropdownMenuItem
                    role="menuitemcheckbox"
                    aria-checked={showTemporary}
                    onSelect={(e) => {
                        e.preventDefault()
                        onToggleTemporary()
                    }}
                >
                    <ClockCountdown />
                    {t("entityUi.driveExplorer.showTemporaryFiles")}
                    <SelectedMark on={showTemporary} />
                </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
                role="menuitemcheckbox"
                aria-checked={showHidden}
                onSelect={(e) => {
                    e.preventDefault()
                    onToggleHidden()
                }}
            >
                <EyeSlash />
                {t("entityUi.driveExplorer.showHiddenFiles")}
                <SelectedMark on={showHidden} />
            </DropdownMenuItem>
            {inGitScope ? (
                <DropdownMenuItem
                    role="menuitemcheckbox"
                    aria-checked={showGitignored}
                    onSelect={(e) => {
                        e.preventDefault()
                        onToggleGitignored()
                    }}
                >
                    <GitBranch />
                    {t("entityUi.driveExplorer.showGitignoredFiles")}
                    <SelectedMark on={showGitignored} />
                </DropdownMenuItem>
            ) : null}
            {ids.length ? <DropdownMenuSeparator /> : null}
            {ids.map((id) => (
                <DropdownMenuItem
                    key={id.key}
                    onSelect={() =>
                        copyText(
                            id.value,
                            t("entityUi.driveExplorer.labelCopied", {label: id.label}),
                        )
                    }
                >
                    <Copy />
                    <span className="flex flex-col gap-0.5 py-0.5">
                        <span className="text-label">
                            {t("entityUi.driveExplorer.copyLabel", {label: id.label})}
                        </span>
                        <span className="font-mono text-meta text-muted-foreground">
                            {id.value}
                        </span>
                    </span>
                </DropdownMenuItem>
            ))}
        </>
    )
}

/**
 * Row 1's controls as menu entries, for a phone: one row carries the crumb and the folder controls
 * (as drawn), and Back, Forward, the view options and the file tree move into "More actions".
 */
export const DriveHeaderMenuItems = (props: DriveHeaderProps) => {
    const t = useT(driveExplorerCatalog)
    const {leaveTo, backLabel} = useBackTarget(props.canGoBack, props.crumbs)
    return (
        <>
            <DropdownMenuItem
                disabled={!props.canGoBack && !leaveTo}
                onSelect={props.canGoBack ? props.onBack : leaveTo?.onNavigate}
            >
                <CaretLeft />
                {backLabel}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!props.canGoForward} onSelect={props.onForward}>
                <CaretRight />
                {t("entityUi.driveExplorer.forward")}
            </DropdownMenuItem>
            <DropdownMenuItem
                role="menuitemcheckbox"
                aria-checked={props.treeVisible}
                onSelect={props.onToggleTree}
            >
                <SidebarSimple />
                {t("entityUi.driveExplorer.showFileTree")}
                <SelectedMark on={props.treeVisible} />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DriveViewOptionItems {...props} />
        </>
    )
}

/**
 * One mount failed but the drive still browses: Retry as one of the row's icon buttons, carrying the
 * same warning dot the chat rail's drawer trigger shows. The tooltip says what failed.
 */
export const DrivePartialError = ({
    partialErrored,
    onRetry,
    retrying,
}: Pick<DriveHeaderProps, "partialErrored" | "onRetry" | "retrying">) => {
    const t = useT(driveExplorerCatalog)
    if (!partialErrored || !onRetry) return null
    return (
        <Tooltip title={t("entityUi.driveExplorer.someFilesFailed")}>
            <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("entityUi.driveExplorer.tryLoadingAgain")}
                aria-busy={retrying || undefined}
                disabled={retrying}
                onClick={onRetry}
                className={ROW_ICON_BTN}
            >
                {retrying ? (
                    <Spinner aria-hidden className="size-3.5" />
                ) : (
                    <DriveWarningBadge show tooltip={false}>
                        <ArrowClockwise size={14} />
                    </DriveWarningBadge>
                )}
            </Button>
        </Tooltip>
    )
}
