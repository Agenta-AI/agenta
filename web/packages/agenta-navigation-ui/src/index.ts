/**
 * @agenta/navigation-ui — the antd-free renderers over `@agenta/navigation`'s model: the
 * menu, and the rail chrome (selection triggers, back button, skeleton). A desktop rail and
 * a mobile drawer compose the same pieces; data and routing arrive as props.
 */
export {NavMenu, type NavItem, type NavMenuMode, type NavMenuProps} from "./NavMenu"
export {default as SidebarShell} from "./SidebarShell"
export {SidebarLogo} from "./SidebarLogo"
export {default as SidebarIconMenu} from "./SidebarIconMenu"
export {
    buildReleaseNavItems,
    UPDATE_SIZE_COLOR,
    type ReleaseNavLabels,
    type ReleaseNavOptions,
} from "./releaseItems"
export {default as SessionSearchButton} from "./SessionSearchButton"
export {default as SessionSearchPalette} from "./SessionSearchPalette"
export {
    default as CommandPalette,
    type CommandPaletteEntry,
    type CommandPaletteGroup,
    type CommandPaletteProps,
} from "./CommandPalette"
export {SidebarSelectionButton, type SidebarSelectionButtonProps} from "./SidebarSelectionButton"
export {SidebarBackButton, type SidebarBackButtonProps} from "./SidebarBackButton"
export {
    SidebarCollapsedContext,
    SidebarLayoutContext,
    useSidebarActionSize,
    type SidebarLayout,
} from "./sidebarLayout"
export {NamePromptModal, type NamePromptModalProps} from "./NamePromptModal"
export {
    CAPTION_CLASS as SWITCHER_CAPTION_CLASS,
    ITEM_ROW_CLASS as SWITCHER_ITEM_ROW_CLASS,
    PANEL_CLASS as SWITCHER_PANEL_CLASS,
    ProjectOrgSwitcherView,
    ROW_CLASS as SWITCHER_ROW_CLASS,
    type ProjectOrgSwitcherViewProps,
    type SwitcherEntry,
    type SwitcherThemeControl,
    type SwitcherThemeOption,
} from "./ProjectOrgSwitcher"
export {ProjectSwitch, type ProjectSwitchProps} from "./ProjectSwitch"
export {
    WorkflowPickerView,
    type WorkflowPickerEntry,
    type WorkflowPickerViewProps,
} from "./WorkflowPickerView"
export {SidebarToggleButton, type SidebarToggleButtonProps} from "./SidebarToggleButton"
export {SessionFilterMenu, type SessionFilterFacet} from "./SessionFilterMenu"
export {SidebarReorderLayer} from "./reorder"
