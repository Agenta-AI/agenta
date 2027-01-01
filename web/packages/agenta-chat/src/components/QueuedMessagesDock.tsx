/**
 * The docked message queue — what you have lined up, pinned above the composer.
 *
 * Sibling of `ApprovalDock` / `ElicitationDock` / `ConnectionDock` in form, but not in kind: those
 * are gates the run is blocked on, this is a list the run will drain on its own. In a
 * `DockStack` it therefore comes last, so the gate that actually wants an answer stands in front.
 *
 * Two properties are the point:
 *
 *  - **The card never grows without bound.** The header is pinned and only the body scrolls, so a
 *    twelve-deep queue takes exactly as much room as a five-deep one, and the count and collapse
 *    toggle stay reachable at any length.
 *  - **Editing happens in the composer, not here.** A row's pencil hands its text to the host, which
 *    loads it into the input; this card only MARKS which row is under edit and offers the way out.
 *    See `useAgentChatQueue.commitEdit` for what the resulting send does.
 */
import {memo, useEffect, useMemo, useRef, useState, type ComponentType} from "react"

import {useT} from "@agenta/i18n"
import chatQueuedMessagesDockCatalog from "@agenta/i18n/catalogs/chat.queuedMessagesDock"
import {splitQuotedMessage, truncateQuoteText, type QuotedExcerpt} from "@agenta/shared/quotes"
import {getCollapseLabel} from "@agenta/ui/components/presentational"
import {IconTile, SimpleTooltip} from "@agenta/ui/composed"
import {
    CaretDownIcon as CaretDown,
    PencilSimpleIcon as PencilSimple,
    QuotesIcon as Quotes,
    TrashIcon as Trash,
} from "@agenta/ui/icons"
import {HeightCollapse} from "@agenta/ui/layout"
import {useIsPhone} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, LiftSurface, MenuGlide} from "@agenta/ui/ui"
import {File as FileIcon, Hourglass, SpeakerHigh, VideoCamera} from "@phosphor-icons/react"
import type {FileUIPart} from "ai"

import {isServerInput} from "../assets/childUpdate"
import {fileKind, filePartName} from "../assets/files"
import type {QueuedMessage} from "../hooks/useAgentChatQueue"
import {ChildUpdateLine} from "../transcript/ChildUpdateLine"

/** The dock family's surface: the same border, ground and radius as the other dock cards. */
const CARD_SURFACE =
    "box-border flex flex-col justify-end overflow-hidden *:shrink-0 rounded-lg border border-solid border-border bg-background"

/** Five rows at the design's 32px row height. Past that the body scrolls; the card does not grow. */
const BODY_MAX_H = "max-h-40"

/** Shared tile chrome, so the count block and the type icon read as the same object. */
const TILE_CHROME =
    "inline-flex h-5 shrink-0 items-center justify-center rounded border border-solid border-border-muted"
const TILE = `${TILE_CHROME} w-5`

/** One attachment tile: image thumbnail, else a type icon. Sized to sit inside a 32px row. */
const Attachment = ({part}: {part: FileUIPart}) => {
    const name = filePartName(part)
    const kind = fileKind(part.mediaType)
    if (kind === "image") {
        return (
            // A data: or blob: thumbnail — next/image can optimize neither.
            <img src={part.url} alt={name} title={name} className={`${TILE} object-cover`} />
        )
    }
    const Icon = kind === "audio" ? SpeakerHigh : kind === "video" ? VideoCamera : FileIcon
    return (
        <span
            role="img"
            aria-label={name}
            title={name}
            className={`${TILE} bg-secondary text-muted-foreground`}
        >
            <Icon size={12} aria-hidden />
        </span>
    )
}

/**
 * A message's files, leading the row. One file shows its own tile; several collapse into a single
 * counted block rather than a strip, so the row keeps its height and the text keeps its width no
 * matter how many files a message carries.
 */
