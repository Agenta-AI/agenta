import {
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type DragEvent,
    type KeyboardEvent,
    type MouseEvent,
    type ReactNode,
    type RefObject,
} from "react"

import {FileTextIcon, FolderIcon, PlusIcon} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {LIFT} from "../../foundation/utils/lift"
import {PencilSimpleIcon, TrashIcon} from "../../icons/centred-icons"
import {Button} from "../../primitives/button"
import {CollapseCaret} from "../../primitives/collapse-caret"
import {GlideList} from "../../primitives/menu-glide"
import {SimpleTooltip} from "../feedback/simple-tooltip"

import {buildFileTree, visibleTreeRows, type FileTreeRow} from "./file-tree-model"
import {PART} from "./part-metrics"

export interface FileTreeFile {
    /** "scripts/route.py"; the folders come from the paths. */
    path: string
    /** Default: a text file. */
    icon?: ReactNode
    /** A short word at the row's end; it hides in place while the row's actions show. */
    meta?: {text: string; tooltip?: string}
    /** Always first, with no rename, remove or drag (SKILL.md). */
    pinned?: true
    /** Edits not saved yet: a dot after the name, and its label for assistive tech. */
    dirty?: {label: string}
}

/** The name field that is open now. The caller holds it. */
export type FileTreeEdit =
    /** `initial`: what the field holds at first ("references/"). Default: the folder. */
    {kind: "new"; folder: string; initial?: string} | {kind: "rename"; path: string}

export interface FileTreeEditing {
    edit: FileTreeEdit | null
    onEdit: (edit: FileTreeEdit | null) => void
    /** The error line of the name field, or null. Asked on Enter and on blur. */
    check: (path: string, edit: FileTreeEdit) => string | null
    /** The caller opens a new file and gives it the focus; after a rename the row takes it. */
    onSubmit: (path: string, edit: FileTreeEdit) => void
    onRemove: (path: string) => void
    /** Not called for the file's own folder. */
    onMove: (path: string, folder: string) => void
    labels: {
        rename: (name: string) => string
        remove: (name: string) => string
        newFileIn: (folder: string) => string
        name: string
        placeholder: string
    }
}

export interface FileTreeProps {
    files: readonly FileTreeFile[]
    selected: string
    onOpen: (path: string) => void
    "aria-label": string
    /** Absent: read only. No actions, no rename and no drag. */
    editing?: FileTreeEditing
}

const INDENT = 24

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))

