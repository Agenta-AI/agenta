/**
 * DropdownButton Component
 *
 * A generic split button with a main action and a dropdown for additional options.
 * Uses Ant Design's Space.Compact for the split button pattern.
 *
 * Supports optional localStorage persistence for remembering the last selected option
 * using Jotai's atomWithStorage.
 */

import React, {useCallback, useMemo} from "react"

import {useT} from "@agenta/i18n"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {CaretDownIcon, CheckCircleIcon, WarningCircleIcon} from "@phosphor-icons/react"
import {useAtom} from "jotai"
import {atomWithStorage} from "jotai/utils"
import {atomFamily} from "jotai-family"

import {LoadingButton} from "../composed/controls/loading-button"
import {cn} from "../foundation/utils/cn"
import {Button, type ButtonProps} from "../primitives/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../primitives/dropdown-menu"
import {Spinner} from "../primitives/spinner"

// ============================================================================
// ATOMS
// ============================================================================

/**
 * Atom family for persisting dropdown button selections to localStorage.
 * Each storageKey gets its own atom with localStorage persistence.
 */
export const dropdownSelectionAtomFamily = atomFamily((storageKey: string) =>
    atomWithStorage<string | null>(`agenta:dropdown:${storageKey}`, null),
)

/**
 * Hook to use dropdown selection state with localStorage persistence.
 * Returns [selectedKey, setSelectedKey] tuple.
 */
function useDropdownSelection(storageKey: string | undefined, defaultKey: string) {
    const selectionAtom = storageKey ? dropdownSelectionAtomFamily(storageKey) : null
    const [storedKey, setStoredKey] = useAtom(
        selectionAtom ?? dropdownSelectionAtomFamily("__noop__"),
    )

    // If no storageKey, we don't use the atom at all
    if (!storageKey) {
        return [defaultKey, () => {}] as const
    }

    // Use stored value or fall back to default
    const effectiveKey = storedKey ?? defaultKey
    return [effectiveKey, setStoredKey] as const
}

// ============================================================================
// TYPES
// ============================================================================

export type DropdownButtonOptionStatus = "idle" | "running" | "success" | "error"

export interface DropdownButtonOption {
    /** Unique key for this option */
    key: string
    /** Label to display in the dropdown menu */
    label: React.ReactNode
    /** Whether this option is disabled */
    disabled?: boolean
    /** Icon to show in the dropdown (optional) */
    icon?: React.ReactNode
    /** Execution status for this option (shows indicator in menu) */
    status?: DropdownButtonOptionStatus
}

export interface DropdownButtonProps {
    /** Label for the main button (used when not using storageKey) */
    label?: React.ReactNode
    /** Icon for the main button (optional) */
    icon?: React.ReactNode
    /** Array of dropdown options */
    options: DropdownButtonOption[]
    /** Callback when main button is clicked (used when not using storageKey) */
    onClick?: () => void
    /** Callback when a dropdown option is selected */
    onOptionSelect?: (key: string) => void
    /** Button size */
    size?: ButtonProps["size"]
    /** Button variant for main button */
    variant?: ButtonProps["variant"]
    /** Additional class name for the container */
    className?: string
    /** Whether the main button is disabled */
    disabled?: boolean
    /** Whether the dropdown button is disabled */
    dropdownDisabled?: boolean
    /** Dropdown trigger. Accepted for API compat but ignored — the Radix menu opens on click. */
    trigger?: ("click" | "hover" | "contextMenu")[]
    /** Dropdown placement */
    placement?: "bottom" | "bottomLeft" | "bottomRight" | "top" | "topLeft" | "topRight"
    /** Custom dropdown icon (defaults to a chevron-down). */
    dropdownIcon?: React.ReactNode
    /** Accessible name for the icon-only chevron segment. */
    dropdownAriaLabel?: string
    /**
     * Optional localStorage key for persisting the last selected option.
     * When provided, the main button will show the last selected option's label
     * and clicking it will execute that option's action.
     */
    storageKey?: string
    /** Default selected key when using storageKey (defaults to first option) */
    defaultSelectedKey?: string
    /** Whether the main button shows a loading spinner */
    loading?: boolean
}

// ============================================================================
// COMPONENT
// ============================================================================

