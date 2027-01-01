import {
    Fragment,
    useLayoutEffect,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    type Ref,
} from "react"

import {PHONE_ROW_ICON} from "@agenta/editor/palette"
import {useT} from "@agenta/i18n"
import chatChatComposerCatalog from "@agenta/i18n/catalogs/chat.chatComposer"
import {CaretLeftIcon as CaretLeft, CaretRightIcon as CaretRight} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, MenuGlide, MenuSheet} from "@agenta/ui/ui"
import {Cpu} from "@phosphor-icons/react"
import {flushSync} from "react-dom"

import {
    PLUS_ROW,
    PlusButton,
    PlusRowBody,
    usePlusFocus,
    usePlusRows,
    type ComposerPlusActions,
} from "./ComposerPlusMenu"
import {currentModel, ModelList, useModelList, type ComposerModel} from "./ModelList"
import {useSettledTaps} from "./useSettledTaps"

/** What the sheet shows: what to add, or the models. */
export type PlusSheetLevel = "add" | "model"

const NO_MODEL: ComposerModel = {groups: [], value: null, onPick: () => undefined}

/** Arrow keys, Home and End move between the sheet's enabled rows, as in the desktop menu. */
function moveRowFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"]
    if (!keys.includes(event.key)) return
    const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
    )
    if (rows.length === 0) return
    event.preventDefault()
    const at = rows.findIndex((row) => row === document.activeElement)
    const next =
        event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : (at + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
    rows[at === -1 && event.key === "ArrowUp" ? rows.length - 1 : next]?.focus()
}