/** A tree of files: one tab stop, arrows to move and fold, Enter to open, F2 to rename. */
export function FileTree({
    files,
    selected,
    onOpen,
    "aria-label": ariaLabel,
    editing,
}: FileTreeProps) {
    const treeId = useId()
    const treeRef = useRef<HTMLDivElement>(null)
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
    const [active, setActive] = useState(selected)
    const [drag, setDrag] = useState<{path: string; over: string | null} | null>(null)
    const edit = editing?.edit ?? null

    const tree = useMemo(() => buildFileTree(files), [files])
    // A folder that holds the open file or the name field shows it.
    const reveal = edit ? (edit.kind === "new" ? `${edit.folder}/` : edit.path) : null
    const rows = useMemo(() => visibleTreeRows(tree, folded, reveal), [tree, folded, reveal])
    useEffect(() => {
        setFolded((prev) => {
            const next = new Set([...prev].filter((path) => !selected.startsWith(`${path}/`)))
            return next.size === prev.size ? prev : next
        })
        setActive(selected)
    }, [selected])
    const activeKey = rows.some((row) => row.path === active) ? active : rows[0]?.path

    const rowNode = (path: string) =>
        [...(treeRef.current?.querySelectorAll<HTMLElement>("[data-tree-path]") ?? [])].find(
            (node) => node.dataset.treePath === path,
        )
    const focusRow = (path: string) => {
        setActive(path)
        rowNode(path)?.focus()
    }
    const setFold = (path: string, fold: boolean) =>
        setFolded((prev) => {
            const next = new Set(prev)
            if (fold) next.add(path)
            else next.delete(path)
            return next
        })

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target
        // Keys of the name field and of the row's buttons are theirs.
        if (!(target instanceof HTMLElement) || !target.dataset.treePath) return
        const index = rows.findIndex((row) => row.path === target.dataset.treePath)
        const row = rows[index]
        if (!row) return
        const go = (next: FileTreeRow | undefined) => {
            if (next) focusRow(next.path)
        }
        switch (event.key) {
            case "ArrowDown":
                go(rows[index + 1])
                break
            case "ArrowUp":
                go(rows[index - 1])
                break
            case "Home":
                go(rows[0])
                break
            case "End":
                go(rows.at(-1))
                break
            case "ArrowRight":
                if (row.kind !== "folder") return
                if (!row.open) setFold(row.path, false)
                else if (rows[index + 1]?.depth === row.depth + 1) go(rows[index + 1])
                break
            case "ArrowLeft":
                if (row.kind === "folder" && row.open) setFold(row.path, true)
                else go(rows.find((each) => each.path === folderOf(row.path)))
                break
            case "Enter":
            case " ":
                if (row.kind === "folder") setFold(row.path, row.open)
                else onOpen(row.path)
                break
            case "F2":
                if (!editing || row.kind === "folder" || row.file.pinned) return
                editing.onEdit({kind: "rename", path: row.path})
                break
            case "Delete":
                if (!editing || row.kind === "folder" || row.file.pinned) return
                editing.onRemove(row.path)
                break
            default:
                return
        }
        event.preventDefault()
        event.stopPropagation()
    }

    const drop = (folder: string) => {
        const path = drag?.path
        setDrag(null)
        if (editing && path && folderOf(path) !== folder) editing.onMove(path, folder)
    }
    const dropOn = (folder: string) =>
        editing
            ? {
                  onDragOver: (event: DragEvent) => {
                      if (!drag) return
                      event.stopPropagation()
                      if (folderOf(drag.path) === folder) {
                          if (drag.over !== null) setDrag({...drag, over: null})
                          return
                      }
                      event.preventDefault()
                      if (drag.over !== folder) setDrag({...drag, over: folder})
                  },
                  onDrop: (event: DragEvent) => {
                      if (!drag) return
                      event.preventDefault()
                      event.stopPropagation()
                      drop(folder)
                  },
              }
            : undefined

    // After the field is gone, its row is there to take the focus.
    const endEdit = (path: string | null) =>
        requestAnimationFrame(() => rowNode(path ?? selected)?.focus())
    // A press elsewhere in the tree must not blur the open field first: the rows would move from
    // under the pointer, and the click would be lost. The field ends in the click.
    const leaveField = useRef<(() => void) | null>(null)
    // A click can end one field and open the same one again: that one starts new.
    const [fieldCount, setFieldCount] = useState(0)
    const outsideField = (event: MouseEvent) =>
        edit !== null &&
        event.target instanceof Element &&
        !event.target.closest("[data-tree-field]")
    const leaveForClick = (event: MouseEvent) => {
        if (!outsideField(event)) return
        leaveField.current?.()
        setFieldCount((count) => count + 1)
        // The press did not move the focus, so the click does.
        if (event.target instanceof Element)
            event.target.closest<HTMLElement>("[data-tree-path]")?.focus()
    }

    const field = (depth: number, initial: string, current: FileTreeEdit) =>
        editing ? (
            <NameField
                key={`${fieldCount}:${current.kind}:${current.kind === "rename" ? current.path : current.folder}`}
                leaveRef={leaveField}
                depth={depth}
                initial={initial}
                edit={current}
                editing={editing}
                onEnd={endEdit}
            />
        ) : null

    return (
        <GlideList
            ownSelected
            data-variant="flat"
            ref={treeRef}
            id={treeId}
            role="tree"
            aria-label={ariaLabel}
            onKeyDown={onKeyDown}
            onDragEnd={() => setDrag(null)}
            onMouseDownCapture={(event) => outsideField(event) && event.preventDefault()}
            onClickCapture={leaveForClick}
            {...dropOn("")}
            className={cn(
                "-mx-2 flex min-w-0 flex-col gap-0.5 rounded-md",
                drag?.over === "" && "ring-2 ring-inset ring-ring",
            )}
        >
            {edit?.kind === "new" && edit.folder === "" ? field(0, edit.initial ?? "", edit) : null}
            {rows.map((row) => {
                if (edit?.kind === "rename" && edit.path === row.path)
                    return field(row.depth, row.path, edit)
                const isSelected = row.kind === "file" && row.path === selected
                const movable = Boolean(editing) && row.kind === "file" && !row.file.pinned
                const node = (
                    <div
                        key={row.path}
                        role="treeitem"
                        data-tree-path={row.path}
                        aria-level={row.depth + 1}
                        aria-selected={isSelected}
                        aria-expanded={row.kind === "folder" ? row.open : undefined}
                        tabIndex={row.path === activeKey ? 0 : -1}
                        draggable={movable || undefined}
                        onDragStart={(event) => {
                            event.dataTransfer.effectAllowed = "move"
                            setDrag({path: row.path, over: null})
                        }}
                        // A file stands for the folder it is in.
                        {...dropOn(row.kind === "folder" ? row.path : folderOf(row.path))}
                        onFocus={(event) => {
                            if (event.target === event.currentTarget) setActive(row.path)
                        }}
                        onClick={() => {
                            if (row.kind === "folder") setFold(row.path, row.open)
                            else onOpen(row.path)
                        }}
                        onDoubleClick={() => {
                            if (movable) editing?.onEdit({kind: "rename", path: row.path})
                        }}
                        style={{paddingLeft: 8 + row.depth * INDENT}}
                        className={cn(
                            "ag-menu-row group/file relative box-border flex min-w-0 cursor-pointer select-none items-center gap-1 rounded-md pr-2 text-foreground outline-none focus-ring-inset",
                            PART.treeRow,
                            PART.rowTitle,
                            isSelected && "bg-selected",
                            drag?.path === row.path && "bg-popover shadow-overlay",
                            drag?.over === row.path && "!bg-accent ring-2 ring-inset ring-ring",
                        )}
                    >
                        {row.depth > 0 ? (
                            <span
                                aria-hidden
                                className="absolute -inset-y-px w-px bg-border-muted"
                                style={{left: 17 + (row.depth - 1) * INDENT}}
                            />
                        ) : null}
                        <span aria-hidden className="flex w-3 shrink-0 justify-center">
                            {row.kind === "folder" ? <CollapseCaret open={row.open} /> : null}
                        </span>
                        <span
                            aria-hidden
                            className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5"
                        >
                            {row.kind === "folder" ? (
                                <FolderIcon />
                            ) : (
                                (row.file.icon ?? <FileTextIcon />)
                            )}
                        </span>
                        <span className={cn("min-w-0 truncate", LIFT.body)}>
                            {nameOf(row.path)}
                        </span>
                        {row.kind === "file" && row.file.dirty ? (
                            <span
                                role="img"
                                aria-label={row.file.dirty.label}
                                className="size-1.5 shrink-0 rounded-round bg-warning"
                            />
                        ) : null}
                        {drag?.path === row.path ? null : <RowTail row={row} editing={editing} />}
                    </div>
                )
                if (row.kind === "folder" && edit?.kind === "new" && edit.folder === row.path)
                    return [node, field(row.depth + 1, edit.initial ?? `${row.path}/`, edit)]
                return node
            })}
        </GlideList>
    )
}

