import {useEffect, useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import uiChatInputCatalog from "@agenta/i18n/catalogs/ui.chatInput"
import {shortcutAria} from "@agenta/shared/utils"
import {Button, Kbd, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {useLexicalComposerContext} from "@lexical/react/LexicalComposerContext"
import {CircleNotch, Stop} from "@phosphor-icons/react"

import {$isBlankMessage, submitEditorAsMarkdown, type SubmitHandler} from "../assets/submit"
import {ComposerSendButton} from "../ComposerSendButton"

interface SendButtonProps {
    onSubmit: SubmitHandler
    /** Keep enabled even with empty text (e.g. attachments are queued) — sends an empty message. */
    forceEnabled?: boolean
    disabled?: boolean
    /** Tooltip shown when a caller blocks submit. */
    disabledReason?: ReactNode
    /** What Send does, when it does more than send ("Send and skip 2 requests in this chat"). */
    label?: string
    /** A run is in flight: an empty composer shows Stop, a draft shows Send (which queues). */
    streaming?: boolean
    stopping?: boolean
    /** Request a durable stop — required for the `streaming` state. */
    onStop?: () => void
    /** Additional submit choices shown beside Stop while a run is active. */
    busyActions?: {label: string; onSubmit: SubmitHandler}[]
    /** The send is in flight; see ComposerSendButton. */
    sending?: boolean
    /** Name the keys in a tooltip; touch has no hardware Enter to name. */
    keyTip?: boolean
}

/** The tooltip lifts its text; a cap stays in the middle. */
const KEY_CAP = "[translate:0_var(--lift-meta)]"

/** Circular send button. Mirrors the Cmd/Ctrl+Enter path via the shared submit helper.
 * During a run it is Stop when the composer is empty and Send when it holds a draft. */
export function SendButton({
    onSubmit,
    forceEnabled,
    disabled,
    disabledReason,
    label,
    streaming,
    stopping,
    onStop,
    busyActions,
    sending,
    keyTip,
}: SendButtonProps) {
    const t = useT(uiChatInputCatalog)
    const [editor] = useLexicalComposerContext()
    const [empty, setEmpty] = useState(true)

    useEffect(() => {
        return editor.registerUpdateListener(({editorState}) => {
            editorState.read(() => setEmpty($isBlankMessage()))
        })
    }, [editor])

    const handleClick = () => {
        if (disabled) return
        submitEditorAsMarkdown(editor, onSubmit, forceEnabled)
    }

    const hasDraft = !empty || !!forceEnabled
    if (streaming || busyActions?.length) {
        // A Stop square while the run goes on; the transcript shows the progress.
        return (
            <span className="inline-flex items-center gap-1">
                {busyActions?.map((action) => (
                    <Button
                        key={action.label}
                        size="sm"
                        variant="ghost"
                        disabled={disabled || (empty && !forceEnabled)}
                        onClick={() =>
                            submitEditorAsMarkdown(editor, action.onSubmit, forceEnabled)
                        }
                    >
                        {action.label}
                    </Button>
                ))}
                {streaming && !hasDraft ? (
                    // Send becomes Stop while the agent runs (MICRO-03); a spinner while it stops.
                    <SendTip
                        content={stopping ? t("ui.chatInput.stopping") : t("ui.chatInput.stop")}
                    >
                        <Button
                            size="icon-sm"
                            variant="outline"
                            aria-label={
                                stopping ? t("ui.chatInput.stopping") : t("ui.chatInput.stop")
                            }
                            aria-keyshortcuts={shortcutAria("run.stop")}
                            onClick={onStop}
                            disabled={stopping}
                            className="disabled:opacity-100"
                        >
                            {stopping ? (
                                <CircleNotch className="size-3.5 animate-spin text-muted-foreground" />
                            ) : (
                                <Stop weight="fill" className="size-3.5 text-foreground" />
                            )}
                        </Button>
                    </SendTip>
                ) : null}
                {hasDraft ? (
                    // During a run, Send queues the draft for when the turn ends.
                    <SendTip
                        content={
                            sending ? (
                                t("ui.chatInput.sending")
                            ) : disabled && disabledReason ? (
                                disabledReason
                            ) : (
                                <span className="flex items-center gap-1.5">
                                    {t("ui.chatInput.queue")}
                                    <Kbd className={KEY_CAP}>↵</Kbd>
                                    <span className="opacity-60">
                                        {t("ui.chatInput.queueHint")}
                                    </span>
                                </span>
                            )
                        }
                    >
                        <ComposerSendButton
                            onClick={handleClick}
                            disabled={disabled}
                            sending={sending}
                        />
                    </SendTip>
                ) : null}
            </span>
        )
    }

    const sendDisabled = disabled || (empty && !forceEnabled)
    const button = (
        <ComposerSendButton
            onClick={handleClick}
            disabled={sendDisabled}
            blocked={disabled}
            sending={sending}
        />
    )
    const blockedTip = sendDisabled && disabledReason ? disabledReason : null
    if (sending) return <SendTip content={t("ui.chatInput.sending")}>{button}</SendTip>
    if (!blockedTip && !keyTip) return button

    return (
        <SendTip
            content={
                blockedTip ?? (
                    <span className="flex items-center gap-1.5">
                        {label ?? t("ui.chatInput.send")}
                        <Kbd className={KEY_CAP}>↵</Kbd>
                        <span className="opacity-60">{t("ui.chatInput.newline")}</span>
                        <Kbd className={KEY_CAP}>⇧</Kbd>
                        <Kbd className={KEY_CAP}>↵</Kbd>
                    </span>
                )
            }
        >
            {button}
        </SendTip>
    )
}

/** The action's tooltip, as the board: flush with the button's end, no arrow, a fade. */
function SendTip({content, children}: {content: ReactNode; children: ReactNode}) {
    // The span keeps the tooltip reachable: a disabled button emits no pointer events.
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <span className="inline-flex">{children}</span>
                </TooltipTrigger>
                <TooltipContent
                    side="top"
                    align="end"
                    sideOffset={6}
                    arrow={false}
                    className="ag-tip-fade"
                >
                    {content}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