const Attachments = ({files}: {files: FileUIPart[]}) => {
    const t = useT(chatQueuedMessagesDockCatalog)
    if (files.length === 1) return <Attachment part={files[0]} />
    const label = t("chat.queuedMessagesDock.attachmentsLabel", {count: files.length})
    return (
        <span
            role="img"
            aria-label={label}
            title={files.map(filePartName).join(", ")}
            className={`${TILE} bg-secondary text-caption font-medium tabular-nums text-muted-foreground`}
        >
            {files.length}
        </span>
    )
}

/** A quoted reply's excerpts as one tile, so the row reads as the reply, not as raw markdown. */
const QuoteTile = ({quotes}: {quotes: QuotedExcerpt[]}) => {
    const t = useT(chatQueuedMessagesDockCatalog)
    const label = t("chat.queuedMessagesDock.quotesLabel", {count: quotes.length})
    return (
        <span
            role="img"
            aria-label={label}
            title={quotes.map((q) => `${q.origin}: ${truncateQuoteText(q.text, 80)}`).join("\n")}
            // Widens to fit a count.
            className={`${TILE_CHROME} min-w-5 gap-0.5 bg-secondary px-1 text-caption font-medium tabular-nums text-muted-foreground`}
        >
            <Quotes size={12} aria-hidden />
            {quotes.length > 1 ? quotes.length : null}
        </span>
    )
}

const ROW_TEXT = cn("min-w-0 flex-1 truncate text-label font-normal", LIFT.label)

const Row = ({
    message,
    editing,
    active,
    onHover,
    touch,
    onEdit,
    onCancelEdit,
    onRemove,
    onSendNow,
    sendNowBlocked,
    SessionLink,
}: {
    message: QueuedMessage
    editing: boolean
    /** Under the pointer: the list's one gliding fill rests here (SURF-05, as the menus). */
    active: boolean
    onHover: () => void
    touch: boolean
    onEdit?: (message: QueuedMessage) => void
    onCancelEdit?: () => void
    onRemove: (id: string) => void
    onSendNow?: (id: string) => void
    sendNowBlocked: boolean
    SessionLink?: ComponentType<{sessionId: string}>
}) => {
    const t = useT(chatQueuedMessagesDockCatalog)
    // A server input is read-only: remove is its only control (`editable` already hides edit).
    const sendNow = isServerInput(message) ? undefined : onSendNow
    const childUpdate = message.kind === "child_update"
    const {quotes, text} = useMemo(() => splitQuotedMessage(message.text.trim()), [message.text])
    // A bare quote with no reply shows its excerpt instead.
    const excerpt = !text && quotes.length ? truncateQuoteText(quotes[0].text) : ""
    // A steer or promoted row is already on its way; any other waits while one is.
    const sendingThis = message.policy === "steer" || !!message.promotedExecutionId
    const files = message.fileParts ?? []
    const attachmentCount = Math.max(files.length, message.attachmentCount ?? 0)
    return (
        <div
            data-composer-inset=""
            data-glide-active={active || undefined}
            onMouseMove={touch || active ? undefined : onHover}
            // No hover fill of its own: the list's one gliding fill is the hover (as the menus).
            className={`ag-menu-row group relative flex min-h-8 flex-wrap items-center gap-1.5 rounded-sm px-2 ${
                editing ? "bg-secondary" : ""
            }`}
        >
            {childUpdate ? (
                <span className="flex min-w-0 flex-1">
                    <ChildUpdateLine update={message.childUpdate} SessionLink={SessionLink} />
                </span>
            ) : (
                <>
                    {files.length > 0 && <Attachments files={files} />}
                    {quotes.length > 0 && <QuoteTile quotes={quotes} />}
                </>
            )}
            {childUpdate ? null : text ? (
                <span title={text} className={cn(ROW_TEXT, "text-foreground")}>
                    {text}
                </span>
            ) : excerpt ? (
                <span title={quotes[0].text} className={cn(ROW_TEXT, "text-muted-foreground")}>
                    {excerpt}
                </span>
            ) : (
                <span className={cn(ROW_TEXT, "italic text-muted-foreground")}>
                    {attachmentCount
                        ? t("chat.queuedMessagesDock.attachmentsOnly")
                        : t("chat.queuedMessagesDock.emptyMessage")}
                </span>
            )}
            {/* Keep Send Now visible without hover. */}
            <span
                className={`flex shrink-0 items-center gap-0.5 transition-opacity duration-[var(--duration-fast)] motion-reduce:transition-none ${
                    editing || touch || (sendNow && message.source === "server")
                        ? "opacity-100"
                        : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"
                }`}
            >
                {/* The row being edited shows only Cancel (queued-editing). */}
                {sendNow && message.source === "server" && !editing ? (
                    // The span keeps the "why" tooltip reachable on a held button.
                    <SimpleTooltip
                        title={
                            !sendingThis && sendNowBlocked
                                ? t("chat.queuedMessagesDock.sendBlocked")
                                : undefined
                        }
                    >
                        <span className="inline-flex">
                            <Button
                                size="xs"
                                variant="ghost"
                                className="text-muted-foreground"
                                disabled={sendingThis || sendNowBlocked || !!message.saving}
                                onClick={() => sendNow(message.id)}
                            >
                                {sendingThis
                                    ? t("chat.queuedMessagesDock.sending")
                                    : t("chat.queuedMessagesDock.sendNow")}
                            </Button>
                        </span>
                    </SimpleTooltip>
                ) : null}
                {editing ? (
                    <Button
                        size="xs"
                        variant="ghost"
                        className="text-muted-foreground"
                        onClick={onCancelEdit}
                    >
                        {t("chat.queuedMessagesDock.cancel")}
                    </Button>
                ) : onEdit && message.editable !== false ? (
                    <SimpleTooltip title={t("chat.queuedMessagesDock.edit")}>
                        <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={t("chat.queuedMessagesDock.editQueued")}
                            disabled={!!message.saving}
                            className="text-muted-foreground hover:text-foreground"
                            // A failed edit comes back, not the text it would have replaced.
                            onClick={() =>
                                onEdit(
                                    message.unsavedEdit
                                        ? {
                                              ...message,
                                              text: message.unsavedEdit.text,
                                              fileParts:
                                                  message.unsavedEdit.fileParts ??
                                                  message.fileParts,
                                          }
                                        : message,
                                )
                            }
                        >
                            <PencilSimple />
                        </Button>
                    </SimpleTooltip>
                ) : null}
                {/* A local row has started, unless it is a just-sent one marked removable. */}
                {!editing && (message.removable ?? message.source !== "local") ? (
                    <SimpleTooltip title={t("chat.queuedMessagesDock.remove")}>
                        <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={t("chat.queuedMessagesDock.removeQueued")}
                            disabled={!!message.saving}
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => onRemove(message.id)}
                        >
                            <Trash />
                        </Button>
                    </SimpleTooltip>
                ) : null}
            </span>
            {message.error ? (
                <span role="alert" className="basis-full pb-1 text-meta text-destructive">
                    {message.error}
                </span>
            ) : null}
        </div>
    )
}