/** The meta word, and in its place on hover and focus the row's actions. */
function RowTail({row, editing}: {row: FileTreeRow; editing: FileTreeEditing | undefined}) {
    const name = nameOf(row.path)
    const meta = row.kind === "file" ? row.file.meta : undefined
    const labels = editing?.labels
    const actions =
        !editing || !labels
            ? []
            : row.kind === "folder"
              ? [
                    {
                        key: "new",
                        label: labels.newFileIn(row.path),
                        icon: <PlusIcon />,
                        run: () => editing.onEdit({kind: "new", folder: row.path}),
                    },
                ]
              : row.file.pinned
                ? []
                : [
                      {
                          key: "rename",
                          label: labels.rename(name),
                          icon: <PencilSimpleIcon />,
                          run: () => editing.onEdit({kind: "rename", path: row.path}),
                      },
                      {
                          key: "remove",
                          label: labels.remove(name),
                          icon: <TrashIcon />,
                          run: () => editing.onRemove(row.path),
                      },
                  ]
    if (!meta && actions.length === 0) return null
    return (
        <span className="relative ml-auto grid shrink-0 items-center justify-items-end">
            {meta ? (
                <SimpleTooltip title={meta.tooltip}>
                    <span
                        className={cn(
                            "col-start-1 row-start-1 text-label font-normal text-muted-foreground",
                            actions.length > 0 &&
                                "group-hover/file:opacity-0 group-focus-within/file:opacity-0 pointer-coarse:hidden",
                        )}
                    >
                        {meta.text}
                    </span>
                </SimpleTooltip>
            ) : null}
            {actions.length > 0 ? (
                <span
                    className="col-start-1 row-start-1 flex items-center opacity-0 transition-opacity duration-[var(--duration-fast)] group-hover/file:opacity-100 group-focus-within/file:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                >
                    {actions.map((action) => (
                        <SimpleTooltip key={action.key} title={action.label}>
                            <Button
                                variant="ghost"
                                size="icon-compact"
                                className="size-control-xs"
                                // The tree is one tab stop; F2 and Delete do the same by key.
                                tabIndex={-1}
                                aria-label={action.label}
                                onClick={action.run}
                            >
                                {action.icon}
                            </Button>
                        </SimpleTooltip>
                    ))}
                </span>
            ) : null}
        </span>
    )
}

