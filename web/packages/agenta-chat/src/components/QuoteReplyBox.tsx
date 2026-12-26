import {lazy, Suspense, useRef, type KeyboardEvent} from "react"

import type {QuoteNoteBoxProps} from "@agenta/editor/quote-selection"
import type {RichChatInputHandle} from "@agenta/editor/rich-chat-input"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import uiQuoteSelectionCatalog from "@agenta/i18n/catalogs/ui.quoteSelection"
import {useIsTouch} from "@agenta/ui/hooks"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {Button, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {ArrowUp} from "@phosphor-icons/react"

import {useComposerDictation} from "../hooks/useComposerDictation"

import {ComposerRecorder} from "./composer/ComposerRecorder"
import {MicButton} from "./composer/MicButton"
import {QuoteBlock} from "./composer/QuoteBlock"

const RichChatInput = lazy(() =>
    import("@agenta/editor/rich-chat-input").then((m) => ({default: m.RichChatInput})),
)

/** "Ask about a part": the composer's own box for one quote, without the plus and the model. */
export const QuoteReplyBox = ({quote, onStage, onSend, initialNote}: QuoteNoteBoxProps) => {
    const t = useT(uiQuoteSelectionCatalog, chatChatComposerCatalog)
    const touch = useIsTouch()
    const inputRef = useRef<RichChatInputHandle>(null)
    const rootRef = useRef<HTMLDivElement>(null)
    const dictation = useComposerDictation({inputRef, rootRef, enabled: true})
    const note = () => inputRef.current?.getMarkdown() ?? ""
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return
        // Before the field, where this chord is a new line.
        event.preventDefault()
        event.stopPropagation()
        onSend(note())
    }
    const send = (
        <Button
            size={touch ? "icon-sm" : "icon-xs"}
            className="rounded-md"
            aria-label={t("ui.quoteSelection.addToMessage")}
            aria-keyshortcuts="Enter"
            onClick={() => onStage(note())}
        >
            <ArrowUp className={touch ? "size-4" : "size-3.5"} />
        </Button>
    )
    return (
        <div ref={rootRef} onKeyDownCapture={onKeyDown}>
            {/* The box keeps its height while the editor loads. */}
            <Suspense fallback={<div className="h-33.5" />}>
                <RichChatInput
                    ref={inputRef}
                    autoFocus
                    className="ag-composer-bare"
                    placeholder={t("ui.quoteSelection.askAboutPart")}
                    ariaLabel={t("ui.quoteSelection.askAboutPart")}
                    initialMarkdown={initialNote}
                    maxHeightClassName="max-h-32"
                    dictating={dictation.recording}
                    // Refused, so the field is not cleared: that would take the focus back.
                    onSubmit={(text) => {
                        onStage(text)
                        return false
                    }}
                    sendForceEnabled
                    hideSendButton
                    header={
                        <div className={touch ? undefined : "px-2 pt-2"}>
                            <QuoteBlock
                                quote={quote}
                                from={t("ui.quoteSelection.agentReply")}
                                oneLine
                            />
                        </div>
                    }
                    beforeSend={
                        dictation.supported ? (
                            <MicButton
                                small={!touch}
                                keyTip={!touch}
                                label={t("chat.chatComposer.dictate")}
                                onStart={dictation.start}
                            />
                        ) : null
                    }
                    trailing={
                        touch ? (
                            send
                        ) : (
                            <TooltipProvider delayDuration={400}>
                                <Tooltip>
                                    <TooltipTrigger asChild>{send}</TooltipTrigger>
                                    <TooltipContent>
                                        <span className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1">
                                            {t("ui.quoteSelection.addToMessage")}
                                            <ShortcutKeys
                                                chord={{key: "↵"}}
                                                tone="inverse"
                                                aria-hidden
                                            />
                                            {t("ui.quoteSelection.sendNow")}
                                            <ShortcutKeys
                                                chord={{modifiers: ["mod"], key: "↵"}}
                                                tone="inverse"
                                                aria-hidden
                                            />
                                        </span>
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )
                    }
                    takeover={
                        dictation.recording ? (
                            <ComposerRecorder
                                small={!touch}
                                startedAt={dictation.startedAt}
                                analyserRef={dictation.analyserRef}
                                compact
                                keyTips={!touch}
                                onCancel={dictation.cancel}
                                onDone={dictation.done}
                            />
                        ) : undefined
                    }
                />
            </Suspense>
            {dictation.error ? (
                <p role="alert" className="m-0 px-3.5 pb-2 text-meta text-destructive">
                    {dictation.error}
                </p>
            ) : null}
        </div>
    )
}
