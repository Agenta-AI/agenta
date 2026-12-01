import type {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {SimpleTooltip} from "@agenta/ui/composed"
import {PhoneScreenHeader} from "@agenta/ui/phone"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {
    ArrowSquareOut,
    ArrowsInSimple,
    ArrowsLeftRight,
    ArrowsOutSimple,
    CaretDown,
    CaretLeft,
    Plus,
    X,
} from "@phosphor-icons/react"
import Link from "next/link"
import Router from "next/router"

import {cn} from "@/lib/utils"

import {SplitCaretMenu} from "./SplitCaretMenu"
import {openInNewTab} from "./swapToAgent"
import type {BuilderChatRow} from "./useBuilderChatList"
import {useChatAgeLabel} from "./useChatAgeLabel"

export const TITLE_MENU_CHATS = 5

const headerClass =
    "flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted pr-2"

/**
 * The builder panel header: the chat title as a menu of the latest chats about this agent and
 * "Chat history", or the back arrow of the history; then "+", "Open in the builder" and close.
 * On a phone (M04, M06) the builder is already full screen: the phone header has the back arrow
 * (to the session, or from the history to the chat), the title menu and "+", with no "Open in
 * the builder" and no close.
 */
export const BuilderHeader = ({
    title,
    isHistory,
    menuRows,
    onBack,
    onOpenChat,
    onOpenHistory,
    onNewChat,
    openInBuilderHref,
    expand,
    onClose,
    phone = false,
    backTitle,
}: {
    title: string
    /** The history shows: a back arrow and "Chat history" take the title's place. */
    isHistory: boolean
    menuRows: readonly BuilderChatRow[]
    onBack: () => void
    onOpenChat: (sessionId: string) => void
    onOpenHistory: () => void
    onNewChat: () => void
    /** Null while the panel picks the chat. */
    openInBuilderHref: string | null
    /** Fills the page with the pane in place of the link to the builder page. */
    expand?: {full: boolean; onToggle: () => void}
    onClose: () => void
    /** The builder covers a phone screen: the phone header, with 44 px controls. */
    phone?: boolean
    /** On a phone, the screen the back arrow of the chat returns to ("Session"). */
    backTitle?: string
}) => {
    const t = useT(builderPanelCatalog)
    const age = useChatAgeLabel()
    const now = Date.now()
    const iconButton = (label: string, icon: ReactNode, onClick: () => void) => (
        <SimpleTooltip title={label}>
            <Button
                variant="ghost"
                size="icon-compact"
                aria-label={label}
                onClick={onClick}
                className="shrink-0"
            >
                {icon}
            </Button>
        </SimpleTooltip>
    )
    const titleMenu = (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    data-testid="builder-chat-title"
                    className={cn(
                        // Weight 500 (TYPE-05); the kit's 28 px control on a wide window.
                        "flex min-w-0 max-w-full cursor-pointer items-center gap-2 border-0 bg-transparent font-medium text-foreground hover:bg-accent",
                        phone
                            ? "h-11 rounded-lg px-2 text-base leading-5"
                            : "h-control-sm rounded-md px-2 text-label",
                    )}
                >
                    <BuilderIcon size={14} className="shrink-0" />
                    <span className="min-w-0 truncate" title={title}>
                        {title}
                    </span>
                    <CaretDown
                        aria-hidden
                        size={12}
                        className="ag-caret shrink-0 text-muted-foreground"
                    />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[280px]">
                {menuRows.map((row) => (
                    <DropdownMenuItem
                        key={row.session_id}
                        onSelect={() => onOpenChat(row.session_id)}
                        className={cn("gap-2", phone && "min-h-11")}
                    >
                        <span className="min-w-0 flex-1 truncate">
                            {row.name?.trim() || t("builder.panel.untitledChat")}
                        </span>
                        <span className="shrink-0 text-meta text-muted-foreground">
                            {age(row.updated_at, now)}
                        </span>
                    </DropdownMenuItem>
                ))}
                {menuRows.length ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={onOpenHistory} className={cn(phone && "min-h-11")}>
                    {t("builder.panel.chatHistory")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
    if (phone) {
        const newChat = iconButton(t("builder.panel.newChat"), <Plus aria-hidden />, onNewChat)
        return (
            <PhoneScreenHeader
                title={isHistory ? t("builder.panel.chatHistory") : titleMenu}
                onBack={isHistory ? onBack : onClose}
                backTitle={isHistory ? t("builder.panel.chat") : backTitle}
                backLabel={isHistory ? t("builder.panel.backToChat") : undefined}
                trailing={newChat}
            />
        )
    }
    return (
        <div
            // The title's icon on the pane's 24 px line (16 + the control's 8 px padding).
            className={cn(headerClass, isHistory ? "pl-1.5" : "pl-4")}
            data-testid="builder-panel-header"
        >
            {isHistory ? (
                <>
                    {iconButton(t("builder.panel.back"), <CaretLeft aria-hidden />, onBack)}
                    <span className="min-w-0 flex-1 truncate text-label text-foreground">
                        {t("builder.panel.chatHistory")}
                    </span>
                </>
            ) : (
                <div className="flex min-w-0 flex-1">{titleMenu}</div>
            )}
            {iconButton(t("builder.panel.newChat"), <Plus aria-hidden />, onNewChat)}
            {expand ? (
                <SimpleTooltip
                    title={
                        expand.full ? t("builder.panel.exitFull") : t("builder.panel.expandFull")
                    }
                >
                    <Button
                        variant="ghost"
                        size="icon-compact"
                        className="shrink-0"
                        aria-label={
                            expand.full
                                ? t("builder.panel.exitFull")
                                : t("builder.panel.expandFull")
                        }
                        aria-pressed={expand.full}
                        onClick={expand.onToggle}
                        data-testid="builder-expand-full"
                    >
                        {expand.full ? (
                            <ArrowsInSimple aria-hidden />
                        ) : (
                            <ArrowsOutSimple aria-hidden />
                        )}
                    </Button>
                </SimpleTooltip>
            ) : openInBuilderHref ? (
                <SimpleTooltip title={t("builder.panel.openInBuilder")}>
                    <Button
                        asChild
                        variant="ghost"
                        size="icon-compact"
                        className="shrink-0"
                        aria-label={t("builder.panel.openInBuilder")}
                    >
                        <Link href={openInBuilderHref} data-testid="builder-open-in-builder">
                            <ArrowsOutSimple aria-hidden />
                        </Link>
                    </Button>
                </SimpleTooltip>
            ) : null}
            {/* Beside the icon on every Builder panel (design D10): the builder page in place or
                in a new tab, on this chat. */}
            {openInBuilderHref ? (
                <SplitCaretMenu
                    label={t("builder.panel.swapOrOpen")}
                    testId="builder-panel-split-menu"
                    items={[
                        {
                            key: "swap",
                            icon: <ArrowsLeftRight aria-hidden />,
                            label: t("builder.panel.swapWithChat"),
                            onSelect: () => void Router.push(openInBuilderHref),
                        },
                        {
                            key: "new-tab",
                            icon: <ArrowSquareOut aria-hidden />,
                            label: t("builder.panel.openBuilderInNewTab"),
                            onSelect: () => openInNewTab(openInBuilderHref),
                        },
                    ]}
                />
            ) : null}
            {iconButton(t("builder.panel.close"), <X aria-hidden />, onClose)}
        </div>
    )
}