/** The `+` on a phone: one bottom sheet with the files, the mention and, one level in, the models. */
export function ComposerPlusSheet({
    actions,
    model,
    level,
    onLevelChange,
    disabled,
}: {
    actions: ComposerPlusActions
    /** Omitted: the host has no model to pick, and the sheet no Model row. */
    model?: ComposerModel
    /** Null while the sheet is shut. */
    level: PlusSheetLevel | null
    onLevelChange: (level: PlusSheetLevel | null) => void
    disabled?: boolean
}) {
    const t = useT(chatChatComposerCatalog)
    const groups = usePlusRows(actions)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const modelRowRef = useRef<HTMLButtonElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const [activeKey, setActiveKey] = useState<string | null>(null)
    // Opened from the Model row: Esc then goes back to it. `/model` has no row to go back to.
    const steppedIn = useRef(false)
    // The sheet slides out with what it showed.
    const [shown, setShown] = useState<PlusSheetLevel>("add")
    if (level && level !== shown) setShown(level)

    const taps = useSettledTaps(level)
    // `/model` or "Switch model" can turn an open sheet to the models: the keys go to the list.
    const wasOpen = useRef(false)
    useLayoutEffect(() => {
        if (wasOpen.current && level === "model") listRef.current?.focus()
        wasOpen.current = level !== null
    }, [level])

    const close = () => onLevelChange(null)
    const list = useModelList({model: model ?? NO_MODEL, open: level === "model", onClose: close})
    const {pickRow, returnFocus} = usePlusFocus(triggerRef)

    const toModels = () => {
        steppedIn.current = true
        // At once: the sheet would take the focus back from a row that is gone.
        flushSync(() => onLevelChange("model"))
    }
    const toAdd = () => {
        steppedIn.current = false
        flushSync(() => onLevelChange("add"))
        modelRowRef.current?.focus()
    }

    if (groups.length === 0 && !model) return null

    const onAddProvider = model?.onAddProvider
    const row = (
        key: string,
        body: ReactNode,
        props: {onClick: () => void; disabled?: boolean; opensList?: boolean},
        ref?: Ref<HTMLButtonElement>,
    ) => (
        <button
            key={key}
            ref={ref}
            type="button"
            role="menuitem"
            aria-haspopup={props.opensList ? "listbox" : undefined}
            disabled={props.disabled}
            data-disabled={props.disabled || undefined}
            data-glide-active={activeKey === key || undefined}
            onFocus={() => setActiveKey(key)}
            onPointerMove={() => !props.disabled && setActiveKey(key)}
            onClick={props.onClick}
            className={cn(PLUS_ROW, "border-0 bg-transparent")}
        >
            {body}
        </button>
    )
    const modelRow = model
        ? row(
              "model",
              <>
                  <span
                      className={cn(
                          "flex shrink-0 items-center justify-center text-muted-foreground",
                          PHONE_ROW_ICON,
                      )}
                  >
                      <Cpu aria-hidden />
                  </span>
                  <span
                      className={cn(
                          "min-w-0 flex-1 truncate text-label font-medium text-foreground",
                          LIFT.label,
                      )}
                  >
                      {t("chat.chatComposer.model")}
                  </span>
                  <span
                      className={cn(
                          "max-w-1/2 truncate text-meta text-muted-foreground",
                          LIFT.meta,
                      )}
                  >
                      {currentModel(model).label}
                  </span>
                  <CaretRight aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
              </>,
              {onClick: toModels, opensList: true},
              modelRowRef,
          )
        : null

    return (
        <>
            <PlusButton
                ref={triggerRef}
                open={level !== null}
                disabled={disabled}
                aria-haspopup="menu"
                aria-expanded={level !== null}
                onClick={() => onLevelChange("add")}
            />
            <MenuSheet
                open={level !== null}
                onOpenChange={(next) => {
                    if (!next && !taps.settling()) close()
                }}
                title={t(shown === "model" ? "chat.chatComposer.model" : "chat.chatComposer.add")}
                onOpenAutoFocus={(event) => {
                    if (level !== "model") return
                    event.preventDefault()
                    listRef.current?.focus()
                }}
                // Esc clears a filter, then goes back one level, then closes.
                onEscapeKeyDown={(event) => {
                    event.preventDefault()
                    if (level === "model" && list.clearFilter()) return
                    if (level === "model" && steppedIn.current) toAdd()
                    else close()
                }}
                onCloseAutoFocus={(event) => {
                    steppedIn.current = false
                    returnFocus(event)
                }}
            >
                <div {...taps.guards} className="flex min-h-0 flex-col">
                    {shown === "model" && model ? (
                        <>
                            <div className="flex h-11 shrink-0 items-center gap-1 pl-1 pr-3 text-foreground">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("chat.chatComposer.backToAdd")}
                                    onClick={toAdd}
                                    className="relative size-8 rounded-md after:absolute after:-inset-1.5 after:content-['']"
                                >
                                    <CaretLeft className="size-4.5" />
                                </Button>
                                <span className={cn("min-w-0 truncate text-title", LIFT.title)}>
                                    {t("chat.chatComposer.model")}
                                </span>
                            </div>
                            <ModelList
                                sheet
                                list={list}
                                touch
                                escHint={false}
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
                        </>
                    ) : (
                        <div
                            role="menu"
                            aria-label={t("chat.chatComposer.add")}
                            className="relative flex flex-col gap-1 px-1"
                            onKeyDown={moveRowFocus}
                        >
                            <MenuGlide />
                            {groups.map((group, index) => (
                                <Fragment key={group.key}>
                                    {index > 0 ? <Divider /> : null}
                                    {group.rows.map((entry) =>
                                        row(entry.key, <PlusRowBody row={entry} />, {
                                            disabled: entry.disabled,
                                            onClick: () => {
                                                close()
                                                pickRow(entry)
                                            },
                                        }),
                                    )}
                                </Fragment>
                            ))}
                            {/* The last row, in the field's group. */}
                            {modelRow && groups.length > 0 && groups.at(-1)?.key !== "field" ? (
                                <Divider />
                            ) : null}
                            {modelRow}
                        </div>
                    )}
                </div>
            </MenuSheet>
        </>
    )
}

const Divider = () => <div role="separator" className="-mx-2 my-1 h-px bg-border-muted" />