export function DropdownButton({
    label,
    icon,
    options,
    onClick,
    onOptionSelect,
    size = "default",
    variant = "outline",
    className = "",
    disabled = false,
    dropdownDisabled = false,
    placement = "bottomRight",
    dropdownIcon,
    dropdownAriaLabel: dropdownAriaLabelProp,
    storageKey,
    defaultSelectedKey,
    loading = false,
}: DropdownButtonProps) {
    const t = useT(uiControlsCatalog)
    const dropdownAriaLabel = dropdownAriaLabelProp ?? t("ui.controls.moreActions")
    // Use atomWithStorage for persistence when storageKey is provided
    const defaultKey = defaultSelectedKey ?? options[0]?.key ?? ""
    const [selectedKey, setSelectedKey] = useDropdownSelection(storageKey, defaultKey)

    // Handle option selection with storage persistence
    const handleOptionSelect = useCallback(
        (key: string) => {
            if (storageKey) {
                setSelectedKey(key)
            }
            onOptionSelect?.(key)
        },
        [storageKey, setSelectedKey, onOptionSelect],
    )

    // Handle main button click
    const handleMainClick = useCallback(() => {
        if (storageKey) {
            // When using storage, execute the selected option
            const selectedOption = options.find((opt) => opt.key === selectedKey)
            if (selectedOption && !selectedOption.disabled) {
                handleOptionSelect(selectedKey)
            } else {
                // Fallback to first available option
                const firstAvailable = options.find((opt) => !opt.disabled)
                if (firstAvailable) {
                    handleOptionSelect(firstAvailable.key)
                }
            }
        } else {
            // When not using storage, use the provided onClick
            onClick?.()
        }
    }, [storageKey, options, selectedKey, handleOptionSelect, onClick])

    // Get the effective label for the main button
    const effectiveLabel = useMemo(() => {
        if (storageKey) {
            const selectedOption = options.find((opt) => opt.key === selectedKey)
            if (selectedOption && !selectedOption.disabled) {
                return selectedOption.label
            }
            // Fallback to first available
            const firstAvailable = options.find((opt) => !opt.disabled)
            return firstAvailable?.label ?? label
        }
        return label
    }, [storageKey, options, selectedKey, label])

    // Dropdown menu items
    const menuItems = useMemo(
        () =>
            options.map((option) => {
                const hasActiveStatus = option.status && option.status !== "idle"
                const iconElement = hasActiveStatus ? (
                    <OptionStatusIndicator status={option.status!} />
                ) : (
                    option.icon
                )
                return {
                    key: option.key,
                    label: (
                        <span className="inline-flex items-center gap-2">
                            {iconElement}
                            <span>{option.label}</span>
                        </span>
                    ),
                    disabled: option.disabled || option.status === "running",
                }
            }),
        [options],
    )

    // antd placement → Radix align/side. bottom* opens below (default), top* above;
    // *Left→align="start", *Right→align="end", bare bottom/top→center.
    const side: "top" | "bottom" = placement.startsWith("top") ? "top" : "bottom"
    const align: "start" | "center" | "end" = placement.endsWith("Left")
        ? "start"
        : placement.endsWith("Right")
          ? "end"
          : "center"

    // 15, not 10: lucide's chevron path spans only 12x6 of its 24-unit box, so a like-for-like
    // size={10} drew 5.8x3.3 against antd DownOutlined's measured 8.48x5.71. Including the
    // scaled stroke, 15 gives 8.75x5.0. antd's glyph is FILLED and lucide's is STROKED, so the
    // weights can never match exactly — size only matches the extent.
    const chevronIcon = dropdownIcon ?? <CaretDownIcon size={15} />

    // SOLID segments have no visible border, so the split would read as one blob. antd draws a
    // 1px connector between two solid compact items (antd/lib/button/style/compact.js L26-46:
    // `& + .ant-btn-variant-solid:before`, inset -1px, colour = the segment's own hover
    // background), hidden while that segment is hovered. Same rule, same tokens, here.
    const connector =
        variant === "default"
            ? "before:absolute before:-inset-y-px before:-left-px before:w-px before:content-[''] before:bg-primary-hover hover:before:hidden disabled:before:hidden"
            : variant === "destructive"
              ? "before:absolute before:-inset-y-px before:-left-px before:w-px before:content-[''] before:bg-error-hover hover:before:hidden disabled:before:hidden"
              : ""

    return (
        // Split-button join (replaces antd Space.Compact): flex row, inner radii
        // removed, 1px overlap, hovered/focused segment raised so its border wins.
        <div className={cn("inline-flex", className)}>
            <LoadingButton
                variant={variant}
                size={size}
                className="relative rounded-r-none hover:z-[1] focus:z-[1]"
                onClick={handleMainClick}
                disabled={disabled}
                loading={loading}
            >
                {loading ? null : icon}
                {effectiveLabel}
            </LoadingButton>
            <DropdownMenu>
                <DropdownMenuTrigger asChild disabled={dropdownDisabled || disabled}>
                    {/* Icon-only size: antd's chevron segment is `.ant-btn-icon-only` (square). */}
                    <Button
                        variant={variant}
                        size={size === "sm" ? "icon-sm" : "icon"}
                        aria-label={dropdownAriaLabel}
                        disabled={dropdownDisabled || disabled}
                        className={cn(
                            "relative -ml-px rounded-l-none hover:z-[1] focus:z-[1]",
                            connector,
                        )}
                    >
                        {chevronIcon}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side={side} align={align}>
                    {menuItems.map((item) => (
                        <DropdownMenuItem
                            key={item.key}
                            disabled={item.disabled}
                            onClick={() => handleOptionSelect(item.key)}
                        >
                            {item.label}
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    )
}

// ============================================================================
// STATUS INDICATOR
// ============================================================================

function OptionStatusIndicator({status}: {status: DropdownButtonOptionStatus}) {
    switch (status) {
        case "running":
            return <Spinner size="small" className="text-info" />
        case "success":
            return <CheckCircleIcon size={14} className="text-success" />
        case "error":
            return <WarningCircleIcon size={14} className="text-destructive" />
        default:
            return null
    }
}

export default DropdownButton
