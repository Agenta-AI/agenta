import * as React from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {CircleNotch, Eye, EyeSlash, X} from "@phosphor-icons/react"

import {cn} from "../../foundation/utils/cn"
import {MagnifyingGlassIcon as MagnifyingGlass} from "../../icons/centred-icons"
import {type InputProps, Textarea, type TextareaProps, inputVariants} from "../../primitives/input"
import {SimpleTooltip} from "../feedback/simple-tooltip"

/**
 * Compositions over the Input primitive, covering the antd features shadcn's Input
 * deliberately doesn't have. Current shadcn source style throughout: no `forwardRef`
 * (React 19 passes `ref` as a prop) and a `data-slot` on each root.
 */

/**
 * InputAffix — input with prefix/suffix and/or a clear button (replaces antd's
 * prefix/suffix + allowClear). The wrapper carries the border/bg and the input sits
 * borderless inside it, which is the same structure antd uses, so affixed and unaffixed
 * inputs line up.
 */
export interface InputAffixProps extends Omit<InputProps, "prefix"> {
    prefix?: React.ReactNode
    suffix?: React.ReactNode
    allowClear?: boolean
    /**
     * Value-first change callback (the Radix/shadcn idiom). Fires on typing AND on clear,
     * so a controlled caller needs only this one prop — nothing has to fabricate a
     * synthetic `change` event to report a clear through `onChange`.
     */
    onValueChange?: (value: string) => void
    /** Fired in addition to `onValueChange("")` when the clear button is pressed. */
    onClear?: () => void
}

export function InputAffix({
    className,
    variant,
    size: sizeProp,
    prefix,
    suffix,
    allowClear,
    onClear,
    onChange,
    onValueChange,
    disabled,
    value,
    defaultValue,
    ref,
    onKeyDown,
    ...rest
}: InputAffixProps) {
    const t = useT(uiControlsCatalog)
    const size = sizeProp ?? "default"
    const innerRef = React.useRef<HTMLInputElement | null>(null)

    // Mirror an uncontrolled value in state so `hasValue` comes from React data rather
    // than a DOM read during render.
    const isControlled = value !== undefined
    const [innerValue, setInnerValue] = React.useState(defaultValue ?? "")
    const currentValue = isControlled ? value : innerValue
    const hasValue = String(currentValue ?? "").length > 0
    const showClear = Boolean(allowClear) && hasValue && !disabled

    const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        if (!isControlled) setInnerValue(event.target.value)
        onChange?.(event)
        onValueChange?.(event.target.value)
    }

    const handleClear = () => {
        const el = innerRef.current
        if (!isControlled) {
            setInnerValue("")
            if (el) el.value = ""
        }
        // A clear is just "the value is now empty" — no event forgery required.
        onValueChange?.("")
        onClear?.()
        el?.focus()
    }

    // Escape clears a filled clearable input first; the next Escape reaches the container.
    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event)
        if (event.key !== "Escape" || !showClear || event.defaultPrevented) return
        if (event.isPropagationStopped()) return
        event.preventDefault()
        event.stopPropagation()
        handleClear()
    }

    return (
        <span
            data-slot="input-affix"
            className={cn(
                inputVariants({variant, size}),
                "inline-flex items-center",
                size === "compact-search" ? "gap-1.5" : "gap-2",
                className,
            )}
        >
            {prefix ? (
                <span className="flex shrink-0 items-center text-muted-foreground">{prefix}</span>
            ) : null}
            <input
                ref={(node) => {
                    innerRef.current = node
                    if (typeof ref === "function") ref(node)
                    else if (ref) ref.current = node
                }}
                disabled={disabled}
                {...(isControlled ? {value} : {defaultValue})}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                className={cn(
                    "min-w-0 flex-1 border-0 bg-transparent p-0 font-[inherit] text-field-md font-normal text-foreground outline-none placeholder:text-muted-foreground",
                )}
                {...rest}
            />
            {suffix ? (
                <span className="flex shrink-0 items-center text-muted-foreground">{suffix}</span>
            ) : null}
            {showClear ? (
                <button
                    type="button"
                    tabIndex={-1}
                    onClick={handleClear}
                    aria-label={t("ui.controls.clearInput")}
                    className="flex shrink-0 items-center border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                >
                    <X size={14} />
                </button>
            ) : null}
        </span>
    )
}

/**
 * SearchInput — a prefixed, clearable input.
 *
 * NOT a reproduction of antd's `Input.Search`, which also renders a trailing search
 * button; that button was deliberately dropped.
 */
export interface SearchInputProps extends InputAffixProps {
    /** A search runs: a spinner at the end, before the ×. */
    loading?: boolean
}

export function SearchInput({prefix, loading = false, ...props}: SearchInputProps) {
    const size = props.size === "compact-search" ? 14 : 16
    return (
        <InputAffix
            data-slot="search-input"
            aria-busy={loading || undefined}
            prefix={prefix ?? <MagnifyingGlass size={size} className="text-foreground" />}
            suffix={loading ? <CircleNotch size={14} className="animate-spin" /> : undefined}
            allowClear
            {...props}
        />
    )
}

