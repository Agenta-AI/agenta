import {useState} from "react"

import {type DriveTreeNode} from "@agenta/entities/drive"
import {
    DriveHeader,
    DriveToolbar,
    DriveTypeMark,
    FileTile,
    FilesPaneToggle,
    FolderList,
    FolderTile,
} from "@agenta/entity-ui/drive"
import {SplitPane} from "@agenta/ui/composed"
import type {Meta, StoryObj} from "@storybook/nextjs"
import {expect, userEvent, within} from "storybook/test"

// The Files pane's chrome and content pieces with static props — the states a reviewer cannot
// reach by clicking a live drive: a saving markdown row, a read-only mount, a search-forced tree,
// the preview label for every kind.
const meta = {
    title: "@agenta/entity-ui/Drive/Files pane chrome",
    parameters: {layout: "padded"},
} satisfies Meta

export default meta
type Story = StoryObj

const noop = () => undefined
const FILE_ACTIONS = {
    onRename: noop,
    renameTo: async () => true,
    validateName: () => null,
    onDuplicate: noop,
    onDelete: noop,
}
const copyText = (text: string) => void text

const headerBase = {
    rootLabel: "cwd",
    onNavigate: noop,
    canGoBack: true,
    canGoForward: false,
    onBack: noop,
    onForward: noop,
    copyText,
    ids: [],
    showOrigin: true,
    showTemporary: false,
    onToggleTemporary: noop,
    showHidden: false,
    onToggleHidden: noop,
    inGitScope: true,
    showGitignored: false,
    onToggleGitignored: noop,
    treeVisible: true,
    onToggleTree: noop,
}

const Frame = ({children}: {children: React.ReactNode}) => (
    <div className="w-[720px] overflow-hidden rounded-lg border border-solid border-colorBorderSecondary bg-colorBgContainer">
        {children}
    </div>
)

/** Row 1 on a drive's own page: "Drives", then the drive as the root, at the root and deeper. */
export const Row1DrivePage: Story = {
    render: () => {
        const crumbs = {parent: {label: "Drives", onNavigate: noop}, root: "Price lists"}
        return (
            <div className="flex flex-col gap-4">
                <Frame>
                    <DriveHeader {...headerBase} crumbs={crumbs} selectedPath="" isFolder />
                </Frame>
                <Frame>
                    <DriveHeader {...headerBase} crumbs={crumbs} selectedPath="2026" isFolder />
                </Frame>
            </div>
        )
    },
}

/** Row 1 on a folder, a file, the root, and a docked pane with the collapse control. */
export const Row1: Story = {
    render: () => (
        <div className="flex flex-col gap-4">
            <Frame>
                <DriveHeader {...headerBase} selectedPath="agent-files/articles" isFolder />
            </Frame>
            <Frame>
                <DriveHeader
                    {...headerBase}
                    selectedPath="agent-files/article.md"
                    isFolder={false}
                />
            </Frame>
            <Frame>
                <DriveHeader {...headerBase} selectedPath="" isFolder canGoBack={false} />
            </Frame>
            <Frame>
                <DriveHeader
                    {...headerBase}
                    selectedPath="research"
                    isFolder
                    treeVisible={false}
                    onClose={noop}
                    closeVariant="collapse"
                />
            </Frame>
            <Frame>
                <DriveHeader
                    {...headerBase}
                    selectedPath="research"
                    isFolder
                    partialErrored
                    onRetry={noop}
                />
            </Frame>
        </div>
    ),
}

const PlaygroundFiles = ({narrow = false}: {narrow?: boolean}) => {
    const [open, setOpen] = useState(true)
    const [expanded, setExpanded] = useState(false)
    return (
        <div className={`h-[320px] ${narrow ? "w-[390px]" : "w-[1000px]"}`}>
            <div className="flex h-12 items-center gap-2 px-4">
                Recent files
                <span className="ml-auto" title="Total files">
                    12 files
                </span>
                <FilesPaneToggle
                    open={open}
                    onToggle={() => {
                        setOpen(!open)
                        setExpanded(false)
                    }}
                />
            </div>
            <SplitPane
                paneSide="end"
                paneSize={open && !expanded && !narrow ? 620 : 0}
                paneGrow={open && (expanded || narrow)}
                barHidden={expanded || narrow || !open}
                resizable={!expanded && !narrow && open}
                fillMin={320}
                className="h-[272px]"
                fillClassName={open && (expanded || narrow) ? "hidden" : undefined}
                fill={<div className="p-4">Conversation</div>}
                pane={
                    <div className="h-full bg-colorBgContainer">
                        <DriveHeader
                            {...headerBase}
                            selectedPath="research"
                            isFolder
                            expanded={expanded}
                            onToggleExpand={() => setExpanded(!expanded)}
                            expandPlacement="before-options"
                            onClose={() => {
                                setOpen(false)
                                setExpanded(false)
                            }}
                            closeVariant="collapse"
                        />
                        <textarea
                            aria-label="Unsaved draft"
                            defaultValue="Keep this draft"
                            className="m-4"
                        />
                    </div>
                }
            />
        </div>
    )
}