function NameField({
    depth,
    initial,
    edit,
    editing,
    leaveRef,
    onEnd,
}: {
    depth: number
    initial: string
    edit: FileTreeEdit
    editing: FileTreeEditing
    /** Ends the field for a click elsewhere in the tree. */
    leaveRef: RefObject<(() => void) | null>
    /** A key ended it: the row at this path takes the focus, or the open file's. */
    onEnd: (path: string | null) => void
}) {
    const [value, setValue] = useState(initial)
    const [error, setError] = useState<string | null>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    const errorId = useId()
    // Enter submits and the field leaves, which blurs it: only the first one counts.
    const done = useRef(false)

    useEffect(() => {
        // One frame late: a menu that opened the field gives its focus back first.
        const frame = requestAnimationFrame(() => {
            const input = inputRef.current
            if (!input) return
            input.focus()
            const start = initial.lastIndexOf("/") + 1
            const dot = initial.lastIndexOf(".")
            input.setSelectionRange(start, dot > start ? dot : initial.length)
        })
        return () => cancelAnimationFrame(frame)
    }, [initial])

    const cancel = () => {
        if (done.current) return
        done.current = true
        editing.onEdit(null)
    }
    /** The path that was sent; null when the field ends as it began, or stays with its error. */
    const submit = (): string | null => {
        if (done.current) return null
        const path = value.trim()
        if (!path || path === initial) {
            cancel()
            return null
        }
        const problem = editing.check(path, edit)
        if (problem) {
            setError(problem)
            return null
        }
        done.current = true
        editing.onSubmit(path, edit)
        return path
    }
    useEffect(() => {
        leaveRef.current = () => {
            submit()
            // A path with a problem goes too: the click opens something else.
            cancel()
        }
        return () => {
            leaveRef.current = null
        }
    })

    return (
        <div
            data-tree-field=""
            className="flex min-w-0 flex-col"
            style={{paddingLeft: 24 + depth * INDENT}}
        >
            <input
                ref={inputRef}
                value={value}
                aria-label={editing.labels.name}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                placeholder={editing.labels.placeholder}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                    setValue(event.target.value)
                    setError(null)
                }}
                onBlur={() => submit()}
                onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return
                    if (event.key !== "Enter" && event.key !== "Escape") return
                    // An Escape that reaches the pane would close the view.
                    event.preventDefault()
                    event.stopPropagation()
                    const sent = event.key === "Enter" ? submit() : null
                    if (event.key === "Escape") cancel()
                    // A new file takes the focus itself, where the caller opens it.
                    if (!done.current || (sent && edit.kind === "new")) return
                    onEnd(sent ?? (edit.kind === "rename" ? edit.path : null))
                }}
                className={cn(
                    "box-border h-8 w-full min-w-0 rounded-md border border-solid bg-transparent px-2 py-0 font-mono text-body-sm text-foreground placeholder:text-muted-foreground focus-ring-field in-data-[part-size=phone]:h-[var(--phone-field)]",
                    error ? "border-destructive" : "border-input",
                )}
            />
            {error ? (
                <span id={errorId} role="alert" className="py-0.5 text-meta text-destructive">
                    {error}
                </span>
            ) : null}
        </div>
    )
}
