import {useRef, type RefObject} from "react"

import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {CaretDownIcon as CaretDown} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"

import {ComposerPopover} from "./ComposerPopover"
import {currentModel, ModelList, useModelList, type ComposerModel} from "./ModelList"

/** The model button and its menu. A phone has neither: its models are in the + sheet. */
export function ComposerModelMenu({
    model,
    open,
    onOpenChange,
    anchorRef,
    touch,
    disabled,
}: {
    model: ComposerModel
    open: boolean
    onOpenChange: (open: boolean) => void
    anchorRef: RefObject<HTMLElement | null>
    touch: boolean
    disabled?: boolean
}) {
    const t = useT(chatChatComposerCatalog)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const close = () => onOpenChange(false)
    const list = useModelList({model, open, onClose: close})
    const {label, Logo} = currentModel(model)
    const {onAddProvider} = model

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                disabled={disabled}
                onClick={() => onOpenChange(!open)}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label={t("chat.chatComposer.modelButton", {model: label})}
                data-state={open ? "open" : "closed"}
                className="inline-flex h-7 min-w-0 max-w-55 shrink cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent pl-2 pr-1.5 text-label font-medium text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
                {Logo ? <Logo aria-hidden className="size-3.5 shrink-0 text-foreground" /> : null}
                <span className={cn("min-w-0 truncate", LIFT.label)}>{label}</span>
                {/* The span turns, so the caret's own nudge turns with it. */}
                <span className="ag-caret flex shrink-0">
                    <CaretDown aria-hidden className="size-3" />
                </span>
            </button>
            <ComposerPopover
                open={open}
                onOpenChange={onOpenChange}
                anchorRef={anchorRef}
                triggerRef={triggerRef}
                phone={false}
                title={t("chat.chatComposer.models")}
                focusList={() => listRef.current?.focus()}
                onEscapeKeyDown={(event) => {
                    if (list.clearFilter()) event.preventDefault()
                }}
            >
                <ModelList
                    list={list}
                    touch={touch}
                    escHint={!touch}
                    listRef={listRef}
                    onAddProvider={
                        onAddProvider
                            ? () => {
                                  close()
                                  onAddProvider()
                              }
                            : undefined
                    }
                />
            </ComposerPopover>
        </>
    )
}