export const PlaygroundControls: Story = {
    render: () => <PlaygroundFiles />,
    play: async ({canvasElement}) => {
        const canvas = within(canvasElement)
        const draft = canvas.getByRole("textbox", {name: "Unsaved draft"})
        await userEvent.click(canvas.getByRole("button", {name: "Expand files pane"}))
        await expect(canvas.getByRole("button", {name: "Restore files pane"})).toHaveAttribute(
            "aria-pressed",
            "true",
        )
        await userEvent.click(canvas.getByRole("button", {name: "Restore files pane"}))
        await expect(canvas.getByRole("textbox", {name: "Unsaved draft"})).toBe(draft)
    },
}
export const PlaygroundNarrow: Story = {render: () => <PlaygroundFiles narrow />}

const Row2Folder = () => {
    const [view, setView] = useState<"grid" | "list">("grid")
    const [sort, setSort] = useState<"name" | "modified" | "size">("name")
    return (
        <DriveToolbar
            variant="folder"
            view={view}
            setView={setView}
            sort={sort}
            setSort={setSort}
            actions={{onNewFolder: noop, onNewFile: noop, onUpload: noop}}
            onDownloadAll={noop}
        />
    )
}

/** Row 2 in its shapes: folder, markdown (clean / saving / failed save), an HTML app and preview. */
export const Row2: Story = {
    render: () => (
        <div className="flex flex-col gap-4">
            <Frame>
                <Row2Folder />
            </Frame>
            <Frame>
                <DriveToolbar
                    variant="markdown"
                    toolbarRef={noop}
                    mode="rendered"
                    setMode={noop}
                    status="clean"
                    onRetry={noop}
                    actions={FILE_ACTIONS}
                />
            </Frame>
            <Frame>
                <DriveToolbar
                    variant="markdown"
                    toolbarRef={noop}
                    mode="rendered"
                    setMode={noop}
                    status="saving"
                    onRetry={noop}
                    actions={FILE_ACTIONS}
                />
            </Frame>
            <Frame>
                <DriveToolbar
                    variant="markdown"
                    toolbarRef={noop}
                    mode="source"
                    setMode={noop}
                    status="error"
                    onRetry={noop}
                />
            </Frame>
            <Frame>
                <DriveToolbar
                    variant="other"
                    path="apps/board/index.html"
                    actions={FILE_ACTIONS}
                    appView={{code: false, onToggle: noop, access: {label: "Read", onOpen: noop}}}
                />
            </Frame>
            <Frame>
                <DriveToolbar variant="other" path="agent-files/migrate.py" />
            </Frame>
        </div>
    ),
}

const NODES: DriveTreeNode[] = [
    {name: "articles", path: "articles", isFolder: true, itemCount: 3, children: []},
    {name: "skills", path: "skills", isFolder: true, itemCount: 2, children: []},
    {
        name: "agent.json",
        path: "agent.json",
        isFolder: false,
        size: 11980,
        modifiedAt: Date.now() - 3.6e6,
        children: [],
    },
    {
        name: "article.md",
        path: "article.md",
        isFolder: false,
        size: 6963,
        modifiedAt: Date.now() - 7.2e6,
        children: [],
    },
    {name: "brand-guide.pdf", path: "brand-guide.pdf", isFolder: false, size: 839680, children: []},
    {
        name: "migrate_article_writer.py",
        path: "migrate_article_writer.py",
        isFolder: false,
        size: 18636,
        children: [],
    },
    {name: "seo-keywords.csv", path: "seo-keywords.csv", isFolder: false, size: 4506, children: []},
    {name: "preview.html", path: "preview.html", isFolder: false, size: 23040, children: []},
    {name: "screenshot.png", path: "screenshot.png", isFolder: false, size: 151552, children: []},
    {name: "Dockerfile", path: "Dockerfile", isFolder: false, size: 412, children: []},
]

/** The Finder tiles — every kind's type mark, a selected tile, a hidden file. */
export const Tiles: Story = {
    render: () => (
        <div className="grid w-[640px] grid-cols-5 gap-x-2 gap-y-1">
            {NODES.map((n) =>
                n.isFolder ? (
                    <FolderTile
                        key={n.path}
                        node={n}
                        onOpen={noop}
                        selected={n.name === "skills"}
                    />
                ) : (
                    <FileTile
                        key={n.path}
                        node={n}
                        onOpen={noop}
                        selected={n.name === "article.md"}
                    />
                ),
            )}
            <FileTile
                node={{name: ".env", path: ".env", isFolder: false, size: 88, children: []}}
                onOpen={noop}
            />
        </div>
    ),
}

/** The list view on the shared ListTable. */
export const List: Story = {
    render: () => (
        <div className="h-[360px] w-[720px] overflow-hidden rounded-lg border border-solid border-colorBorderSecondary bg-colorBgContainer">
            <div className="flex h-full flex-col">
                <FolderList
                    nodes={NODES}
                    selectedPath="article.md"
                    onOpen={noop}
                    onCopyPath={noop}
                    onDownload={noop}
                />
            </div>
        </div>
    ),
}

/** The type mark at its three sizes. */
export const TypeMarks: Story = {
    render: () => (
        <div className="flex flex-col gap-4">
            {(["tile", "mini", "badge"] as const).map((size) => (
                <div key={size} className="flex items-center gap-4">
                    {NODES.filter((n) => !n.isFolder).map((n) => (
                        <DriveTypeMark key={n.path} path={n.path} size={size} />
                    ))}
                </div>
            ))}
        </div>
    ),
}