export interface QueuedMessagesDockProps {
    /** Held messages in FIFO order — index 0 is released first. */
    queued: QueuedMessage[]
    onRemove: (id: string) => void
    onSendNow?: (id: string) => void
    /** A stop is already carrying one message into the next turn, so Send Now waits for it. */
    sendNowBlocked?: boolean
    /** Hand a row's content to the host's composer. Omit on surfaces without an editable input. */
    onEdit?: (message: QueuedMessage) => void
    /** Abandon the edit; the host puts the stashed draft back. */
    onCancelEdit?: () => void
    /** Id of the row the composer is currently editing. */
    editingId?: string | null
    /** Invisibly extended tap area; the chrome stays identical. */
    touch?: boolean
    /** Names and links the child session of a child update row. Omitted: a plain label shows. */
    SessionLink?: ComponentType<{sessionId: string}>
    className?: string
}

const QueuedMessagesDock = ({
    queued,
    onRemove,
    onSendNow,
    sendNowBlocked = false,
    onEdit,
    onCancelEdit,
    editingId = null,
    touch = false,
    SessionLink,
    className = "",
}: QueuedMessagesDockProps) => {
    const t = useT(chatQueuedMessagesDockCatalog)
    const phone = useIsPhone()
    const [collapsed, setCollapsed] = useState(false)
    const [hovered, setHovered] = useState<string | null>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    const countRef = useRef(queued.length)

    // Messages append at the tail, so past the scroll cap a new one lands out of sight and Enter
    // looks like it did nothing. Follow the tail on growth only — never on a removal, which would
    // yank the list under the pointer that just removed something.
    useEffect(() => {
        const grew = queued.length > countRef.current
        countRef.current = queued.length
        if (!grew || collapsed) return
        const body = bodyRef.current
        if (body) body.scrollTop = body.scrollHeight
    }, [queued.length, collapsed])

    const editingMissingRow = !!editingId && !queued.some((message) => message.id === editingId)

    return (
        <LiftSurface phone={phone}>
            <div data-dock-surface className={`${CARD_SURFACE} ${className}`}>
                {/* The same header as `DockShell`, so the mark and name stay put when docks change. */}
                <div
                    className={cn(
                        "flex min-h-11 items-center gap-2 px-3 pt-2.5",
                        collapsed ? "pb-2.5" : "pb-1.5",
                        "in-data-[phone-scale]:pb-1 in-data-[phone-scale]:pr-1.5 in-data-[phone-scale]:pt-2",
                    )}
                >
                    <IconTile aria-hidden>
                        <Hourglass />
                    </IconTile>
                    <span className={cn("min-w-0 truncate text-label text-foreground", LIFT.label)}>
                        {t("chat.queuedMessagesDock.queuedCount", {count: queued.length})}
                    </span>
                    <span className="flex-1" />
                    {/* Not `CollapseToggleButton`: it carries a tooltip, and a caret in a two-item
                        header does not need explaining. Its label helper still applies. */}
                    <Button
                        size="icon-xs"
                        variant="ghost"
                        // The label says the state; aria-expanded would pin the kit's open fill.
                        aria-label={getCollapseLabel(collapsed)}
                        className="text-muted-foreground hover:text-foreground in-data-[phone-scale]:size-8"
                        onClick={() => setCollapsed((c) => !c)}
                    >
                        {/* MICRO-01: points up while the list is open. */}
                        <span className="ag-caret flex" data-open={!collapsed}>
                            <CaretDown className="size-3 in-data-[phone-scale]:size-4.5" />
                        </span>
                    </Button>
                </div>
                {editingMissingRow ? (
                    <div className="flex items-center gap-2 px-3 pb-2 text-meta text-muted-foreground">
                        <span className="flex-1">
                            {t("chat.queuedMessagesDock.noLongerQueued")}
                        </span>
                        <Button size="sm" variant="ghost" onClick={onCancelEdit}>
                            {t("chat.queuedMessagesDock.cancelEditing")}
                        </Button>
                    </div>
                ) : null}
                {/* The composer sits directly below, so a hard mount/unmount teleports it by the
                    body's full height. `HeightCollapse` is the app's one collapse primitive — the same
                    motion as the accordion sections and the sibling docks — and it owns aria-hidden
                    + inert while shut, so the rows are unreachable when they are not visible. */}
                <HeightCollapse open={!collapsed} durationMs={200} fade>
                    <div
                        ref={bodyRef}
                        onMouseLeave={() => setHovered(null)}
                        className={`${BODY_MAX_H} overflow-y-auto px-1 pb-1`}
                    >
                        {touch ? null : <MenuGlide rest={false} />}
                        {queued.map((message) => (
                            <Row
                                // The send's id: the server copy takes over the just-sent row in place.
                                key={message.clientId ?? message.id}
                                message={message}
                                editing={message.id === editingId}
                                active={hovered === (message.clientId ?? message.id)}
                                onHover={() => setHovered(message.clientId ?? message.id)}
                                touch={touch}
                                onEdit={onEdit}
                                onCancelEdit={onCancelEdit}
                                onRemove={onRemove}
                                onSendNow={onSendNow}
                                sendNowBlocked={sendNowBlocked}
                                SessionLink={SessionLink}
                            />
                        ))}
                    </div>
                </HeightCollapse>
            </div>
        </LiftSurface>
    )
}

export default memo(QueuedMessagesDock)
