/**
 * @agenta/ui/composed — components the kit builds from the `@agenta/ui/ui` primitives: controls
 * shadcn has no registry component for (InputNumber, Segmented, Cascader, TreeSelect, the
 * date-range and time pickers), compositions over one primitive (LoadingButton, SimpleTooltip,
 * InputAffix, EmptyState, SkeletonRows) and layout parts (RightPane, SplitPane, PageToolbar).
 */
export {BackLink} from "./controls/back-link"
export {PageToolbar} from "./layout/page-toolbar"
export {LoadingButton, type LoadingButtonProps} from "./controls/loading-button"
export {RowMenuItems, type RowMenuItem} from "./controls/row-menu"
export {
    SCOPE_ICON,
    ScopeSwitch,
    useScopeWord,
    type ScopeLevel,
    type ScopeSwitchProps,
} from "./controls/scope-switch"
export {ScopeChip, type ScopeChipProps} from "./controls/scope-chip"
export {SecretField, type SecretFieldProps} from "./controls/secret-field"
export {PASSWORD_MANAGER_OPT_OUT} from "./controls/password-manager-opt-out"
export {
    DropOverlay,
    DropZone,
    useFileDrop,
    type DropOverlayProps,
    type DropZoneProps,
    type DropZoneState,
} from "./controls/drop-zone"
export {HoverMenuIcon, type HoverMenuItem} from "./controls/hover-menu-icon"
export {InputNumber, inputNumberVariants, type InputNumberProps} from "./controls/input-number"
export {
    InputAffix,
    SearchInput,
    PasswordInput,
    AutosizeTextarea,
    type InputAffixProps,
    type SearchInputProps,
    type AutosizeTextareaProps,
} from "./controls/input-affix"
export {CarouselDots, type CarouselDotsProps} from "./controls/carousel-dots"
export {SimpleTooltip, SteadyTooltip, type SimpleTooltipProps} from "./feedback/simple-tooltip"
export {
    CopyTooltip,
    type CopyTooltipProps,
    type CopyTooltipOverlayProps,
} from "./feedback/copy-tooltip"
export {Divider, type DividerProps} from "./layout/divider"
export {Cascader, type CascaderOption, type CascaderProps} from "./controls/cascader"
export {
    DateRangePicker,
    DateRangeCalendar,
    type DateRangeValue,
    type DateRangePickerProps,
    type DateRangeCalendarProps,
} from "./controls/date-range-picker"
export {TreeSelect, type TreeSelectOption, type TreeSelectProps} from "./controls/tree-select"
export {
    Notification,
    NotificationViewport,
    notificationPlacements,
    type NotificationProps,
    type NotificationPlacement,
    type NotificationType,
} from "./feedback/notification"
export {SplitPane, paneSlideMs, PANE_SLIDE_MS, type SplitPaneProps} from "./layout/split-pane"
export {
    Segmented,
    segmentedTrackVariants,
    segmentedItemVariants,
    segmentedThumbVariants,
    type SegmentedProps,
    type SegmentedValue,
} from "./controls/segmented"
export {
    ChoiceSwitch,
    type ChoiceSwitchOption,
    type ChoiceSwitchProps,
} from "./controls/choice-switch"
export {EmptyState, type EmptyStateProps} from "./feedback/empty-state"
export {
    IconTile,
    iconTileVariants,
    type IconTileProps,
    type IconTileSize,
    type IconTileTone,
} from "./layout/icon-tile"
export {CardRow, type CardRowProps} from "./layout/card-row"
export {FileName} from "./layout/file-name"
export {INLINE_REF, InlineRefLabel} from "./layout/inline-ref"
export {SkeletonRows, type SkeletonRowsProps} from "./feedback/skeleton-rows"
export {DateTimePicker, type DateTimePickerProps} from "./controls/date-time-picker"
export {TimePicker, type TimePickerProps} from "./controls/time-picker"
export {
    ItemHero,
    ItemHeroSkeleton,
    type ItemHeroEditable,
    type ItemHeroProps,
} from "./layout/item-hero"
export {ListGroup, type ListGroupProps, type ListLines} from "./layout/list-group"
export {
    GroupLabel,
    type GroupLabelAction,
    type GroupLabelProps,
    type GroupLabelSearch,
} from "./layout/group-label"
export {ListRow, type ListRowAction, type ListRowEnd, type ListRowProps} from "./layout/list-row"
export {EmptyRow, type EmptyRowProps} from "./layout/empty-row"
export {Disclosure, type DisclosureProps} from "./layout/disclosure"
export {
    FileTree,
    type FileTreeEdit,
    type FileTreeEditing,
    type FileTreeFile,
    type FileTreeProps,
} from "./layout/file-tree"
export {ClearSearchButton} from "./controls/clear-search-button"
export {EmptyBlock, type BlockAction, type EmptyBlockProps} from "./feedback/empty-block"
export {ErrorBlock, type ErrorBlockProps} from "./feedback/error-block"
export {LoadErrorBanner, type LoadErrorBannerProps} from "./feedback/load-error-banner"
export {LoadErrorRow, type LoadErrorRowProps} from "./feedback/load-error-row"
export {Banner, type BannerAction, type BannerProps, type BannerTone} from "./feedback/banner"
export {RowBadgeView, type BadgeTone, type RowBadge} from "./feedback/row-badge"
export {
    FieldSkeleton,
    ListGroupSkeleton,
    ListRowSkeleton,
    type ListGroupSkeletonProps,
    type ListRowSkeletonProps,
} from "./feedback/row-skeletons"
export {
    AgentSectionsSkeleton,
    type AgentSectionKey,
    type AgentSectionsSkeletonProps,
} from "./feedback/agent-sections-skeleton"
export {PART} from "./layout/part-metrics"