/** PasswordInput — input with a show/hide toggle (replaces antd Input.Password). */
export function PasswordInput(props: InputAffixProps) {
    const t = useT(uiControlsCatalog)
    const [show, setShow] = React.useState(false)
    return (
        <InputAffix
            data-slot="password-input"
            type={show ? "text" : "password"}
            suffix={
                <SimpleTooltip
                    title={show ? t("ui.controls.hideValue") : t("ui.controls.showValue")}
                >
                    <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setShow((s) => !s)}
                        aria-label={show ? t("ui.controls.hideValue") : t("ui.controls.showValue")}
                        className="flex items-center border-0 bg-transparent p-0 text-muted-foreground hover:text-foreground"
                    >
                        {show ? <EyeSlash size={14} /> : <Eye size={14} />}
                    </button>
                </SimpleTooltip>
            }
            {...props}
        />
    )
}

/** AutosizeTextarea — textarea that grows with content (replaces antd TextArea autoSize). */
export interface AutosizeTextareaProps extends TextareaProps {
    autoSize?: boolean | {minRows?: number; maxRows?: number}
    onPressEnter?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
}

/** The styles that decide how tall a textarea's text lays out. */
const MEASURED_STYLES = [
    "box-sizing",
    "width",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "word-spacing",
    "line-height",
    "text-indent",
    "text-transform",
    "white-space",
    "word-break",
    "overflow-wrap",
    "tab-size",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-top-style",
    "border-right-style",
    "border-bottom-style",
    "border-left-style",
]

let measurer: HTMLTextAreaElement | null = null

/** The class that keeps an element out of the session recording. */
const NO_CAPTURE = "ph-no-capture"

/** Measures in an off-screen copy: shrinking the live box would clamp its scroll parent. */
const contentHeight = (el: HTMLTextAreaElement, cs: CSSStyleDeclaration): number => {
    // A field kept out of the recording (a secret) is measured in place, so its text is never copied.
    if (el.closest(`.${NO_CAPTURE}`)) {
        const before = el.style.height
        el.style.height = "auto"
        const height = el.scrollHeight
        el.style.height = before
        return height
    }
    if (!measurer) {
        measurer = document.createElement("textarea")
        measurer.setAttribute("aria-hidden", "true")
        measurer.tabIndex = -1
        measurer.className = NO_CAPTURE
        measurer.style.cssText =
            "position:absolute;top:0;left:-9999px;visibility:hidden;pointer-events:none;height:0;min-height:0;max-height:none;overflow:hidden"
    }
    for (const name of MEASURED_STYLES) measurer.style.setProperty(name, cs.getPropertyValue(name))
    document.body.appendChild(measurer)
    try {
        measurer.value = el.value
        return measurer.scrollHeight
    } finally {
        measurer.value = ""
        measurer.remove()
    }
}

export function AutosizeTextarea({
    autoSize = true,
    onPressEnter,
    onKeyDown,
    onChange,
    rows,
    ref,
    className,
    ...props
}: AutosizeTextareaProps) {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null)
    // Primitives, so an inline `autoSize={{…}}` does not re-measure on every render.
    const enabled = Boolean(autoSize)
    const minRows = typeof autoSize === "object" ? autoSize.minRows : undefined
    const maxRows = typeof autoSize === "object" ? autoSize.maxRows : undefined

    const resize = React.useCallback(() => {
        const el = innerRef.current
        if (!el || !enabled) return
        const cs = getComputedStyle(el)
        // border-box: scrollHeight covers content+padding but not borders, so add those
        // back, and express row clamps as rows*line-height + padding + borders (antd's
        // arithmetic — a naive rows*line-height comes out 18px short).
        const borders = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
        const chrome = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + borders
        const lineHeight = parseFloat(cs.lineHeight) || 20
        let height = contentHeight(el, cs) + borders
        if (minRows) height = Math.max(height, minRows * lineHeight + chrome)
        if (maxRows) height = Math.min(height, maxRows * lineHeight + chrome)
        const next = `${height}px`
        if (el.style.height !== next) el.style.height = next
        el.style.overflowY = maxRows ? "auto" : "hidden"
    }, [enabled, minRows, maxRows])

    React.useLayoutEffect(resize, [resize, props.value])

    // A new width rewraps the text, also when a box mounted hidden first gets one.
    React.useEffect(() => {
        const el = innerRef.current
        if (!el || !enabled || typeof ResizeObserver === "undefined") return
        let width = el.offsetWidth
        const observer = new ResizeObserver(() => {
            if (el.offsetWidth === width) return
            width = el.offsetWidth
            resize()
        })
        observer.observe(el)
        return () => observer.disconnect()
    }, [enabled, resize])

    return (
        <Textarea
            data-slot="autosize-textarea"
            ref={(node) => {
                innerRef.current = node
                if (typeof ref === "function") ref(node)
                else if (ref) ref.current = node
            }}
            // rows=1 while autosizing: the effect sets the real height, and Textarea's
            // rows=3 default would otherwise flash a 3-row box on first paint.
            rows={autoSize ? 1 : rows}
            // The effect owns the height: no resize grabber to fight it, and no min-height floor
            // under a one-row autosize.
            className={cn(autoSize && "min-h-0 resize-none", className)}
            onKeyDown={(event) => {
                if (event.key === "Enter") onPressEnter?.(event)
                onKeyDown?.(event)
            }}
            onChange={(event) => {
                onChange?.(event)
                resize()
            }}
            {...props}
        />
    )
}
