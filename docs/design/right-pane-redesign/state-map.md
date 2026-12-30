# State map

Every state on the board pages "Redesign · Configuration" and "Redesign · Automations": 1024 states.
One row is one state. "Board" is the board file without its `Redesign_RightPane_` prefix. "Coverage"
lists the as-built cases that the state replaces. `architecture.md` says which rule wins when the
sources disagree.

## Pane frame, shared parts and motion


### Playground pane: open state and content

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-001 | Playground · Configuration open | shell_1 | pane | PaneShell (Playground host) | layout={kind:"docked",size:"regular"}; bar.active="configuration"; PaneSegments value="agent"; saveStatus={kind:"saved"} draws nothing | PF-3 PF-8 PF-10 PF-17 PF-18 PF-20 PF-21 PF-22 PF-23 PF-25 PF-27 PF-28 PF-29 PF-30 PF-902 PF-901 |
| R-frame-003 | Playground · Builder open | shell_1 | pane | PaneShell (Playground host) | bar.active="builder"; PaneViewHeader title=<chat title menu>, actions=[New chat as button] | PF-4 PF-36 PF-37 R-builder-005 BP-18 BP-19 BP-54 |
| R-frame-005 | Playground · full page | shell_1 | pane | PaneShell (Playground host) | layout={kind:"page"}; bar.fullScreen={on:true}; tooltip open on the button | PF-24 PF-32 PF-38 PF-39 PF-43 PF-151 |
| R-frame-006 | Playground · Configuration chunk loading | shell_1 | pane | PaneLoadView | load={kind:"loading"}; skeleton=<AgentSectionsSkeleton>; PaneBar and PaneSegments are real; label="Loading agent configuration" | PF-173 PF-176 |
| R-frame-007 | Playground · Automations tab loading | shell_1 | pane | PaneLoadView | load={kind:"loading"}; PaneSegments value="automations"; skeleton=<ListGroupSkeleton rows={3} lines={2}> | PF-175 |
| R-frame-008 | Playground · Builder chunk loading | shell_1 | pane | LazyBuilderPanel > BuilderPanelLoading > PaneViewHeader, BuilderChatLoading, LazyBuilderComposer | bar.active="builder"; chunk loading; crumb title={kind:"loading"}, New chat off; actions="groups"; the composer comes from its own chunk | PF-177 PF-210 |

### Playground pane frame: modes, resize edge, Escape, motion

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-010 | Docked beside the session (push) | shell_1 | pane | PaneFrame | open; layout={kind:"docked",size:"regular"} | PF-41 PF-46 PF-31 PF-55 PF-58 PF-72 PF-74 PF-89 |
| R-frame-011 | Docked on a narrow window (768 to 1099px) | shell_2 | narrow pane | PaneFrame | window 640 to 1099px. docked at 320px (`paneMaxWidth`) | PF-42 PF-33 PF-34 PF-44 PF-73 |
| R-frame-012 | Docked pane closing | shell_2 | pane | PaneFrame | open=false; data-state="closed" (width to 0, 120ms ease-in) | PF-45 PF-67 |
| R-frame-013 | Resize edge · rest and hover | shell_2 | pane | PaneFrame | resize edge :hover (ResizeEdgeLine) | PF-47 PF-48 PF-193 |
| R-frame-015 | Escape and layers | shell_2 | pane | PaneFrame | Escape with a select open: the layer takes the key, onClose is not called | PF-59 PF-60 PF-61 PF-62 PF-201 PF-907 |
| R-frame-016 | Motion · open docked | shell_2 | pane | PaneFrame | open false to true; data-animating; content keeps its settled width | PF-63 PF-65 PF-191 PF-238 |
| R-frame-017 | Motion · close docked | shell_2 | pane | PaneFrame | open true to false; data-animating; last content stays drawn | PF-64 PF-69 PF-192 PF-190 |
| R-frame-018 | Motion · open and swap | shell_2 | pane | PaneShell | bar.active changes: body crossfade 120ms; layout page to docked: data-unfull fade 120ms | PF-66 PF-70 PF-68 PF-206 |
| R-frame-019 | Motion · reduced motion | shell_3 | pane | PaneFrame | prefers-reduced-motion: opacity only | PF-71 PF-240 |

### Focus into and out of the Playground pane

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-020 | Focus · pane takes focus on open | shell_3 | pane | PaneTabStrip | active tab :focus-visible after open (PaneFrame focusOnOpen=true) | PF-75 PF-76 PF-77 PF-78 PF-79 PF-200 PF-207 |

### Session header controls that open the pane

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-021 | Session header · icons at rest | shell_3 | pane | SessionHeader | panel.content=null; three PaneIconButton pressed=false | PF-80 PF-87 PF-1 PF-11 PF-40 PF-26 |
| R-frame-022 | Session header · icon pressed and hover | shell_3 | pane | SessionHeader | panel.content="configuration" (pressed=true); Files :hover with tooltip shortcut | PF-81 PF-82 PF-83 PF-10 |
| R-frame-023 | Session header · keyboard focus | shell_3 | pane | SessionHeader | Files icon :focus-visible; tooltip shortcut=["⌥","O"] | PF-84 PF-95 |
| R-frame-024 | Session header · hidden agent | shell_3 | pane | SessionHeader | available={configuration:false,files:true,builder:false} | PF-85 PF-86 PF-135 PF-88 |

### Leave and unsaved-change guards

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-031 | Dirty view form · clean leave | shell_3 | pane | PaneViewChrome | form={dirty:true,valid:true,saving:false}; tab.status="dirty" | PF-106 PF-111 PF-115 PF-116 PF-130 |
| R-frame-032 | Unsaved dialog · default | shell_3 | pane | UnsavedChangesDialog | question={title:default,description:leaveDescription,problem:null,canSave:true} | PF-117 PF-107 PF-108 PF-109 PF-110 PF-113 PF-114 PF-125 PF-126 PF-131 PF-132 PF-127 PF-128 PF-129 PF-141 PF-909 PF-226 PF-258 |
| R-frame-033 | Unsaved dialog · custom question | shell_3 | pane | UnsavedChangesDialog | question={title:leaveTitle,description:leaveDescription}; saveLabel="Create automation" | PF-118 PF-122 |
| R-frame-034 | Unsaved dialog · Save changes disabled | shell_3 | pane | UnsavedChangesDialog | canSave=false; problem={kind:"invalid",reason:invalidReason} | PF-119 PF-123 |
| R-frame-035 | Unsaved dialog · skill not created yet | shell_3 | pane | UnsavedChangesDialog | saveLabel="Create skill"; the Spec draws Discard only (canSave via leaveCanSave=false), see plan section 11 | PF-120 |
| R-frame-036 | Unsaved dialog · save failed | shell_3 | pane | UnsavedChangesDialog | problem={kind:"save-failed"}; Save changes is the retry | PF-121 |
| R-frame-039 | Browser leave warning | shell_4 | pane | LeaveGuardProvider | beforeunload while a source isDirty(); the browser draws it | PF-112 PF-133 |

### Archived, hidden and locked agents

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-100 | Archive agent · confirm | shell_4 | pane | PaneConfirmDialog | tone="destructive"; title="Archive {{name}}?"; confirmLabel="Archive" | PF-137 PF-141 |
| R-frame-040 | Archive agent · failed | shell_4 | pane | PaneToaster | toast={kind:"error",text:"Could not archive this agent.",action:{label:"Retry"}} | PF-138 PF-139 PF-140 |
| R-frame-041 | Builder tab · private agent tooltip | shell_4 | pane | PaneTabStrip | tab.tooltip={title,detail:"Only you can see and use it in Agenta."}; :hover | PF-142 PF-281 |
| R-frame-101 | Builder agent tab · access still loading | shell_4 | pane | PaneLoadView | load={kind:"loading"}; tab.status="loading" until the name is read; follow action pressed | PF-973 |
| R-frame-042 | Builder tab · agent deleted | shell_4 | pane | EmptyBlock | icon=<Trash>; title="This agent was deleted"; no action; tab stays closable | PF-143 PF-298 |

### View chrome, back stack and segmented tabs

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-043 | View header · desktop | shell_4 | pane | PaneViewChrome | crumbs=[root,section,view]; menu=[...]; form=null | PF-144 PF-146 PF-153 PF-159 |
| R-frame-045 | Form on one page · Connect MCP server | shell_4 | pane | PaneViewChrome | form={dirty:false,valid:false,invalidReason:"Add a server URL",saveLabel:"Connect"} | PF-147 PF-154 |
| R-frame-046 | View header · root view, no back | shell_5 | pane | PaneSegments | stack.depth=0: no PaneViewHeader; bar has follow, fullScreen, close | PF-148 PF-152 PF-172 R-frame-052 PF-170 PF-301 PF-302 PF-303 PF-304 PF-306 |
| R-frame-048 | Agent page · Configuration page variant | shell_5 | pane | PaneViewChrome | layout={kind:"page"}; bar=null; form={dirty:false} | PF-156 PF-157 |
| R-frame-049 | Footer hidden for instant views | shell_5 | pane | PaneViewChrome | view.apply="immediate": PaneFooter is not drawn | PF-158 PF-314 |
| R-frame-050 | Inner tab view · back link | shell_5 | pane | PaneInnerView | crumbs=[Channels,Slack]; menu; replaces PaneSegments | PF-161 PF-162 PF-163 PF-164 PF-165 PF-168 PF-312 |

### Loading containers

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-055 | Chunk could not load | shell_5 | pane | PaneErrorBoundary | chunk import failed: ErrorBlock title="Could not load Configuration"; onRetry reloads the chunk | PF-179 PF-178 |

### Playground pane · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-025 | Phone · session bar and More sheet | shell_sm_1 | compact window | SessionHeader + BottomSheet | phone; More open; role=editor | PF-90 PF-91 |
| R-frame-099 | Phone · More sheet by role | shell_sm_1 | compact window | SessionHeader + BottomSheet | phone; More open; canEdit=false; Export agent disabled while a task waits | PF-91 |
| R-frame-030 | Phone · prefill hands back the composer | shell_sm_1 | compact window | UnsavedChangesDialog | layout={kind:"phone"}; bottom sheet; opened by composerPrefillRequest through leave guard | PF-35 PF-903 |
| R-frame-044 | View header · phone | shell_sm_1 | compact window | PaneViewChrome | layout={kind:"phone"}; PhoneScreenHeader title=<view>; no menu, no hero | PF-145 PF-160 PF-315 PF-316 |

### Playground pane · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-014 | Resize edge · dragging | shell_sm_1 | narrow pane | PaneFrame | resizing=true; layout={kind:"docked",size:"narrow"}; width=320 | PF-50 PF-51 PF-52 PF-53 PF-54 PF-56 PF-57 PF-49 PF-194 PF-195 PF-196 PF-197 |
| R-frame-037 | Unsaved dialog · narrow pane | shell_sm_1 | narrow pane | UnsavedChangesDialog | layout={kind:"docked",size:"narrow"} | PF-124 |
| R-frame-047 | View header · tools and long names | shell_sm_1 | narrow pane | PaneViewHeader | layout.size="narrow"; crumbs collapsed to "…"; actions=[Refresh]; menu | PF-149 PF-150 PF-155 |
| R-frame-053 | Segmented tabs · narrow pane (320) | shell_sm_2 | narrow pane | PaneSegments | layout.size="narrow"; four segments fit | PF-171 |

### Pane shell, one for both hosts

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-001 | Playground pane | kit_1 | - | PaneShell (Playground host) | docked regular; the board draws an older bar (× and ···), R-frame-001 wins | - |
| R-kit-002 | Builder page pane | kit_1 | - | PaneShell (Builder host) | tabs=open items with mark; add; actions=[follow]; fullScreen; onClose | - |
| R-kit-003 | Narrow pane, 320px | kit_1 | - | PaneShell (Builder host) | layout.size="narrow"; strip overflows and fades | - |
| R-kit-004 | Compact window | kit_1 | - | PaneShell (phone) | layout={kind:"phone"}; Back on the left; the Spec (round 3) wins for the bar | - |
| R-kit-005 | Narrow window: the pane stays docked | kit_1 | - | PaneFrame | same state as R-frame-011 | - |
| R-kit-006 | Resize edge while dragging | kit_1 | - | PaneFrame | resizing=true (ResizeEdgeLine active) | - |

### Pane bar and tabs

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-010 | Tab states | kit_1 | - | PaneTabStrip | one tab active, one :hover, one idle; closable=true | - |
| R-kit-011 | Unsaved tab, loading tab | kit_1 | - | PaneTabStrip | tab.status="dirty" (dot in the × slot) and tab.status="loading" (skeleton label) | - |
| R-kit-012 | Save status | kit_1 | - | PaneSaveIndicator | status={kind:"saving"} | - |
| R-kit-013 | Not saved, with tooltip | kit_1 | - | PaneSaveIndicator | status={kind:"failed",reason,onRetry}; tooltip open | - |
| R-kit-014 | Icon button tooltip | kit_1 | - | PaneIconButton | :hover, tooltip side="bottom" | - |
| R-kit-015 | Line tabs | kit_1 | - | PaneSegments | value="channels" | - |

### View header

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-020 | Drilled-in view | kit_1 | - | PaneViewHeader | crumbs=[Agent,Skills]; actions=[{display:"button",label:"Add skill"}] | - |
| R-kit-021 | Deep path, narrow pane | kit_1 | - | PaneViewHeader | size="narrow"; four levels: middle crumbs in the "…" menu; current truncates | - |
| R-kit-022 | Title loading | kit_1 | - | PaneViewHeader | last crumb title={kind:"loading"} | - |
| R-kit-023 | Back hover | kit_1 | - | PaneViewHeader | back :hover; tooltip "Back to Agent" | - |

### Groups and rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-030 | Row states | kit_1 | - | ListRow | rest; hover (MenuGlide); selected=true; :focus-visible; disabled={reason} | - |
| R-kit-031 | Busy, error, locked rows | kit_1 | - | ListRow | end={kind:"busy"}; end={kind:"error",action}; end={kind:"locked",reason} | - |
| R-kit-032 | Switch, badge, meta | kit_1 | - | ListRow | end={kind:"switch",badge?}; end={kind:"value"} | - |
| R-kit-033 | Empty group, add hover | kit_1 | - | ListGroup | label.action={kind:"add"} :hover; children=<EmptyRow> (no button, brief) | - |
| R-kit-034 | Drag to reorder | kit_1 | - | not built | no area uses row reorder | - |
| R-kit-035 | Flat list | kit_1 | - | ListGroup | variant="flat"; ListRow end={kind:"value"} | - |

### Buttons and fields

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-040 | Buttons | kit_1 | - | Button + LoadingButton | size sm and md; variants; loading=true; disabled | - |
| R-kit-041 | Field states | kit_1 | - | Field | rest; :focus; error; disabled | - |
| R-kit-042 | Search, select, switch | kit_1 | - | SearchInput + Select + Switch | SearchInput value, loading; select open; Field with switch | - |
| R-kit-043 | Editor | kit_1 | - | MarkdownEditor (@agenta/entity-ui/drill-in) | view="rendered"; toolbar line over the text; in a form SkillMarkdownFrame adds the border and the focus ring | - |

### Menus, pickers, dialogs, toasts, banners

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-050 | Row menu | kit_1 | - | DropdownMenu > RowMenuItems | items: RowMenuItem[]; destructive last, after a separator | - |
| R-kit-051 | Search picker | kit_1 | - | Combobox | open; groups; action row last | - |
| R-kit-052 | Picker: no match, loading | kit_1 | - | Combobox | no match; loading rows | - |
| R-kit-053 | Confirm dialog | kit_1 | - | PaneConfirmDialog | docked; tone="destructive" | - |
| R-kit-054 | Bottom sheet on a compact window | kit_1 | - | PaneConfirmDialog | layout={kind:"phone"}: bottom sheet, action first | - |
| R-kit-055 | Toasts and banners | kit_1 | - | Banner + PaneToaster | tone="warning" with action; tone="neutral" lock; tone="destructive" with action; toast kind="success" with Undo | - |

### View states

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-060 | Loading | kit_1 | - | PaneLoadView | load={kind:"loading"}; ListGroupSkeleton | - |
| R-kit-061 | Empty | kit_1 | - | EmptyBlock | icon,title,description,action | - |
| R-kit-062 | Error | kit_1 | - | ErrorBlock | title,description,onRetry | - |
| R-kit-063 | Read-only | kit_1 | - | Banner + ListRow | readOnly: Banner tone="neutral" icon=lock; rows end={kind:"value"}; no label action | - |

### Scope

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-kit-090 | Scope scale | kit_1 | - | ScopeSwitch | levels=["me","project","organization"]; value="project" | - |
| R-kit-091 | Two levels | kit_1 | - | ScopeSwitch | levels=["me","project"]; value="me" | - |
| R-kit-092 | States | kit_1 | - | ScopeSwitch | :hover on the other choice; saving=true; blocked={organization:reason} | - |
| R-kit-093 | Narrow pane (320), stacked | kit_1 | - | ScopeSwitch | container under 360px: stacked by container query | - |
| R-kit-094 | Scope chip in lists | kit_2 | - | ScopeChip | value; change=undefined (read only) | - |
| R-kit-095 | Chip opens the control | kit_2 | - | ScopeChip | change={levels,onChange,...}; popover open | - |

### Open a sub-view and go back

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-mo-001 | Open · 0 ms | motion_1 | - | ViewStackHost | before open(): the row is pressed | - |
| R-mo-002 | Open · 100 ms | motion_1 | - | ViewStackHost | direction="forward"; ag-view-enter at 100ms of 200ms | - |
| R-mo-003 | Open · 200 ms | motion_1 | - | ViewStackHost | direction="forward" at rest; back uses ag-view-enter-back 120ms | - |

### Switch a tab

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-mo-010 | Segment switch · 0 ms | motion_1 | - | PaneSegments | thumb at 0ms | - |
| R-mo-011 | Segment switch · 60 ms | motion_1 | - | PaneSegments | thumb at 60ms; body crossfade 120ms | - |
| R-mo-012 | Segment switch · 200 ms | motion_1 | - | PaneSegments | thumb at rest | - |

### Open the pane

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-mo-020 | Docked · 0 ms | motion_1 | - | PaneFrame | opening at 0ms: width 0 | - |
| R-mo-021 | Docked · 100 ms | motion_1 | - | PaneFrame | opening at 100ms: content clipped at its settled width | - |
| R-mo-022 | Docked · 200 ms | motion_1 | - | PaneFrame | opening at 200ms: at rest | - |
| R-mo-023 | Docked, narrow window · 100 ms | motion_1 | - | PaneFrame | narrow window at 100ms; the width grows, as in a wide window | - |

### Menus, dialogs, toasts

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-mo-030 | Menu · 60 ms | motion_1 | - | DropdownMenu | opening at 60ms (popover-in) | - |
| R-mo-031 | Menu · 120 ms | motion_1 | - | DropdownMenu | at rest; close is a 120ms fade | - |
| R-mo-032 | Dialog · 100 ms | motion_1 | - | PaneConfirmDialog | opening at 100ms (dialog-in) | - |
| R-mo-033 | Toast · 100 ms | motion_1 | - | PaneToaster | toast entering at 100ms | - |

### Loading and expanding

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-mo-040 | Skeleton | motion_1 | - | ListGroupSkeleton | pulse 1 to 0.6 over 1.2s (animate-skeleton) | - |
| R-mo-041 | Skeleton to content · 60 ms | motion_1 | - | PaneLoadView | loading to ready at 60ms: crossfade | - |
| R-mo-042 | Expand a group · 100 ms | motion_1 | - | ListRow | expand={open:true}; HeightCollapse at 100ms; CollapseCaret 90 degrees | - |

## Agent tab


### Agent tab · Configuration host and tab bodies

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-001 | Playground · Agent tab | config_agent_tab_1 | pane | AgentTemplateControl > AgentTemplateSectionList | Playground host; layout docked regular; every section in the fixed order; saveStatus saved | CF-17 CF-13 CF-16 CF-29 CF-39 CF-1004 CF-1002 CF-1003 CF-45 CF-15 CF-28 CF-1075 CF-1061 CF-1079 CF-12 CF-1246 CF-1 CF-1245 CF-44 CF-1011 CF-1012 CF-1044 CF-1047 CF-1052 CF-1053 CF-1049 CF-1050 CF-1051 CF-1048 CF-5 CF-6 CF-46 CF-47 CF-48 CF-49 CF-50 |
| R-c1-002 | Builder · agent tab | config_agent_tab_1 | pane | AgentPane > AgentTemplateControl > AgentTemplateSectionList | Builder host; layout docked regular; column max 760px | CF-1005 CF-41 CF-65 CF-66 |
| R-c1-003 | Builder · own Configuration tab (restricted scope) | config_agent_tab_1 | pane | BuilderConfigurationTabContent > AgentTemplateControl > AgentTemplateSectionList | scope=BUILDER_CONFIG_SCOPE; builder-* skills right={kind:locked}; advancedParts={agentaTools} | CF-4 CF-56 CF-1045 CF-58 CF-59 CF-55 R-c3-046 CF-3055 CF-3261 CF-3381 CF-3471 CF-3025 |
| R-c1-004 | Tab switch · Automations | config_agent_tab_1 | pane | ConfigurationRoot > AutomationsTab | PaneSegments value=automations; body crossfade 120ms (body: automations area) | CF-18 CF-22 CF-23 CF-190 CF-24 PF-166 PF-169 |
| R-c1-005 | Channels tab (desktop) | config_agent_tab_1 | pane | ConfigurationRoot > ChannelsTab | PaneSegments value=channels (body: own board, not changed) | CF-19 |
| R-c1-006 | Access tab | config_agent_tab_1 | pane | ConfigurationRoot > AccessTab | PaneSegments value=access (body: access area) | CF-20 |
| R-c1-007 | View inside a tab · back mode with footer | config_agent_tab_1 | pane | ChannelsTab > PaneViewChrome | a view open in the Channels tab: PaneViewHeader back + crumb, PaneFooter; no PaneSegments | CF-25 CF-30 CF-26 |
| R-c1-008 | Read-only pane (viewer) | config_agent_tab_1 | pane | AgentTemplateControl > AgentTemplateSectionList | editor.readOnly=true: no onAdd, no row action, Permissions select disabled, no banner | CF-2 CF-43 CF-57 CF-1013 CF-1054 CF-1243 CF-9010 CF-1124 |

### Agent tab · Loading, empty and error of the agent form

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-120 | Agent tab · loading | config_agent_tab_2 | pane | PaneLoadView > AgentSectionsSkeleton | load={kind:loading}; sections=all; layout docked | CF-1031 CF-1034 CF-1001 CF-1007 CF-1008 CF-1268 CF-1036 CF-38 |
| R-c1-122 | No configuration | config_agent_tab_2 | pane | PlaygroundConfigSection > EmptyBlock | ready, no configuration object: "Nothing set up yet"; an evaluator says "Nothing to set up" | CF-1009 CF-1010 CF-9013 |
| R-c1-123 | No configuration fields | config_agent_tab_2 | pane | PlaygroundConfigSection > EmptyBlock | ready, configuration has no fields: "No settings to show" | CF-1078 |
| R-c1-124 | Agent form · could not load | config_agent_tab_2 | pane | AgentTemplateControl (lazyPaneContent) > ErrorBlock | the form chunk failed; title "Could not load this agent"; onRetry loads the chunk again | CF-1038 |

### Agent tab · Builder Configuration tab and agent tab gates

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-040 | Builder Configuration · loading | config_agent_tab_2 | pane | BuilderConfigurationTabContent > PaneLoadView > AgentSectionsSkeleton | load={kind:loading}; sections=those of BUILDER_CONFIG_SCOPE | CF-51 CF-1035 CF-54 CF-3 |
| R-c1-041 | Builder Configuration · load failed | config_agent_tab_2 | pane | BuilderConfigurationTabContent > PaneLoadView > ErrorBlock | load={kind:error,title,onRetry}; only when nothing loaded (builderConfigLoadFailed) | CF-52 CF-53 |
| R-c1-042 | Builder · auto-save failed | config_agent_tab_2 | pane | AgentPane > PaneToaster | useAgentSaveStatus={kind:failed}; pinned toast "Could not save your changes." + Retry | CF-60 CF-61 CF-62 |
| R-c1-043 | Builder agent tab · agents could not load | config_agent_tab_2 | pane | AgentTabContent > ErrorBlock | agents list query failed; onRetry | CF-63 |
| R-c1-044 | Builder agent tab · no access | config_agent_tab_3 | pane | AgentTabContent > EmptyBlock | agent hidden from the reader: icon=lock, no action | CF-64 |

### Agent tab · Section rows, marks and shared parts

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-130 | Section rows · status badges | config_agent_tab_3 | pane | AgentTemplateControl > AgentTemplateSectionList > ListRow, GroupLabel | right={kind:badge}: Invalid, Needs setup, Pending, Edited, Changed by the builder; tooltip; the Instructions mark sits on GroupLabel.badge | CF-1055 CF-1056 CF-1057 CF-1058 CF-1042 CF-1267 CF-1041 CF-1104 CF-1129 CF-1043 CF-1059 CF-1060 CF-1092 CF-1093 CF-1094 CF-1095 CF-1096 CF-1117 CF-1153 CF-1103 CF-1112 CF-1126 CF-1046 |
| R-c1-131 | Section rows · interaction states | config_agent_tab_3 | pane | ListRow | hover, focus-visible, truncated title, right={kind:locked} | CF-1062 CF-1063 CF-1064 CF-1065 CF-1066 CF-1067 CF-1068 CF-1069 CF-1070 CF-1071 CF-1072 CF-1073 CF-1074 CF-1113 CF-1106 |
| R-c1-132 | Group label · add button | config_agent_tab_3 | pane | GroupLabel | onAdd, addLabel; tooltip open; disabled with a reason | CF-1150 CF-1151 CF-1152 |
| R-c1-134 | Empty sections | config_agent_tab_3 | pane | AgentTemplateControl > AgentTemplateSectionList > EmptyRow | one per empty section: icon, help text, docsHref; unsaved agent disables onAdd; readOnly has no onAdd | CF-1144 CF-1145 CF-1146 CF-1147 CF-1148 CF-2047 CF-2048 CF-2054 CF-2060 |
| R-c1-135 | Model row · name | config_agent_tab_3 | pane | ModelSection > ListRow | icon=provider logo; title=model name | CF-1097 CF-1098 CF-1099 CF-1100 CF-1101 CF-1102 CF-9501 CF-1105 |
| R-c1-135b | Model row · no display name | config_agent_tab_3 | pane | ModelSection > ListRow | icon=Cpu; title=raw model id, no display name known | - |
| R-c1-135c | Model row · no model | config_agent_tab_3 | pane | ModelSection > ListRow | no model: title "Choose a model"; badge Required | - |
| R-c1-135d | Model row · needs setup | config_agent_tab_4 | pane | ModelSection > ListRow | requirement kind=model: the model name stays; badge Needs setup + reason tooltip; click opens the provider key view | - |
| R-c1-136 | Instructions row · short and empty | config_agent_tab_4 | pane | InstructionsSection | ListRow with a text preview; text="" draws "Empty file" | CF-1108 CF-1109 CF-1110 CF-1111 CF-1114 |
| R-c1-137 | Permissions · open with menu | config_agent_tab_4 | pane | PermissionsSection > PermissionPolicySelect | open; options have title + help, check on the current one, no glyph | CF-1118 CF-1119 CF-1120 CF-1121 CF-1122 CF-1123 CF-1125 CF-1127 |
| R-c1-139 | Advanced row · rest and changed sandbox | config_agent_tab_4 | pane | AdvancedSection > ListRow | title "Settings"; right=none, or value=<sandbox label> + badge Edited when sandbox.kind differs from the saved one; no row when advancedParts=[] | CF-1130 CF-1131 CF-1132 CF-1133 CF-1134 CF-1135 CF-1136 CF-1141 |
| R-c1-142 | Provider key form | config_agent_tab_4 | pane | secretProvider provider key view (form body) | hero + API key field; error={reason:refused} under the field; Save ready again; {configured} draws the masked key + Replace | CF-1163 |
| R-c3-044 | Agent tab · tools feature off | config_agent_tab_4 | pane | IntegrationsSection > ListRow | gatewayToolsEnabled=false: rows with no onOpen, no onAdd; rows=[] draws no group | CF-2523 |

### Agent tab · Item rows and item lists

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-220 | Item rows · states | config_agent_tab_4 | pane | ListRow | rest, hover, focus, pressed, disabled; action=remove | CF-2001 CF-2002 CF-2003 CF-2005 CF-2006 CF-2007 CF-2008 CF-2009 CF-2010 CF-2011 CF-2012 CF-2024 CF-2025 CF-2026 CF-2027 CF-2029 CF-2030 CF-2031 CF-2032 CF-2023 CF-2039 CF-2040 CF-2041 CF-2043 CF-2044 CF-2046 |
| R-c1-221 | Item rows · statuses | config_agent_tab_4 | pane | ListRow | right={kind:badge} per ItemRowStatus tone, or {kind:action} for setup | CF-2004 CF-2013 CF-2014 CF-2015 CF-2016 CF-2017 CF-2018 CF-2019 CF-2020 CF-2021 CF-2022 CF-1157 CF-1156 CF-2052 |
| R-c1-224 | Item rows · loading | config_agent_tab_4 | pane | ListGroupSkeleton | rows=3; lines=1 | CF-2037 CF-2529 |
| R-c1-225 | Item list · one and many | config_agent_tab_4 | pane | ListGroup > ListRow | items.length 1 and many; no count | CF-2049 CF-2050 CF-2051 CF-2053 |
| R-c1-226 | New item view · invalid name | config_agent_tab_5 | pane | McpRepairViewBody | create draft; name fails the pattern: Field error; Add disabled (view: integrations-mcp area) | CF-2055 CF-2056 CF-2057 CF-2058 CF-2059 CF-2061 CF-2062 CF-2063 |
| R-c1-227 | Item kinds as rows | config_agent_tab_5 | pane | ListGroup > ListRow | one row shape for each item kind; an MCP URL is right={kind:value} | CF-2064 CF-2065 CF-2066 CF-2067 CF-2068 CF-2069 CF-2070 CF-2071 CF-2072 R-c1-223 CF-2033 CF-2034 CF-2035 CF-2036 |

### Agent tab · Item view (form)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-031 | Item view · subagent | config_agent_tab_5 | pane | SubagentViewBody | PaneViewHeader crumb = agent name; PaneFooter Cancel, Save (secrets-volumes-subagents area) | CF-2482 CF-2486 CF-2488 |
| R-c3-032 | Item view · loading | config_agent_tab_5 | pane | PaneViewChrome > configItemView (lazyView) > ItemHeroSkeleton, FieldSkeleton | lazy body: hero + two field bars; footer in place, Save off until the form reports | CF-2483 |
| R-c3-033 | Item view · no custom view (schema form) | config_agent_tab_5 | pane | ConfigItemViewBody > Field, ListGroup | params.item; fields from toolFields(tool); a value no field can show is a locked ListRow; Save off until dirty | CF-2484 |
| R-c3-034 | Item view · create, missing fields | config_agent_tab_5 | pane | not built: no menu adds a plain function tool, so the view has no create mode | - | CF-2488 CF-2489 CF-2490 |
| R-c3-035 | Item view · save error | config_agent_tab_5 | pane | ConfigItemViewBody; PaneToaster | save resolves false: the view stack shows a pinned toast "Could not save your changes." with Retry; the view stays open | CF-2487 CF-2533 |

### Agent tab · Model view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-150 | Model view | config_agent_tab_6 | pane | modelView > ModelPickerList | groups ready; value=current model; footer=Manage model providers | CF-1164 CF-1173 CF-1178 CF-1179 CF-1180 CF-1181 CF-1182 CF-1183 CF-1184 CF-1186 CF-1187 CF-1188 CF-1039 CF-1040 CF-1269 CF-1172 |
| R-c1-152 | Model view · searching | config_agent_tab_6 | pane | modelView > ModelPickerList | search term with matches | CF-1174 CF-1177 |
| R-c1-153 | Model view · no match | config_agent_tab_6 | pane | modelView > ModelPickerList | search term, groups=[] after the filter: EmptyBlock no match | CF-1175 |
| R-c1-154 | Model view · loading | config_agent_tab_6 | pane | modelView > ModelPickerList | load={kind:loading}: picker skeleton, footer real | CF-1165 CF-9012 |
| R-c1-155 | Model view · catalog unavailable | config_agent_tab_6 | pane | modelView > ModelPickerList > Banner | harnessCatalogFailed: Banner tone=warning, Retry=retryHarnessCatalogAtom; stored models stay | CF-1169 CF-1170 |
| R-c1-156 | Model view · nothing connected | config_agent_tab_6 | pane | modelView > ModelPickerList | no models: one head per provider with action Connect, no rows | CF-1166 |
| R-c1-157 | Model view · needs setup | config_agent_tab_6 | pane | modelView > ModelPickerList | no line under the list (user decision 2026-12-28); the Model row keeps its Needs setup badge | CF-1171 CF-1154 CF-1155 |
| R-c1-158 | Model view · subscription signed out | config_agent_tab_6 | pane | modelView > ModelPickerList | group.disabled (subscription signed out): head action Sign in; only its rows disabled | CF-1176 CF-1270 |
| R-c1-159 | Model view · read only | config_agent_tab_6 | pane | modelView > ModelPickerList | disabled=true (viewer): search and rows disabled, the check stays | CF-1185 |

### Agent tab · Instructions view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-170 | Instructions view · editing | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor | text changed: form.dirty, Save on; MarkdownToolbar in the view | CF-1193 CF-1194 CF-1272 CF-1195 CF-1199 CF-1211 CF-1215 CF-1219 CF-1209 CF-1197 CF-1204 CF-1200 CF-1201 |
| R-c1-172 | Instructions view · empty and clean | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor | text="" and clean: placeholder; Save off | CF-1196 CF-1198 |
| R-c1-173 | Instructions view · loading | config_agent_tab_7 | pane | instructionsView > MarkdownEditorSkeleton | lazy body or editor loading; toolbar and text line skeletons, footer in place | CF-1190 CF-1191 CF-1192 |
| R-c1-174 | Instructions view · saving | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor | form.saving=true: LoadingButton Save, Cancel disabled | CF-1203 CF-1273 |
| R-c1-175 | Unsaved changes dialog | config_agent_tab_7 | pane | UnsavedChangesDialog | leave a dirty Instructions view; ×, Discard, Save changes | CF-1202 CF-83 CF-84 CF-85 CF-86 CF-1265 |
| R-c1-176 | Instructions view · drop a file | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor | dragOver=true and editable: drop overlay | CF-1207 CF-1208 |
| R-c1-177 | Instructions view · text style menu | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor > MarkdownToolbar | room=mid; text style menu open; current style checked | CF-1214 |
| R-c1-177w | Instructions view · wide screen tools | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor > MarkdownToolbar | room=wide (640px and more): the text styles are buttons | CF-1214 |
| R-c1-179 | Instructions view · insert table | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor > MarkdownToolbar | table grid popover open; hovered={rows,cols} | CF-1216 |
| R-c1-180 | Instructions view · table options | config_agent_tab_7 | pane | InstructionsViewBody > MarkdownEditor > MarkdownToolbar | caret in a table: options menu open | CF-1217 |
| R-c1-181 | Instructions view · code block language | config_agent_tab_8 | pane | InstructionsViewBody > MarkdownEditor > CodeBlockLanguageMenu | caret in a code block; language menu open | CF-1210 |
| R-c1-182 | Instructions view · read only | config_agent_tab_8 | pane | InstructionsViewBody > MarkdownEditor | readOnly=true: MarkdownToolbar disabled at 50% and in place, text not editable, no footer, no banner | CF-1205 CF-1218 CF-1274 CF-1206 |

### Agent tab · Advanced and Execution views

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-190 | Advanced view | config_agent_tab_8 | pane | AdvancedViewBody > ListGroup, ListRow | advancedParts=[sandbox, agentaTools, buildKit]; value=label of each | CF-1222 CF-1223 CF-1224 CF-1225 CF-1226 CF-1228 CF-1229 |
| R-c1-191 | Advanced view · builder scope | config_agent_tab_8 | pane | AdvancedViewBody > ListGroup, ListRow | scope.advancedParts={agentaTools}: one row | CF-1227 |
| R-c1-192 | Advanced view · loading | config_agent_tab_8 | pane | advancedView > ListGroupSkeleton | lazy body; rows=3 | CF-1221 |
| R-c1-193 | Sandbox view | config_agent_tab_8 | pane | SandboxViewBody | kind equal to the saved one; Select; apply immediate, no footer | CF-1231 CF-1232 CF-1233 CF-1234 CF-1238 CF-1239 |
| R-c1-194 | Sandbox view · sandbox menu | config_agent_tab_8 | pane | SandboxViewBody > Select | open; enabled providers | CF-1141 |
| R-c1-195 | Sandbox view · changed | config_agent_tab_8 | pane | SandboxViewBody | kind differs from the saved kind: badge Edited by the label | CF-1235 CF-1137 CF-1138 CF-1139 CF-1140 CF-1271 CF-1142 CF-1158 CF-1159 CF-1160 CF-1161 |
| R-c1-196 | Sandbox view · read only | config_agent_tab_8 | pane | SandboxViewBody | readOnly=true: Select disabled | CF-1236 CF-1237 CF-1240 CF-1241 |
| R-c1-197 | Sandbox view · loading | config_agent_tab_9 | pane | sandboxView (lazyView) > PartFieldSkeleton | lazy body: hero and one field, no footer; no hero on a phone | CF-1230 |

### Agent tab · Agenta tools view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-070 | Agenta tools view · dirty | config_agent_tab_9 | pane | AgentaToolsViewBody > ToolPermissionBody | preset default; one tool changed: form.dirty, Save on | CF-2219 CF-2220 CF-2225 CF-2228 CF-2230 CF-2231 CF-2189 |
| R-c2-071 | Agenta tools · presets menu | config_agent_tab_9 | pane | AgentaToolsViewBody > ToolPermissionBody > DefaultPermissionSelect | preset select open | CF-2226 |
| R-c2-072 | Agenta tools · Builder scope | config_agent_tab_9 | pane | AgentaToolsViewBody > ToolPermissionBody | scope=BUILDER_CONFIG_SCOPE; same body from the Builder Configuration tab | CF-2227 |
| R-c2-073 | Agenta tools · loading | config_agent_tab_9 | pane | agentaToolsView > ToolPermissionSkeleton | load={kind:loading} | CF-2221 |
| R-c2-074 | Agenta tools · could not load | config_agent_tab_9 | pane | AgentaToolsViewBody > ErrorBlock | load={kind:error,title,onRetry} | CF-2222 CF-2223 |
| R-c2-075 | Agenta tools · none available | config_agent_tab_9 | pane | AgentaToolsViewBody > EmptyBlock | load ready with tools=[] | CF-2224 |
| R-c2-076 | Agenta tools · read-only | config_agent_tab_9 | pane | AgentaToolsViewBody > ToolPermissionBody | readOnly=true: selects disabled, no footer, no banner | CF-2232 |
| R-c2-077 | Leave guard · unsaved view | config_agent_tab_9 | pane | UnsavedChangesDialog | form.leaveDescription per view (Agenta tools, Connect app, Connect MCP server) | CF-2326 CF-2434 |

### Agent tab · Build kit

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-151 | Advanced · Build kit row | config_agent_tab_10 | pane | AdvancedViewBody > ListRow | part=buildKit, only when hasBuildKitOverlay; value=preset label | CF-3470 |
| R-c3-152 | Build kit · loading | config_agent_tab_10 | pane | buildKitView > ToolPermissionSkeleton | overlay loading | CF-3472 |
| R-c3-153 | Build kit | config_agent_tab_10 | pane | BuildKitViewBody > ToolPermissionBody | kit on; preset + tool rows + included embeds; apply immediate, no footer | CF-3474 CF-3477 CF-3482 CF-3484 CF-3485 CF-3488 CF-3489 CF-9610 |
| R-c3-154 | Build kit · preset menu | config_agent_tab_10 | pane | BuildKitViewBody > ToolPermissionBody > DefaultPermissionSelect | preset select open | CF-3476 CF-3478 CF-3479 |
| R-c3-155 | Build kit · waiting for the agent scope | config_agent_tab_10 | pane | BuildKitViewBody > ToolPermissionBody | agent scope not resolved: every select disabled; turns on with a 120ms fade | CF-3486 |
| R-c3-165 | Build kit · tool choice menu | config_agent_tab_10 | pane | BuildKitViewBody > ToolPermissionBody > PermissionPolicySelect | variant="row", helpLines; one tool select open: Allow, Ask, Off with help | CF-3481 |
| R-c3-156 | Build kit · off | config_agent_tab_11 | pane | BuildKitViewBody > ToolPermissionBody | preset=Off: tool rows disabled | CF-3480 |
| R-c3-157 | Build kit · empty | config_agent_tab_11 | pane | BuildKitViewBody > EmptyBlock | overlay ready with tools=[] | CF-3483 CF-3475 |
| R-c3-166 | Build kit · viewer | config_agent_tab_11 | pane | BuildKitViewBody > ToolPermissionBody | readOnly=true: selects disabled | CF-3487 |

### Agent tab · Revision status

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-060 | Version chip · at rest | config_agent_tab_11 | pane | AgentMenu trigger + PaneSaveIndicator | status saved: draws nothing | CF-104 CF-111 CF-116 CF-117 CF-127 CF-128 CF-129 |
| R-c1-061 | Version chip · saving | config_agent_tab_11 | pane | PaneSaveIndicator | status={kind:saving} | CF-112 CF-9018 |
| R-c1-062 | Version chip · just saved | config_agent_tab_11 | pane | PaneSaveIndicator | saving then saved: "Saved" for 2 s, then nothing | CF-113 |
| R-c1-063 | Version chip · unsaved draft | config_agent_tab_11 | pane | PaneSaveIndicator | draft not saved yet (auto-save waits): "Unsaved" | CF-114 |
| R-c1-064 | Revision status · save failed | config_agent_tab_11 | pane | PaneToaster | useAgentSaveStatus={kind:failed}: pinned "Could not save your changes." + Retry; the indicator draws no text | CF-119 CF-120 CF-121 CF-122 |
| R-c1-065 | Version chip · newer version | config_agent_tab_12 | pane | AgentMenu | newerVersion set: first item "Update to latest version" | CF-105 CF-108 CF-109 CF-110 |
| R-c1-068 | Version tag · no history handle | config_agent_tab_12 | pane | AgentMenu | canReadHistory=false: no Version history item, no version tag | CF-124 CF-125 CF-126 CF-189 |
| R-c1-069 | Agent menu · version history | config_agent_tab_12 | pane | AgentMenu | open; Version history opens agentVersionHistoryView in the pane | CF-123 |

### Agent tab · Version history

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-080 | Version history · list column | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > ListGroup, ListRow | showsChanges=false; badge Latest, age as the end value, selected row; the list and the changes show one at a time | CF-130 CF-132 CF-133 CF-134 CF-139 CF-140 CF-141 CF-142 CF-143 CF-144 CF-145 |
| R-c1-081 | Version history · changes column | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > ChangeSummary | showsChanges=true; sections of the picked version; footer Cancel and "Revert to version {n}", or "Update to version {n}" for a newer one | CF-151 CF-152 CF-156 CF-159 |
| R-c1-082 | Version history · loading | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > PaneLoadView | load={kind:loading}: list and changes skeletons | CF-135 CF-148 CF-9607 CF-9609 |
| R-c1-083 | Version history · list failed | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > ErrorBlock | list load={kind:error,onRetry} | CF-136 CF-149 CF-9608 |
| R-c1-084 | Version history · empty | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > EmptyBlock | rows=[] | CF-137 CF-155 |
| R-c1-085 | Version history · first or unchanged version | config_agent_tab_12 | pane | AgentVersionHistoryViewBody | one row, or sections=[]: no changes block; Revert disabled | CF-138 CF-153 CF-154 |
| R-c1-086 | Version history · nothing picked | config_agent_tab_12 | pane | not built: the newest version is always picked once the fresh list lands, and the pane shows the list or the changes, so the help line has no place | - | CF-150 CF-157 CF-158 |
| R-c1-087 | Version history · revert confirm | config_agent_tab_12 | pane | PaneConfirmDialog | revert target version; Cancel, Revert | CF-160 CF-161 CF-187 |
| R-c1-088 | Version history · reverting | config_agent_tab_12 | pane | AgentVersionHistoryViewBody > LoadingButton | revertAgentRevisionAtom pending: rows and Cancel disabled | CF-162 CF-146 |
| R-c1-089 | Version history · reverted | config_agent_tab_13 | pane | AgentVersionHistoryViewBody + PaneToaster | reverted: toast "Reverted to version {n}."; matchesLatest disables the primary | CF-163 CF-165 CF-166 |
| R-c1-090 | Version history · revert failed | config_agent_tab_13 | pane | AgentVersionHistoryViewBody + PaneToaster | revert failed: toast with Retry; the pick stays | CF-164 |

### Agent tab · Agent menu

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-100 | Agent menu · editor | config_agent_tab_13 | pane | AgentMenu | canEdit=true: Version history, Rename, Export agent, Archive agent | CF-167 CF-168 CF-169 CF-173 CF-174 CF-175 |
| R-c1-101 | Agent menu · viewer | config_agent_tab_13 | pane | AgentMenu | canEdit=false: Version history, Export agent | CF-170 CF-171 CF-9011 |
| R-c1-102 | Agent menu · export waiting | config_agent_tab_13 | pane | AgentMenu | export not ready: the item is disabled with a tooltip | CF-172 CF-191 |
| R-c1-103 | Agent menu · inline rename | config_agent_tab_13 | pane | AgentMenu > InlineRenameInput | renaming=true; Enter or blur saves, Escape cancels | CF-176 CF-177 CF-9601 |
| R-c1-104 | Agent menu · rename failed | config_agent_tab_13 | pane | AgentMenu + PaneToaster | rename rejected: toast with Retry; the old name shows | CF-178 |
| R-c1-106 | Archive agent · confirm | config_agent_tab_13 | pane | PaneConfirmDialog (useAgentActions.archive) | open; destructive Archive | CF-180 CF-9606 CF-183 |
| R-c1-107 | Archive agent · archiving | config_agent_tab_13 | pane | PaneConfirmDialog > LoadingButton | archive pending | CF-9605 CF-182 |
| R-c1-108 | Archive agent · failed | config_agent_tab_13 | pane | PaneToaster | archive failed: toast with Retry; the dialog closed | CF-181 |
| R-c1-111 | Agent icon picker | config_agent_tab_13 | pane | AgentIconPicker | popover open; editable=true | CF-167 |
| R-c1-112 | Agent icon picker · viewer | config_agent_tab_13 | pane | AgentIconPicker | editable=false: the icon only, no trigger | CF-170 |

### Agent tab · Agent Configuration page

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-050 | Configuration page · Agent | config_agent_tab_13 | pane | AgentConfigurationScreen > PaneShell (page) > AgentTemplateControl > AgentTemplateSectionList | PageLayout title + Agent and Access segments; same order as the pane, no group titles | CF-78 CF-80 CF-81 CF-82 CF-92 CF-42 CF-1006 CF-1076 CF-1077 CF-11 CF-102 CF-101 CF-96 CF-76 CF-77 CF-94 CF-95 |
| R-c1-051 | Configuration page · loading | config_agent_tab_14 | pane | AgentConfigurationPageSkeleton > AgentSectionsSkeleton | real title and segments; sections skeleton | CF-67 CF-68 CF-69 CF-70 CF-72 CF-1033 |
| R-c1-052 | Configuration page · load failed | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneLoadView > ErrorBlock | load={kind:error,title,onRetry} | CF-73 CF-74 CF-75 |
| R-c1-053 | Configuration page · Access | config_agent_tab_14 | pane | AgentConfigurationScreen > AccessTab | segment=access (access area) | CF-79 |
| R-c1-054 | Configuration page · a view open | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneShell (page) > PaneViewChrome | a view open: page head and segments hidden; 760px column | CF-87 CF-93 |
| R-c1-055 | Automations page · loading | config_agent_tab_14 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList > AutomationPageGroups > AutomationGroup > ListRowSkeleton | page set; schedules or events load={kind:loading}: two groups of two two-line rows; New off with a tooltip until the revision loads | CF-97 |
| R-c1-056 | Channels page host | config_agent_tab_14 | pane | AgentChannelsScreen > PaneShell (page) | frame only; body from its own board | CF-98 CF-99 |
| R-c1-057 | Channels page · loading | config_agent_tab_14 | pane | AgentChannelsPageSkeleton > ListGroupSkeleton | rows=2 | CF-100 |
| R-c1-058 | Locked agent chip | config_agent_tab_14 | pane | LockedAgentChip | placement=toolbar or inline | CF-103 |
| R-c1-066 | Configuration page · save failed | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneToaster | useAgentSaveStatus={kind:failed} at the root: pinned toast + Retry | CF-107 |
| R-c1-071 | Configuration page · save failed in an open view | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneToaster | the same with a view open: toast above the footer, in the 760px column | CF-106 |

### Wide screens · agent pages

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-wide-001 | Wide · Configuration, Agent tab | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneShell (page) > AgentTemplateControl > AgentTemplateSectionList | as R-c1-050 at 1512px | - |
| R-wide-002 | Wide · Zendesk open | config_agent_tab_14 | pane | AgentConfigurationScreen > PaneShell (page) > IntegrationViewBody | integrationView open (integrations-mcp area) | - |
| R-wide-003 | Wide · Model open | config_agent_tab_15 | pane | AgentConfigurationScreen > PaneShell (page) > modelView > ModelPickerList | as R-c1-150 in the 760px column | - |
| R-wide-004 | Wide · Instructions open | config_agent_tab_15 | pane | AgentConfigurationScreen > PaneShell (page) > InstructionsViewBody > MarkdownEditor | room=wide; as R-c1-177w | - |
| R-wide-005 | Wide · Configuration, Access tab | config_agent_tab_15 | pane | AgentConfigurationScreen > AccessTab | segment=access at 1512px | - |
| R-wide-006 | Wide · Automations list | config_agent_tab_15 | pane | AgentAutomationsScreen > AutomationListScreen > AutomationList | ready at 1512px (automations area) | - |
| R-wide-007 | Wide · an automation open | config_agent_tab_15 | pane | AgentAutomationsScreen > AutomationViewBody | one automation open at 1512px (automations area) | - |
| R-wide-008 | Wide · Channels list | config_agent_tab_15 | pane | AgentChannelsScreen > PaneShell (page) | channel list at 1512px; body not changed | - |
| R-wide-009 | Wide · Slack open | config_agent_tab_15 | pane | AgentChannelsScreen > PaneViewChrome | Slack open at 1512px; body not changed | - |

### Agent tab · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-021 | Phone · Builder button pressed | config_sm_1 | compact window | ConfigurationHeader > PaneViewHeader | phone; panel.available.builder: action key="builder", display="icon"; pressed | CF-34 |
| R-c1-022 | Phone · no Builder available | config_sm_1 | compact window | PaneShell (phone) | Builder not available: no button | CF-33 |
| R-c1-023 | Phone · Instructions section screen | config_sm_1 | compact window | AgentTemplateControl > AgentTemplateSectionList (phone section screen) | section=instructions; PaneViewHeader back | CF-7 CF-8 CF-9 CF-10 CF-36 CF-1086 CF-1087 CF-1089 CF-1091 CF-1116 CF-9016 CF-9017 CF-27 CF-89 CF-90 CF-91 CF-88 |
| R-c1-024 | Phone · Instructions file row · edited and empty | config_sm_1 | compact window | InstructionsSection > ListRow | layout phone; file row; badge Edited, or value "Empty" | CF-9014 CF-9015 |
| R-c1-025 | Phone · section screen with bottom action | config_sm_1 | compact window | AgentTemplateControl > AgentTemplateSectionList (phone section screen) > PaneFooter | section with an add action: full-width primary at the bottom | CF-1088 R-c1-228 CF-2028 CF-2042 CF-2045 |
| R-c1-026 | Phone · empty section screen | config_sm_1 | compact window | AgentTemplateControl > AgentTemplateSectionList (phone section screen) > EmptyRow | items=[] | CF-1149 |
| R-c1-027 | Phone · Permissions section screen | config_sm_1 | compact window | PermissionsSection > PermissionPolicySelect | layout phone; section=permissions | CF-1128 |
| R-c1-028 | Phone · loading rows | config_sm_1 | compact window | PaneLoadView > AgentSectionsSkeleton | layout phone: 10 two-line rows | CF-1032 CF-71 CF-2038 R-frame-054 PF-174 |
| R-c1-070 | Phone · root bar and save status | config_sm_1 | compact window | PaneShell (phone) > PaneSaveIndicator | root bar; saving, just saved, unsaved | CF-118 |
| R-c1-091 | Phone · version list | config_sm_2 | compact window | AgentVersionHistoryViewBody > ListGroup, ListRow | layout phone; showsChanges=false; no selected row, no footer | CF-131 CF-147 |
| R-c1-092 | Phone · version changes | config_sm_2 | compact window | AgentVersionHistoryViewBody > ChangeSummary | layout phone; showsChanges=true; the version is the title of the bar; full-width Revert, no Cancel | CF-147 |
| R-c1-105 | Phone · rename sheet | config_sm_2 | compact window | AgentActionHost > FormDialog | request.kind="rename"; bottom sheet on a phone; saving=true draws the busy button and locks the sheet | CF-179 CF-9602 CF-9603 CF-9604 |
| R-c1-109 | Phone · More sheet | config_sm_2 | compact window | AgentMenu > BottomSheet | layout phone; leadingEntries=Configuration, Files, Builder; Archive last | CF-184 CF-185 CF-186 |
| R-c1-160 | Phone · Model view | config_sm_2 | compact window | modelView > ModelPickerList | layout phone: 44px rows, 16px search text; editable | CF-1189 |
| R-c3-158 | Phone · Build kit | config_sm_2 | compact window | BuildKitViewBody > ToolPermissionBody | layout phone; editable; two-line tool rows; no hero, no footer; apply immediate | CF-3473 |
| R-c3-055 | Phone · Configuration root | config_sm_2 | compact window | AgentTemplateControl > AgentTemplateSectionList (phone) | layout phone: one two-line row per section, meta = current value or item names, no counts | CF-3006 CF-3268 CF-3387 R-c1-020 CF-14 CF-31 CF-32 CF-35 CF-37 CF-21 CF-1080 CF-1081 CF-1082 CF-1083 CF-1084 CF-1085 CF-1090 CF-1107 CF-1115 CF-1128 CF-1143 CF-40 R-frame-027 PF-96 PF-94 PF-101 PF-102 PF-103 PF-104 PF-105 PF-167 |

### Agent tab · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c1-067 | Version chip · narrow bar | config_sm_3 | narrow pane | PaneSaveIndicator | layout size=narrow: icon only, aria-label holds the text | CF-115 |
| R-c1-178 | Instructions view · narrow tools | config_sm_3 | narrow pane | InstructionsViewBody > MarkdownEditor > MarkdownToolbar | room=min (narrow pane): the "Aa" menu holds the styles and the table | CF-1212 CF-1213 CF-1220 |
| R-c1-198 | Views follow the revision | config_sm_3 | narrow pane | AdvancedViewBody, SandboxViewBody (lazyView) | revision changes under an open view; configuration not loaded = skeleton, no write; one tree across the phone width | CF-1242 CF-1244 |
| R-c3-059 | Agent tab · narrow pane | config_sm_3 | narrow pane | AgentTemplateControl > AgentTemplateSectionList | layout docked size=narrow (320px) | R-c1-029 CF-188 |

## Integrations and MCP servers


### Integrations · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-001 | Agent tab · Integrations group (Playground) | config_integrations_1 | pane | integrationsSection > ListGroup, ListRow | rows=integrationRows; right={kind:none} or a Needs setup badge; onAdd set | CF-2075 CF-2078 CF-2080 CF-2081 CF-2085 CF-2087 CF-2088 CF-2089 CF-2094 CF-2097 CF-2161 |
| R-c2-002 | Integration rows · rolled-up status | config_integrations_1 | pane | integrationsSection > ListRow | end={kind:badge} from the row status; Old format as titleChip; actions=[remove] in its own place | CF-2090 CF-2091 CF-2092 CF-2093 |
| R-c2-003 | Integration rows · needs-setup reasons | config_integrations_1 | pane | integrationsSection > ListRow | right=badge Needs setup; tooltip=needsSetupReasonText(reason); no tooltip for an unknown reason | CF-2095 |
| R-c2-004 | Integration rows · hover, focus, loading name, no bridge | config_integrations_1 | pane | integrationsSection > ListRow | action=remove on hover and focus; title=humanized slug while the detail loads; disabled with a tooltip when onOpen is absent | CF-2096 CF-2098 CF-2106 |
| R-c2-005 | Remove integration · confirm | config_integrations_1 | pane | RemoveFromAgentDialog | open, name, body=connectionStays | CF-2127 CF-2262 |
| R-c2-006 | Integrations · empty | config_integrations_1 | pane | integrationsSection > EmptyRow | integrationRows=[]; icon=plugs; docsHref; no button | CF-2079 CF-2083 |
| R-c2-007 | Agent tab · read-only integrations | config_integrations_1 | pane | integrationsSection | disabled: no onAdd, no remove; rows=[] returns no section | CF-2084 CF-2123 |
| R-c2-008 | Integration rows · edited or invalid | config_integrations_1 | pane | integrationsSection > ListRow | row status Edited (info) or Invalid (unnamedGatewayAccounts holds its index; tooltip); no badge on the label | CF-2082 |
| R-c2-009 | Agent tab without integrations (no tools bridge) | config_integrations_1 | pane | integrationsSection, agentMcpSection | openAddIntegration absent and count 0; or the schema has no mcps field, or the harness runs no MCP: returns false. A saved agent with no mcps value still shows the section, as in the old app | CF-2073 CF-2074 CF-2336 |
| R-c2-010 | Agent tab · names while loading | config_integrations_1 | pane | integrationsSection > ListRow | useToolIntegrationDetail loading: title=humanized slug, same row height | CF-2076 CF-2077 CF-2104 CF-2105 CF-2107 CF-2337 |

### Integrations · Integration view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-020 | Integration view · loading | config_integrations_1 | pane | IntegrationViewSkeleton | lazy chunk or first load; Suspense fallback of integrationView | CF-2108 CF-2109 |
| R-c2-021 | Integration view · shared account | config_integrations_2 | pane | IntegrationViewBody | entry.accountSource=agent; permissions set; header menu=[Remove from agent] | CF-2110 CF-2112 CF-2116 CF-2120 CF-2122 CF-2125 CF-2128 CF-2178 CF-2184 CF-2187 CF-2195 |
| R-c2-022 | Integration view · named account | config_integrations_2 | pane | IntegrationViewBody > AccountNameField | row.account set or siblingRows>0; problem=null | CF-2121 CF-2129 CF-2154 |
| R-c2-023 | Account name · errors | config_integrations_2 | pane | AccountNameField | problem=empty, pattern or taken; reserved error line | CF-2155 CF-2156 CF-2157 CF-2158 |
| R-c2-024 | Integration view · read-only | config_integrations_2 | pane | IntegrationViewBody | writer.readOnly: Banner lock, ScopeSwitch, selects and tools disabled; search enabled; no header menu | CF-2133 CF-2153 CF-2159 CF-2164 CF-2165 CF-2192 CF-2229 |
| R-c2-025 | Item removed while open | config_integrations_2 | pane | RemovedItemState > EmptyBlock | row not found by key; onBack | CF-2111 CF-2130 CF-2354 |
| R-c2-026 | Integration view · old format | config_integrations_2 | pane | IntegrationViewBody > Banner | row.entry absent (legacy); tone=info; hero badge Old format; opening writes nothing; action Convert when conversionOf(target) can fold the entries | CF-2119 CF-2216 |
| R-c2-027 | Integration view · title badges | config_integrations_2 | pane | IntegrationHero | status=notConnected, attention reason, connection Inactive or Pending, or none | CF-2113 CF-2114 CF-2115 CF-2117 CF-2118 CF-2538 |

### Integrations · Integration account part

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-030 | Account part · Personal, your account | config_integrations_2 | pane | IntegrationAccountBlock > ScopeSwitch, AccountSelect | accountSource=user; value=USE_MY_DEFAULT; levels=[me, project] | CF-2131 CF-2132 CF-2139 |
| R-c2-031 | Account select · open | config_integrations_3 | pane | AccountSelect | open; options=my accounts; last action row=connect another (owner user) | CF-2143 CF-2150 CF-2151 CF-2152 |
| R-c2-032 | Account part · no account yet, no-person warning | config_integrations_3 | pane | IntegrationAccountBlock > NoPersonBanner | accountSource=user; useRunsWithoutPerson=true; my accounts=[] | CF-2137 CF-2138 CF-2381 |
| R-c2-033 | Your account select · loading, saving, failed | config_integrations_3 | pane | AccountSelect | connections loading or not read: skeleton; choice.busy: spinner; choice.failed: toast with Retry, value kept | CF-2140 CF-2141 CF-2142 |
| R-c2-034 | Account part · Project, shared account | config_integrations_3 | pane | IntegrationAccountBlock | accountSource=agent; shared=[]; placeholder=noSharedAccountYet | CF-2136 CF-2145 CF-2147 |
| R-c2-035 | Shared account select · open | config_integrations_3 | pane | AccountSelect | open; options=sharedAccountOptions(); a saved slug that is gone has meta Not in project | CF-2148 CF-2149 |
| R-c2-036 | Account part · no switch | config_integrations_3 | pane | IntegrationAccountBlock | showAccountSwitch=false or personalTaken: no ScopeSwitch; onlySharedPicked: select locked, no caret | CF-2134 CF-2135 CF-2144 CF-2146 |

### Integrations · Permission body

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-040 | Default permission · menu open | config_integrations_3 | pane | DefaultPermissionSelect | open; options=INTEGRATION_PRESETS, custom disabled after a separator; tooltip=help | CF-2166 CF-2168 CF-2170 CF-2197 CF-2198 CF-2199 |
| R-c2-041 | Default permission · custom | config_integrations_4 | pane | DefaultPermissionSelect | value=custom; overrideCount=3 | CF-2169 |
| R-c2-042 | Per-tool select · open | config_integrations_4 | pane | PermissionPolicySelect | open; options=allow, ask, deny, inherit; aria-label with the tool name | CF-2193 CF-2200 CF-2201 |
| R-c2-043 | Tool rows · stale, locked, deny, truncation | config_integrations_4 | pane | ToolPermissionRow; HiddenToolRules | tool.stale (staleLabel badge); permission=deny; long text truncated. No locked row: a tool that the server's filter hides is not listed, and a rule that it still has shows in HiddenToolRules with Remove | CF-2185 CF-2186 CF-2188 CF-2190 |
| R-c2-044 | Tool groups · many tools | config_integrations_4 | pane | ToolPermissionBody > ToolGroups | catalog.status=ready, 37 tools: every row, no page size, no fold | CF-2179 CF-2180 CF-2181 CF-2183 |
| R-c2-045 | Permission body · tools loading | config_integrations_4 | pane | ToolPermissionBody > ToolGroups | catalog.kind=loading: real search field, label and row skeletons | CF-2167 CF-2174 CF-2359 CF-2360 |
| R-c2-046 | Tool search · no match | config_integrations_4 | pane | ToolPermissionBody | query with no match: EmptyBlock with Clear search; match in one group: EmptyRow in the other | CF-2171 CF-2177 CF-2182 |
| R-c2-047 | Tool list · failed or empty | config_integrations_4 | pane | ToolPermissionBody | catalog.status=error: Banner warning with Retry, no search; ready and empty: EmptyBlock wrench | CF-2172 CF-2175 CF-2176 |
| R-c2-048 | Permission body · inert under a banner | config_integrations_5 | pane | ToolPermissionBody | blocked=Banner with action: controls disabled at 50% | CF-2162 CF-2163 CF-2173 |

### Integrations · Permission select and glyphs

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-050 | Permission select · trigger sizes | config_integrations_5 | pane | DefaultPermissionSelect, PermissionPolicySelect | rest and disabled, each value | CF-2194 CF-2196 CF-2202 |

### Integrations · Expandable description

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-055 | Tool description · truncated with tooltip | config_integrations_5 | pane | ToolPermissionRow | description long: truncate and row tooltip (320px); description absent: No description | CF-2203 CF-2204 CF-2205 CF-2206 CF-2207 CF-2208 CF-2209 CF-2211 CF-2212 |

### Integrations · Integration permission drawer

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-060 | Integration permission sheet | config_integrations_5 | pane | not built: the permissions are part of the integration view (R-c2-021), and nothing opens them as a separate view | - | CF-2213 CF-2214 CF-2217 CF-2218 |
| R-c2-061 | Integration permission view · loading | config_integrations_5 | pane | not built: no separate permission view (R-c2-060); the integration view has its own skeleton (R-c2-020) | - | CF-2215 |
| R-c2-062 | MCP permission sheet (from the server form) | config_integrations_5 | pane | McpPermissionsViewBody > McpHero, ToolPermissionBody | useMcpPermissionSource(slug); toolPrefix; pushed by McpRepairViewBody; badge only when not connected | CF-9618 |

### Integrations · Add integration view and catalog

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-080 | Add integration · catalog | config_integrations_5 | pane | IntegrationAddViewBody > IntegrationCatalog | target=agent_draft; adding set; groups On this agent, Connected, All apps | CF-2234 CF-2236 CF-2238 CF-2240 CF-2241 CF-2243 CF-2244 CF-2246 CF-2247 CF-2248 CF-2249 CF-2263 CF-2264 CF-2269 CF-2270 CF-2271 CF-2272 CF-2273 CF-2274 CF-2275 CF-2286 CF-2287 CF-2288 |
| R-c2-081 | Browse integrations (chat, playground) | config_integrations_5 | pane | IntegrationAddViewBody > IntegrationCatalog | target=project: adding absent, title Browse integrations; also a read-only agent | CF-2235 CF-2237 CF-2268 CF-2285 |
| R-c2-082 | Add integration · loading | config_integrations_6 | pane | ListGroupSkeleton | chunk loading, or catalogLoading and connectionsLoading (each group on its own) | CF-2233 CF-2242 CF-2250 |
| R-c2-083 | Add integration · next page loading | config_integrations_6 | pane | IntegrationCatalog | isFetchingNextPage: 2 skeleton rows at the end of All apps | CF-2251 CF-2537 |
| R-c2-084 | Add integration · app list failed | config_integrations_6 | pane | IntegrationCatalog > Banner | catalogError and integrations=[]; Retry busy while refetching | CF-2252 CF-2253 CF-2254 |
| R-c2-085 | Add integration · no apps match | config_integrations_6 | pane | IntegrationCatalog > EmptyBlock | query set, no rows; action=Clear search; searching: spinner in the field | CF-2239 CF-2255 CF-2256 CF-2258 |
| R-c2-086 | Add integration · empty category | config_integrations_6 | pane | IntegrationCatalog > EmptyBlock | category set, query empty, no rows; no action | CF-2257 |

### Integrations · Catalog rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-090 | Catalog rows · added, old format, attention | config_integrations_6 | pane | IntegrationCatalog > ConnectionRow | state=added, old format, inactive, pending (caret, opens FinishConnectionDialog) or addable | CF-2245 CF-2276 CF-2277 CF-2278 CF-2279 CF-2280 |
| R-c2-091 | Catalog row · add as another account | config_integrations_6 | pane | ConnectionRow > NameAccountForm | addsAccount, accountDraft set; problem=taken in the second copy | CF-2160 CF-2265 CF-2266 CF-2267 CF-2281 CF-2282 CF-2283 CF-2284 |

### Integrations · Connection actions

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-095 | Connection actions · menu | config_integrations_6 | pane | ListRow menu (useConnectionVerbs) | open; onRefresh, onRevoke, onRemoveFromAgent, onDelete | CF-2289 CF-2290 CF-2294 |
| R-c2-096 | Connection actions · member, not on agent | config_integrations_6 | pane | ListRow menu (useConnectionVerbs) | canManageProject=false: onRefresh, plus onRemoveFromAgent only when added | CF-2291 CF-2292 CF-2293 |
| R-c2-097 | Refresh · done | config_integrations_7 | pane | IntegrationCatalog + PaneToaster | useRefreshToolConnection success toast | CF-2295 CF-2296 |
| R-c2-098 | Refresh · failed or blocked | config_integrations_7 | pane | IntegrationCatalog + PaneToaster | refresh failed: error toast with Retry; popup refused: warning toast | CF-2297 CF-2298 |
| R-c2-099 | Revoke connection · confirm | config_integrations_7 | pane | ConnectionActionDialog | action=revoke; state=idle | CF-2299 CF-2303 |
| R-c2-100 | Delete connection · working | config_integrations_7 | pane | ConnectionActionDialog | action=delete; state=busy | CF-2300 CF-2301 |
| R-c2-101 | Delete connection · failed | config_integrations_7 | pane | ConnectionActionDialog | action=delete; state=failed with a message (Banner) | CF-2302 |
| R-c2-102 | Finish connecting · OAuth | config_integrations_7 | pane | FinishConnectionDialog | connection pending, oauth; state=idle | CF-2304 CF-2307 |
| R-c2-103 | Finish connecting · API key | config_integrations_7 | pane | FinishConnectionDialog | connection pending, api_key: no Authorize | CF-2305 |
| R-c2-104 | Finish connecting · authorizing | config_integrations_8 | pane | FinishConnectionDialog | oauth; authorizing=true | CF-2306 |

### Integrations · Category filters

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-105 | Category select · open | config_integrations_8 | pane | CategorySelect > PaneSearchMenu | open; row checked=the chosen category | CF-2309 CF-2313 CF-2314 CF-2536 |
| R-c2-106 | Category select · loading, no match, hidden | config_integrations_8 | pane | CategorySelect > PaneSearchMenu | loading: solid block; search with no match; failed with no cache: not drawn | CF-2310 CF-2311 CF-2312 |

### Integrations · Connect app view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-110 | Connect app · loading | config_integrations_8 | pane | ConnectFormSkeleton | integration detail or chunk loading; askOwner; Connect disabled | CF-2318 |
| R-c2-111 | Connect app · form | config_integrations_8 | pane | IntegrationConnectViewBody > ConnectFormFields | owners=[user, project]; authSchemes has both; valid | CF-2316 CF-2317 CF-2320 CF-2321 CF-2322 CF-2324 CF-2325 CF-2327 CF-2331 |
| R-c2-112 | Connect app · name missing | config_integrations_8 | pane | IntegrationConnectViewBody > ConnectFormFields | name empty: valid=false, invalidReason; field error after submit | CF-2323 |
| R-c2-113 | Connect app · waiting for sign-in | config_integrations_8 | pane | IntegrationConnectViewBody | form.signingIn: ViewForm.busy, ViewFooterStart status, fields disabled | CF-2259 CF-2260 CF-2261 CF-2328 CF-2329 CF-2334 |
| R-c2-114 | Connect app · create failed | config_integrations_8 | pane | IntegrationConnectViewBody + PaneToaster | create failed: error toast with Retry; form kept | CF-2332 CF-2333 |
| R-c2-115 | Connect · popup blocked | config_integrations_9 | pane | IntegrationConnectViewBody, McpConnectViewBody + PaneToaster | popup refused: warning toast, then redirect | CF-2330 CF-9516 |
| R-c2-116 | Connect app · could not load | config_integrations_9 | pane | IntegrationConnectViewBody > ErrorBlock | query.isError and no integration; onRetry; actionRow=false | CF-2319 |
| R-c2-117 | Connect app · sign-in cancelled | config_integrations_9 | pane | IntegrationConnectViewBody | sign-in cancelled: form.phase=idle, form kept | CF-2335 |

### Integrations · Owner switch

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-037 | Owner switch · to Only me, you have no Zendesk account | config_integrations_9 | pane | IntegrationAccountBlock > ListRow | side=me; my accounts=[]; action=Connect {app} (owners=[user]) | CF-2137 CF-2138 CF-2381 |
| R-c2-038 | Owner switch · to Project, the project has no Zendesk account | config_integrations_9 | pane | IntegrationAccountBlock > ListRow | side=project; shared=[]; action=Connect {app} (owners=[project]) | CF-2136 CF-2145 CF-2147 |
| R-c2-039 | Owner switch · back to Project, Support inbox is still picked | config_integrations_9 | pane | IntegrationAccountBlock | side me then project: the last project slug comes back from the kept pick | CF-2136 CF-2145 CF-2147 |

### MCP servers · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-120 | Agent tab · MCP servers group | config_mcp_servers_1 | pane | McpServersSectionBody > ListGroup, ListRow | items; right=badge Needs setup or Invalid with a reason tooltip | CF-2338 CF-2339 CF-2341 CF-2343 CF-2344 CF-2345 CF-2346 CF-2347 CF-2348 |
| R-c2-121 | Agent tab · no MCP servers | config_mcp_servers_1 | pane | McpServersSectionBody > EmptyRow | items=[]; icon=hard-drives; docsHref; no button | CF-2340 |
| R-c2-122 | MCP rows · endpoints loading | config_mcp_servers_1 | pane | McpServersSectionBody > ListRow | mcpEndpointsQuery pending: title=stored prefix, mark=skeleton | CF-2342 CF-2529 CF-2530 |
| R-c2-123 | Remove MCP server · confirm | config_mcp_servers_1 | pane | RemoveFromAgentDialog | open; name=endpoint name or slug | CF-2349 CF-2350 CF-2374 CF-2404 |

### MCP servers · MCP server view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-130 | MCP server view · loading | config_mcp_servers_1 | pane | McpServerViewSkeleton | chunk or endpoints loading; header menu disabled | CF-2351 |
| R-c2-131 | MCP server view · agent server | config_mcp_servers_1 | pane | McpServerViewBody | params={item}; accountSource=agent; status=connected; ready | CF-2352 CF-2353 CF-2357 CF-2370 CF-2371 CF-2373 |
| R-c2-132 | MCP presets · menu | config_mcp_servers_1 | pane | DefaultPermissionSelect | open; options=MCP_PRESETS; allow_reads disabled until the tool list is ready | CF-2361 |
| R-c2-133 | MCP server view · login expired | config_mcp_servers_1 | pane | McpServerViewBody > McpHero | projectStatus=expired: badge and Reconnect; ToolPermissionBody disabled, no error | CF-2355 CF-2358 CF-2367 CF-2375 |
| R-c2-135 | MCP tools · not connected | config_mcp_servers_1 | pane | McpServerViewBody > McpHero | status=not connected: badge and Connect; listTools=false | CF-2362 CF-2368 |
| R-c2-136 | MCP tools · server did not answer | config_mcp_servers_1 | pane | ToolPermissionBody > Banner | failure={reason:unreadable, retryable:true}; Retry | CF-2364 CF-2366 |
| R-c2-137 | MCP tools · no access or unreadable | config_mcp_servers_2 | pane | ToolPermissionBody > Banner | failure={reason:noAccess} or {reason:refused, message}; no Retry | CF-2363 CF-2365 |
| R-c2-138 | MCP tools · none | config_mcp_servers_2 | pane | ToolPermissionBody > EmptyBlock | tools=[] ready; emptyLabel=server offers no tools | CF-2369 |
| R-c2-139 | MCP tools · filtered and stranded rules | config_mcp_servers_2 | pane | ToolPermissionBody > HiddenToolRules | stale tools; footNote=filter-hidden rules with Remove | CF-2372 |
| R-c2-140 | Project MCP server · read-only list | config_mcp_servers_2 | pane | McpServerViewBody | params={connectionSlug}: target=project, disabled, no account part; caller=Settings View tools | CF-2356 CF-2376 |

### MCP servers · MCP account part

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-145 | MCP account · signed in | config_mcp_servers_2 | pane | McpAccountBlock > ListRow | source=user; user_sign_in.is_ready; action=Sign out (busy while pending) | CF-2378 CF-2382 |
| R-c2-146 | MCP account · not signed in, personal off | config_mcp_servers_2 | pane | McpAccountBlock > ScopeSwitch, EmptyRow | user_sign_in=null: Sign in; offerPersonal=false: Only me disabled with a tooltip | CF-2379 CF-2383 |
| R-c2-147 | MCP account · sign-in expired | config_mcp_servers_2 | pane | McpAccountBlock > ListRow | user_sign_in.is_ready=false: meta Expired, action Sign in | CF-2384 |
| R-c2-148 | MCP account · token server | config_mcp_servers_2 | pane | McpAccountBlock > YourToken | auth_mode=api_key: idle, saving, rejected | CF-2385 CF-2386 CF-2387 |
| R-c2-149 | MCP account · read-only or hidden | config_mcp_servers_3 | pane | McpAccountBlock | disabled: no sign-in row; auth_mode=none and source=agent: returns null | CF-2377 CF-2380 CF-2388 |

### MCP servers · Add MCP server view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-150 | Add MCP server · list | config_mcp_servers_3 | pane | McpAddViewBody > McpAddServerList | options in 3 groups; ConnectionRow right=add, reconnect or menu | CF-2390 CF-2392 CF-2396 CF-2397 CF-2398 CF-2399 CF-2402 CF-2408 |
| R-c2-151 | Add MCP server · row menu | config_mcp_servers_3 | pane | ListRow menu (useConnectionVerbs) | open on an added row; onRevoke absent | CF-2401 CF-2403 |
| R-c2-152 | Add MCP server · adding | config_mcp_servers_3 | pane | not built: the add is one local draft write and the server view opens in the same step, so no adding state can be seen | - | CF-2400 |
| R-c2-153 | Add MCP server · empty project | config_mcp_servers_3 | pane | McpAddServerList > EmptyBlock | options=[] and not loading; action=Connect (primary) | CF-2391 |
| R-c2-154 | Add MCP server · loading | config_mcp_servers_3 | pane | ListGroupSkeleton | loading; real search and Connect; 3 rows | CF-2389 CF-2393 |
| R-c2-155 | Add MCP server · failed | config_mcp_servers_3 | pane | McpAddServerList > ErrorBlock | error=true; On this agent rows from the agent config; search disabled | CF-2394 |
| R-c2-156 | Add MCP server · no match | config_mcp_servers_3 | pane | McpAddServerList > EmptyBlock | query with no match; Clear search | CF-2395 |
| R-c2-157 | Delete MCP connection · busy and failed | config_mcp_servers_3 | pane | ConnectionActionDialog | action=delete (MCP endpoint); state=busy or failed | CF-2405 CF-2406 CF-2407 |

### MCP servers · Connect MCP server view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-160 | Connect MCP · server URL | config_mcp_servers_3 | pane | McpConnectViewBody > useMcpConnectScreens | status=url_entry; owners=[user, project]; confirmBlockedReason in the footer | CF-2409 CF-2410 CF-2411 CF-2435 CF-9620 |
| R-c2-161 | Connect MCP · checking URL | config_mcp_servers_4 | pane | McpConnectViewBody > ListGroupSkeleton | status=checking_url | CF-2412 |
| R-c2-162 | Connect MCP · unreachable | config_mcp_servers_4 | pane | McpConnectViewBody > Banner details | status=check_failed; cause=unreachable; response open | CF-2413 CF-2416 |
| R-c2-163 | Connect MCP · not MCP, old SSE | config_mcp_servers_4 | pane | McpConnectViewBody > Banner details | cause=not_an_mcp_server or unsupported_transport; response closed | CF-2414 CF-2415 |
| R-c2-164 | Connect MCP · OAuth detected | config_mcp_servers_4 | pane | McpConnectViewBody > ListRow, AuthModeSelector, Disclosure | status=naming; path=oauth; detected=oauth; advanced closed | CF-2417 CF-2419 CF-2432 CF-9019 CF-9022 CF-9023 CF-9024 |
| R-c2-165 | Connect MCP · OAuth advanced open | config_mcp_servers_4 | pane | OAuthAdvancedFields | open; clientId set; redirectUri; scopesOffered; copied state | CF-2420 CF-2539 CF-9027 CF-9028 CF-9029 CF-9030 CF-9031 |
| R-c2-166 | Connect MCP · own OAuth app needed | config_mcp_servers_4 | pane | OAuthAdvancedFields | needsOwnApp=true: required OAuth app block, no Advanced without scopes | CF-2427 CF-9025 CF-9026 |
| R-c2-167 | Connect MCP · OAuth unavailable, away hint | config_mcp_servers_4 | pane | AuthModeSelector | oauthSelectable=false; or value differs from detected: one hint line | CF-9020 CF-9021 |
| R-c2-168 | Connect MCP · legacy transport warning | config_mcp_servers_4 | pane | McpConnectViewBody > Banner | probe.legacy_transport_suspected; tone=warning | CF-2418 |
| R-c2-169 | Reconnect MCP · OAuth settings loading or unreadable | config_mcp_servers_4 | pane | McpConnectViewBody > OAuthAdvancedFields, Banner | reconnect; savedOauthConfig=loading or failed (Retry) | CF-2421 CF-9032 CF-9041 |
| R-c2-170 | Connect MCP · waiting for consent | config_mcp_servers_4 | pane | McpConnectViewBody > useMcpConnectScreens | status=awaiting_consent; onOpenAgain | CF-2422 CF-2425 |
| R-c2-171 | Connect MCP · setting up | config_mcp_servers_5 | pane | McpConnectViewBody > useMcpConnectScreens | status=saving: sealed, no action, Cancel disabled, Connect busy | CF-2423 CF-2436 CF-9619 |
| R-c2-172 | Connect MCP · consent refused or create failed | config_mcp_servers_5 | pane | McpConnectViewBody > Banner | status=consent_cancelled, consent_failed, scopes_failed or create_failed; confirmLabel=Try again | CF-2424 CF-2430 |
| R-c2-173 | Connect MCP · API key | config_mcp_servers_5 | pane | CredentialBindingFields, SecretSelect | path=api_key; binding={header, Authorization, Bearer} | CF-2426 CF-9033 CF-9034 CF-9036 CF-9039 CF-9040 CF-9042 |
| R-c2-174 | Connect MCP · project secret menu | config_mcp_servers_5 | pane | SecretSelect | open; secrets listed or empty block; last row=Create secret | CF-2431 |
| R-c2-175 | Connect MCP · key rejected | config_mcp_servers_5 | pane | CredentialBindingFields, SecretSelect, Banner | status=verify_failed: invalid fields, one banner | CF-2428 CF-9035 |
| R-c2-176 | Connect MCP · prefix and binding variants | config_mcp_servers_5 | pane | CredentialBindingFields | prefix=custom; kind=query; url with {secret} and kind is not url | CF-9037 CF-9038 |
| R-c2-177 | Connect MCP · Basic credentials | config_mcp_servers_5 | pane | BasicCredentialHelper | binding.prefix=Basic; username with a colon | CF-9043 CF-9044 CF-9045 |
| R-c2-178 | Connect MCP · no auth refused | config_mcp_servers_5 | pane | McpConnectViewBody > Banner | path=none; status=verify_failed | CF-2429 |
| R-c2-179 | Reconnect MCP · API key | config_mcp_servers_5 | pane | McpConnectViewBody | reconnect target with authMode=api_key; Name and Server URL disabled | CF-2433 |

### MCP servers · New secret view (from Connect MCP)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-190 | New secret (from Connect MCP) · text | config_mcp_servers_6 | pane | SecretFormViewBody > SecretForm | params={seed:{name, value}, onCreated}; format=text; slug line closed | CF-9502 CF-9503 |
| R-c2-191 | New secret · slug edit and slug taken | config_mcp_servers_6 | pane | SecretForm | slugOpen or slugError (409); Save off | CF-9504 |
| R-c2-192 | New secret · invalid variable name | config_mcp_servers_6 | pane | SecretForm | defaultEnvError; Save off | CF-9506 |
| R-c2-193 | New secret · switching format clears the value | config_mcp_servers_6 | pane | SecretForm | formatCleared after a switch with a value; kvRows=[] | CF-9505 |
| R-c2-194 | New secret · JSON fields | config_mcp_servers_6 | pane | SecretForm > SecretFieldsTable | format=json; one row per type | CF-9507 CF-9509 |
| R-c2-195 | New secret · duplicate keys | config_mcp_servers_6 | pane | SecretForm > SecretFieldsTable | duplicateKeys has username; Save off | CF-9508 |
| R-c2-197 | New secret · saving and save outcomes | config_mcp_servers_6 | pane | SecretFormViewBody + PaneToaster | save failed: toast with Retry; values kept | CF-9510 |

### MCP servers · MCP fix view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-185 | MCP fix view | config_mcp_servers_7 | pane | McpFixViewBody > ListGroup, ListRow | servers; right by fix state: badge+action, busy, value Connected | CF-2437 CF-2438 CF-2439 CF-2440 CF-2441 CF-2442 CF-2443 CF-2444 CF-2445 |

### MCP servers · MCP item form

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-030 | Item view · MCP server repair | config_mcp_servers_7 | pane | McpRepairViewBody | entry with a connection; dirty: Save on | CF-2481 CF-2482 CF-2491 CF-2492 CF-2493 CF-2498 CF-2499 |
| R-c3-037 | MCP item form · no connection picked | config_mcp_servers_7 | pane | McpRepairViewBody | no connection selected; Set permissions disabled with a tooltip | CF-2494 CF-2500 |
| R-c3-038 | MCP item form · no connections in the project | config_mcp_servers_7 | pane | McpRepairViewBody > Select | open; endpoints=[]; last row=Connect | CF-2496 |
| R-c3-039 | MCP item form · connection gone or needs setup | config_mcp_servers_7 | pane | McpRepairViewBody | selected slug not found (field error); endpoints unread: skeletons; or requirement: row badge Needs setup | CF-2495 CF-2497 |
| R-c3-040 | MCP item form · legacy server and reserved prefix | config_mcp_servers_7 | pane | McpRepairViewBody > Banner | isLegacyMcpItem; or prefix=RESERVED_TOOL_PREFIX (field error) | CF-2501 CF-2502 |
| R-c3-041 | MCP item form · read-only | config_mcp_servers_7 | pane | McpRepairViewBody | readOnly: every control disabled | CF-2505 |
| R-c3-042 | MCP item form · permissions view | config_mcp_servers_7 | pane | McpPermissionsViewBody | pushed by Set permissions; presets, groups and writes from useMcpPermissionSource | CF-2503 |
| R-c3-043 | MCP item form · connect journey | config_mcp_servers_7 | pane | McpConnectViewBody | pushed from McpRepairViewBody; owners=[project]: no scope field; url empty | CF-2504 |

### Integrations · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-011 | Phone · Integrations section screen | config_sm_3 | compact window | integrationsSection > ListRow (phone section screen) | layout.kind=phone; phoneAction=Add integration; the same rows, reason or status as badge | CF-2086 CF-2099 CF-2100 CF-2101 CF-2102 CF-2103 |
| R-c2-012 | Phone · remove integration sheet | config_sm_3 | compact window | RemoveFromAgentDialog | layout.kind=phone: bottom sheet; body=accountsStay (accountSource=user) | CF-2126 |
| R-c2-028 | Phone · integration view, read-only | config_sm_3 | compact window | IntegrationViewBody | writer.readOnly, layout.kind=phone; no hero (title is in the phone header) | CF-2124 CF-2191 CF-2210 |

### Integrations · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-087 | Add integration · narrow pane | config_sm_4 | narrow pane | IntegrationAddViewBody > IntegrationCatalog | layout.size=narrow | - |

### MCP servers · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c2-180 | Connect MCP · narrow pane | config_sm_4 | narrow pane | McpConnectViewBody > useMcpConnectScreens | layout.size=narrow | - |

## Skills


### Skills · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-045 | Skills · built-in rows | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | skills=[agent-only, registry, built-in]; built-in row right={kind:'locked'}, onOpen set | CF-3002 CF-3004 CF-3016 CF-3017 CF-3018 CF-3021 CF-3022 CF-3024 CF-3026 CF-3041 CF-3503 CF-3262 CF-3263 CF-3266 CF-3271 CF-3273 CF-3274 CF-2448 CF-3382 CF-3383 |
| R-c3-047 | Skills · empty | config_skills_1 | pane | SkillsSection > GroupLabel + EmptyRow | skills=[]; icon=Compass, text=section help, docsHref=guides/manage-skills; label action '+' | CF-3003 CF-3005 CF-3010 CF-3011 CF-3012 |
| R-c3-048 | Skills · hover, focus and the "+" | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | row hover / focus-visible; right={kind:'action', icon:Trash, label:'Remove {name}'}; GroupLabel action tooltip 'Add skill' -> openView(skillAddView) | CF-3007 CF-3008 CF-3027 CF-3029 CF-3030 CF-3046 CF-3044 |
| R-c3-049 | Skills · draft status marks | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | skillStatusFor(skill) = new \| edited \| incomplete -> right={kind:'badge', tone, tooltip} | CF-3035 CF-3036 CF-3037 CF-3042 CF-3043 CF-3028 |
| R-c3-050 | Skills · registry marks | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | skillStatusFor = update available (warning) \| archived (destructive); draft status first; badge hides in place on row hover | CF-3039 CF-3040 CF-3500 CF-3501 CF-3502 CF-3504 CF-3505 CF-3506 |
| R-c3-051 | Skills · read-only | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | disabled=true: no label action, no row action, no onOpen; skills=[] draws the label only | CF-3009 CF-3015 CF-3032 CF-3490 |
| R-c3-052 | Skills · fallbacks, long text, new agent | config_skills_1 | pane | SkillsSection > GroupLabel + ListGroup + ListRow | describeSkill fallbacks 'Skill' / 'Skill reference'; truncated name; !committed -> no draft badge | CF-3019 CF-3020 CF-3023 CF-3033 CF-3034 CF-3038 |
| R-c3-053 | Remove skill · registry skill | config_skills_1 | pane | SkillsSection + PaneToaster | removeWithUndo('skill', index) on a registry entry; toast {text:'Removed {name}.', action:Undo, 5s}; row height 200ms | CF-3048 CF-3050 CF-3051 CF-3053 CF-3054 |
| R-c3-054 | Remove skill · agent-only skill | config_skills_1 | pane | SkillsSection + PaneToaster | removeWithUndo('skill', index) on an agent-only entry; same toast | CF-3049 CF-3052 |

### Skills · Skill view chrome

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-060 | Skill view · loading | config_skills_2 | pane | SkillViewSkeleton | meta=false; header Files and '···' disabled; lazyView fallback; footer disabled | CF-3060 CF-3061 |
| R-c3-061 | Agent-only skill view | config_skills_2 | pane | SkillViewBody > AgentOnlySkillBody > SkillPaneEditor | draft, readOnly=false, dirty; SkillHero without meta; useViewForm{dirty,valid} | CF-3064 CF-3067 CF-3084 CF-3087 CF-3088 CF-3100 CF-3103 CF-3106 CF-3115 CF-3124 CF-3126 CF-3127 CF-3128 CF-3129 CF-3132 CF-3133 CF-3135 CF-3136 CF-3137 CF-3139 CF-3140 CF-3158 CF-3226 |
| R-c3-062 | Skill view · Skill actions menu | config_skills_2 | pane | AgentOnlySkillBody > SkillActionsMenu | actions=[publish, download]; open | CF-3069 CF-3071 CF-3073 CF-3074 CF-3075 |
| R-c3-063 | Skill view · name cleared | config_skills_2 | pane | AgentOnlySkillBody > SkillHero + SkillActionsMenu | draft.name=''; nameProblem='missing'; publish disabled with tooltip; crumb=skillKey | CF-3068 CF-3072 CF-3085 CF-3117 |
| R-c3-064 | Skill view · publishing | config_skills_2 | pane | SkillViewBody > AgentOnlySkillBody > SkillPaneEditor | publish.kind='publishing': header action 'Publishing' with a spinner, busyReason set (menu off, fields disabled), Save off | CF-3077 CF-3156 |
| R-c3-065 | Skill view · publish refused | config_skills_2 | pane | AgentOnlySkillBody > Banner | publish={kind:'refused', reason}; tone='destructive', first in body | CF-3078 CF-3507 CF-3508 CF-3079 CF-3509 |
| R-c3-066 | Skill view · publish failed | config_skills_2 | pane | AgentOnlySkillBody + PaneToaster | publish={kind:'failed'}; toast 'Could not publish the skill.' with Retry | CF-3080 CF-3510 CF-3511 CF-3081 |
| R-c3-067 | Skill view · published | config_skills_2 | pane | SkillViewBody > RegistrySkillViewBody | entry is now an embed with the same name (findSkillByKey); renamed skill -> nav.cancel() | CF-3082 CF-3083 CF-3512 CF-3066 CF-3063 |
| R-c3-068 | Skill view · removed elsewhere | config_skills_3 | pane | SkillViewBody > RemovedItemState | entry not found; message, onBack; crumb=key | CF-3065 |
| R-c3-069 | Skill view · leave with changes | config_skills_3 | pane | UnsavedChangesDialog | ViewForm.leaveDescription=saveOrDiscardDraft | CF-3086 CF-3347 |
| R-c3-072 | Skill view · builder-owned or Agenta skill | config_skills_3 | pane | SkillViewBody > AgentOnlySkillBody > SkillPaneEditor | access='locked' from isReadOnlySkill(entry, scope): neutral Banner 'The builder manages this skill...', hasFiles=false; no menu, no footer | CF-3090 |

### Skills · Skill view form

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-074 | Skill form · bundled file open | config_skills_3 | pane | SkillPaneEditor > SkillFileView | openPath='scripts/score.py'; path line over a mono Textarea, no toolbar | CF-3101 CF-3104 CF-3109 CF-3142 CF-3144 CF-3150 CF-3152 CF-3187 |
| R-c3-075 | Skill form · just-added file | config_skills_3 | pane | SkillPaneEditor > SkillFileView | file named in the tree, then opened with focus: path line with its name, content=''; the board's nameless 'New file' path line is not drawn | CF-3102 CF-3105 CF-3110 CF-3143 CF-3200 |
| R-c3-076 | Skill form · file path errors | config_skills_3 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | editing.edit={kind:'rename', path}; editing.check gives the error line of the field | CF-3145 CF-3146 CF-3147 CF-3148 CF-3149 |
| R-c3-077 | Files · programs off | config_skills_3 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | file.executable && !allowExecutable: node.meta='Program' with metaTooltip; switch off | CF-3151 |
| R-c3-078 | Skill form · name errors | config_skills_3 | pane | SkillPaneEditor > SkillHero | nameProblem='format' + suggestion link 'Use {slug}'; also missing \| tooLong \| spaces; autoFocus on a new skill | CF-3116 CF-3118 CF-3119 CF-3120 CF-3121 CF-3122 CF-3123 |
| R-c3-079 | Skill form · description and body errors | config_skills_4 | pane | SkillPaneEditor > SkillFields | description > 1024, body > 50000: Field.counter + error line; valid=false | CF-3125 CF-3131 |
| R-c3-081 | Skill form · new skill, empty body | config_skills_4 | pane | AgentSkillCreateBody > SkillPaneEditor | step='write', draft=EMPTY_SKILL_DRAFT, Playground host | CF-3130 CF-3138 |
| R-c3-084 | Files · remove file | config_skills_4 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | onRemove(path) -> file leaves, openPath='SKILL.md' or next; tooltip 'Remove {name}' | CF-3111 CF-3112 CF-3188 |
| R-c3-085 | Skill form · skipped files after upload | config_skills_4 | pane | SkillPaneEditor > SkippedFilesBanner | files=skipped [{path, reason}] after an upload; warning, top of the body | CF-3113 CF-3224 CF-3227 CF-3495 |
| R-c3-086 | Skill form · pasted SKILL.md | config_skills_4 | pane | AgentOnlySkillBody (useSkillPaste) > SkillPaneEditor; PaneToaster | paste with front matter outside a field -> mergePastedSkill; toast 'Filled from the pasted skill.'; the registry and new skill views do the same | CF-3154 CF-3155 |

### Skills · Skill view · upload into this skill

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-095 | Upload into skill · idle | config_skills_4 | pane | SkillUploadStep > DropZone + ChoiceSwitch | read={kind:'idle'}, mode='add'; ViewForm saveLabel='Upload', valid=false, cancel closes the step | CF-3114 CF-3210 CF-3215 CF-3216 CF-3217 CF-3218 CF-3219 CF-3220 CF-3228 |
| R-c3-096 | Upload into skill · dragging over | config_skills_4 | pane | SkillUploadStep > DropZone + ChoiceSwitch | DropZone over=true: muted fill, dashed border, 'Drop to upload' | CF-3211 |
| R-c3-097 | Upload into skill · reading | config_skills_5 | pane | SkillUploadStep > DropZone + ChoiceSwitch | read={kind:'reading', name}; Browse files disabled | CF-3212 |
| R-c3-098 | Upload into skill · read, replace picked | config_skills_5 | pane | SkillUploadStep > DropZone + ChoiceSwitch | read={kind:'ready', name, upload}, mode='replace'; valid=true | CF-3213 CF-3225 |
| R-c3-099 | Upload into skill · read failed or refused | config_skills_5 | pane | SkillUploadStep > DropZone + ChoiceSwitch | read={kind:'failed', reason}: unreadable \| noSkillMd \| manySkills \| duplicatePath; valid=false | CF-3214 CF-3221 CF-3222 CF-3223 |

### Skills · Add skills view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-001 | Add skills · loaded, row hover | config_skills_5 | pane | AddSkillsBody > SearchInput + ListGroup + ListRow | load ready; groups Added / All skills; row hover -> '+' 'Add {name}'; header action '+ New' | CF-3522 CF-3523 CF-3527 CF-3534 CF-3535 CF-3537 CF-3541 CF-3542 CF-3545 CF-3546 CF-3547 CF-3550 CF-3554 CF-3767 |
| R-c4-002 | Add skills · added row menu | config_skills_5 | pane | AddSkillsBody > SearchInput + ListGroup + ListRow | Added row hover: right={kind:'action', icon:Trash, label:'Remove {name}'} | CF-3538 CF-3539 |
| R-c4-003 | Add skills · after add or remove | config_skills_5 | pane | AddSkillsBody > SearchInput + ListGroup + ListRow | addedSlugs changed: row moves group (200ms height); new slug (not in known) ranks first | CF-3540 CF-3544 CF-3536 CF-3553 |
| R-c4-004 | Add skills · loading | config_skills_5 | pane | AddSkillsSkeleton (lazyView fallback and query.isPending) | search bar + groups [1,3] of ListRow skeletons | CF-3520 CF-3524 |
| R-c4-005 | Add skills · load failed | config_skills_6 | pane | AddSkillsBody > Banner | load={kind:'error'}; tone='destructive', action Retry | CF-3525 |
| R-c4-006 | Add skills · retry running | config_skills_6 | pane | AddSkillsBody > Banner | query.isError && query.isFetching: Retry is a busy LoadingButton of the same width | CF-3526 CF-3768 |
| R-c4-007 | Add skills · empty registry | config_skills_6 | pane | AddSkillsBody > EmptyBlock | options=[]; icon=Compass; search hidden; header '+ New' stays | CF-3528 CF-3529 CF-3532 |
| R-c4-008 | Add skills · search with matches | config_skills_6 | pane | AddSkillsBody > SearchInput + ListGroup + ListRow | search='tri'; clear button; filterSkillOptions | CF-3530 |
| R-c4-009 | Add skills · no match | config_skills_6 | pane | AddSkillsBody > SearchInput + EmptyBlock | visible=[] && search; action 'Clear search' | CF-3531 CF-3533 |
| R-c4-010 | Add skills · keyboard focus | config_skills_6 | pane | AddSkillsBody > SearchInput + ListGroup + ListRow | row focus-visible: inset ring, '+' shown | CF-3552 |

### Skills · New skill view · choose step

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-014 | New skill · choose how to start | config_skills_6 | pane | AgentSkillCreateBody > SkillCreateWays > ListGroup | step='choose'; ways=[ai, write, upload, import]; ViewForm.actionRow=false | CF-3562 CF-3563 CF-3564 CF-3565 CF-3566 CF-3567 CF-3579 CF-3581 CF-3593 |
| R-c4-015 | New skill · lazy loading | config_skills_7 | pane | NewSkillSkeleton (lazyView fallback) | 4 two-line ListRow skeletons | CF-3560 |
| R-c4-016 | New skill · way hover and focus | config_skills_7 | pane | AgentSkillCreateBody > SkillCreateWays > ListGroup | row hover / focus-visible | CF-3568 |
| R-c4-017 | New skill · folder dragged over Upload | config_skills_7 | pane | AgentSkillCreateBody > SkillCreateWays > ListGroup | dragging files over the Upload row: drop state, hint 'Drop to upload the skill' | CF-3569 CF-3570 |
| R-c4-018 | New skill · reading an upload | config_skills_7 | pane | AgentSkillCreateBody > SkillCreateWays > ListGroup | upload={kind:'reading', name}: spinner in the Upload row, hint 'Reading {name}'; other ways enabled | CF-3571 CF-3572 |
| R-c4-019 | New skill · upload has no SKILL.md | config_skills_7 | pane | AgentSkillCreateBody > SkillCreateWays > ListGroup | upload={kind:'failed', reason}: Upload row hint in destructive tone | CF-3573 CF-3574 CF-3580 |

### Skills · New skill view · write step

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-028 | Write step · filled | config_skills_7 | pane | AgentSkillCreateBody > SkillPaneEditor | draft filled (typed, or one-candidate upload); Builder host | CF-3620 CF-3623 CF-3624 CF-3628 CF-3575 CF-3577 CF-3700 CF-3705 CF-3710 CF-3714 CF-3722 |
| R-c4-029 | Write step · Playground host | config_skills_7 | pane | AgentSkillCreateBody > SkillPaneEditor | same as R-c4-028, Playground host | CF-3620 |
| R-c4-030 | Write step · name not valid | config_skills_8 | pane | SkillPaneEditor > SkillHero | draft.name='!!!'; nameProblem='format', no suggestion; valid=false | CF-3621 |
| R-c4-031 | Write step · duplicate name | config_skills_8 | pane | SkillPaneEditor > Banner | flow.duplicate set: tone='warning' notice under the hero; valid stays true | CF-3625 |
| R-c4-032 | Write step · description too long | config_skills_8 | pane | SkillPaneEditor > SkillFields | description over the limit in the create step; Field.counter | CF-3706 CF-3708 |
| R-c4-033 | Write step · editor loading | config_skills_8 | pane | SkillPaneEditor > SkillFields > SkillMarkdownFrame | editor loading: MarkdownToolbarSkeleton and MarkdownBodySkeleton in the same box | CF-3711 CF-3723 |
| R-c4-021 | Write step · Save off until named | config_skills_8 | pane | AgentSkillCreateBody > SkillPaneEditor | step='write', draft empty; valid=false, invalidReason='Give the skill a name.' | CF-3590 CF-3591 CF-3594 CF-3596 CF-3622 |
| R-c4-022 | Write step · creating | config_skills_8 | pane | AgentSkillCreateBody > SkillPaneEditor | flow.busy: readOnly fields, LoadingButton busy, savingLabel='Creating' (aria) | CF-3595 CF-3629 |
| R-c4-023 | Write step · missing fields after a save try | config_skills_8 | pane | AgentSkillCreateBody > SkillPaneEditor | attempted=true, description='' and body='': showMissing | CF-3597 CF-3707 CF-3713 CF-3724 |
| R-c4-024 | Write step · create failed | config_skills_9 | pane | AgentSkillCreateBody + PaneToaster | create rejected: toast 'Could not create the skill.' with Retry; schema errors go to the field | CF-3598 CF-3599 CF-3627 |
| R-c4-025 | Write step · created, back on Add skills | config_skills_9 | pane | AddSkillsBody + PaneToaster | onCreated([entry]) then nav.cancel(); toast 'Skill created.' | CF-3600 CF-3601 CF-3626 |
| R-c4-026 | Leave guard · unsaved skill | config_skills_9 | pane | UnsavedChangesDialog | step='write', dirty; leaveDescription; see the plan: Spec is discard-only, the board has 'Create and add' | CF-3604 CF-3605 CF-3606 CF-3607 CF-3608 CF-3609 CF-3769 |

### Skills · New skill view · upload step

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-035 | Upload step · none picked | config_skills_9 | pane | AgentSkillCreateBody > SkillCandidateList | step='upload', picked=empty; valid=false, saveLabel='Add skills' | CF-3576 CF-3640 CF-3641 CF-3644 CF-3649 CF-3650 CF-3651 CF-3592 |
| R-c4-036 | Upload step · picking, hover and focus | config_skills_9 | pane | AgentSkillCreateBody > SkillCandidateList | picked=1; hover and focus-visible row; saveLabel='Add 1 skill' | CF-3645 CF-3646 CF-3647 CF-3652 |
| R-c4-037 | Upload step · all picked | config_skills_9 | pane | AgentSkillCreateBody > SkillCandidateList | picked=all; label action 'Clear all'; saveLabel='Add 3 skills' | CF-3642 |
| R-c4-038 | Upload step · adding | config_skills_9 | pane | AgentSkillCreateBody > SkillCandidateList | disabled=flow.busy; LoadingButton busy | CF-3643 CF-3648 |
| R-c4-039 | Upload step · partial failure | config_skills_9 | pane | AgentSkillCreateBody > SkillCandidateList + Banner | flow.error after a partial import; candidates=the failed ones, still picked; no Select all for 1 row | CF-3602 CF-3653 CF-3654 |
| R-c4-040 | Upload step · imported | config_skills_10 | pane | AddSkillsBody + PaneToaster | onCreated(3 entries) then nav.cancel(); toast 'Added 3 skills.' | CF-3603 |

### Skills · New skill view · GitHub import step

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-041 | Import · empty link | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport | scan={kind:'idle'}, url=''; Find skills off; ViewForm.actionRow=false | CF-3660 CF-3661 CF-3662 |
| R-c4-043 | Import · link not valid | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport | scan={kind:'invalid'}: Field error | CF-3663 CF-3664 CF-3665 CF-3668 |
| R-c4-044 | Import · scanning | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport | scan={kind:'scanning'}: LoadingButton + 4 row skeletons | CF-3666 CF-3687 |
| R-c4-045 | Import · repository not found | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport > Banner | scan={kind:'failed', reason}; Find skills secondary | CF-3667 CF-3669 CF-3670 |
| R-c4-046 | Import · found, none picked | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport > SkillCandidateList | scan={kind:'found', candidates, unavailable}, picked=empty; trust Banner tone='muted'; footer 'Import skills' off | CF-3671 CF-3673 CF-3674 CF-3675 CF-3676 CF-3677 CF-3679 CF-3680 CF-3689 CF-3688 |
| R-c4-047 | Import · picked, with skipped files | config_skills_10 | pane | AgentSkillCreateBody > SkillGithubImport > SkillCandidateList | found.leftOut not empty: warning Banner; picked=2; saveLabel='Import 2 skills' | CF-3678 CF-3681 |
| R-c4-048 | Import · importing | config_skills_11 | pane | AgentSkillCreateBody > SkillGithubImport > SkillCandidateList | importing: list, link and Find skills disabled; LoadingButton busy | CF-3682 |
| R-c4-049 | Import · import failed | config_skills_11 | pane | AgentSkillCreateBody > SkillGithubImport > Banner | import failed or none imported; list and picks kept | CF-3683 CF-3684 |
| R-c4-050 | Import · nothing new | config_skills_11 | pane | AgentSkillCreateBody > SkillGithubImport > EmptyBlock | found.candidates=[]; no footer | CF-3672 |
| R-c4-051 | Import · imported | config_skills_11 | pane | AddSkillsBody + PaneToaster | onCreated(entries) then nav.cancel(); toast 'Imported 2 skills. 1 was skipped.' | CF-3685 CF-3686 |

### Skills · Skill editor

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-052 | Skill editor · Files open, wide pane | config_skills_11 | pane | SkillPaneEditor > SkillFilesPanel + SkillFields | filesOpen, container >= 672px and features.wideLayout: 256px column on the left | CF-3701 |
| R-c4-053 | Skill editor · Files open, narrow pane | config_skills_11 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | filesOpen, container < 672px: the panel takes the place of the fields; switch box at the end | CF-3702 CF-3704 CF-3741 CF-3732 CF-3733 CF-3758 |
| R-c4-055 | File view · markdown file | config_skills_11 | pane | SkillPaneEditor > SkillFileView | openPath='references/tone.md': SkillMarkdownFrame; the view follows a moved file, a removed one falls back to SKILL.md | CF-3716 CF-3717 CF-3719 CF-3721 |
| R-c4-056 | File view · program file, programs off | config_skills_12 | pane | SkillPaneEditor > SkillFileView | file.executable && !allowExecutable: warning Banner over the code editor | CF-3718 CF-3720 |

### Skills · Files panel

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-058 | Files · Add menu | config_skills_12 | pane | SkillFilesPanel > GroupLabel menu | menu open: New file, Upload files | CF-3730 |
| R-c4-059 | Files · row hover, actions and program marks | config_skills_12 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | row hover actions [rename, remove]; folder focus action 'New file in {dir}'; node.meta='Program' | CF-3734 CF-3736 CF-3738 CF-3739 CF-3740 R-c3-088 CF-3107 CF-3170 CF-3172 CF-3174 CF-3175 CF-3177 CF-3178 CF-3180 CF-3182 CF-3183 CF-3184 CF-3185 CF-3195 CF-3196 CF-3197 CF-3199 R-c3-092 CF-3186 CF-3198 |
| R-c4-060 | Files · open file and keyboard focus | config_skills_12 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | selected=openPath; hover SKILL.md; focus-visible row | CF-3735 |
| R-c4-061 | Files · empty | config_skills_12 | pane | SkillPaneEditor > SkillFilesPanel > FileTree + EmptyRow | files=[]; text without 'or drop them here' on (hover: none) or phone | CF-3742 CF-3743 R-c3-089 CF-3176 CF-3179 CF-3181 |
| R-c4-063 | Files · files dragged over | config_skills_12 | pane | SkillFilesPanel > DropZone | OS files over the panel: overlay 'Drop files to add' | CF-3745 CF-3746 |
| R-c4-064 | Files · some files skipped | config_skills_12 | pane | SkillFilesPanel > Banner | skipped=[{path, reason}] after Upload files; tone='warning' | CF-3747 |
| R-c4-065 | Files · removed, with Undo | config_skills_12 | pane | SkillFilesPanel + PaneToaster | onRemove(path): toast 'Removed {name}.' with Undo, 5s; restore at the old index | CF-3748 CF-3749 CF-9611 |
| R-c4-066 | Files · drag a file into a folder | config_skills_13 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | drag={path, overFolder}; onMove(path, folder) | CF-3750 |
| R-c4-067 | Files · name taken in the target | config_skills_13 | pane | SkillFilesPanel > Banner | moveClash={dir, name}; tone='warning' | CF-3751 |
| R-c4-068 | Files · new file name | config_skills_13 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | edit={kind:'new', folder:'references'} | CF-3752 CF-3754 CF-3757 |
| R-c4-069 | Files · rename with an error | config_skills_13 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | editing.edit={kind:'rename', path}; editing.check gives the error line of the field | CF-3753 CF-3755 CF-3756 |
| R-c4-070 | Files · many files | config_skills_13 | pane | SkillPaneEditor > SkillFilesPanel > FileTree | 9+ files; no inner scroll | CF-3760 R-c3-090 CF-3189 CF-3190 CF-3191 CF-3194 R-c3-091 CF-3192 CF-3193 |

### Skills · Registry skill view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-071 | Registry skill · loaded | config_skills_13 | pane | RegistrySkillViewBody > SkillPaneEditor | load ready, clean; SkillHero meta=UsedBy(2); footer Save off | CF-3770 CF-3775 CF-3785 CF-3789 CF-3774 |
| R-c4-072 | Registry skill · loading | config_skills_13 | pane | SkillViewSkeleton | meta=true; crumb=slug until the title loads | CF-3771 CF-3772 |
| R-c4-073 | Registry skill · usage and revisions loading | config_skills_14 | pane | RegistrySkillViewBody > SkillHero + SkillViewSkeleton body | item loaded, revisions pending, usage loading: meta skeleton | CF-3779 CF-3787 |
| R-c4-074 | Registry skill · could not load | config_skills_14 | pane | RegistrySkillViewBody > Banner | load={kind:'error'} for item missing, registry or revisions; Retry | CF-3773 CF-3788 |
| R-c4-075 | Registry skill · name errors | config_skills_14 | pane | RegistrySkillViewBody > SkillHero | nameProblem='format' \| 'missing' | CF-3776 CF-3777 |
| R-c4-076 | Registry skill · used-by popover | config_skills_14 | pane | RegistrySkillViewBody > SkillUsedBy | popover open; plain rows; max height 320px | CF-3780 CF-3781 CF-3782 CF-3514 |
| R-c4-077 | Registry skill · meta variants | config_skills_14 | pane | RegistrySkillViewBody > SkillHero | usage=0, usage failed, or built-in: meta=null | CF-3783 CF-3784 CF-3786 |
| R-c4-078 | Registry skill · edited | config_skills_14 | pane | RegistrySkillViewBody > SkillPaneEditor | dirty; valid -> Save on; tab status='dirty'; editBaseId kept | CF-3790 CF-3795 |
| R-c4-079 | Registry skill · saving | config_skills_14 | pane | RegistrySkillViewBody > SkillPaneEditor | form.saving: body inert, LoadingButton busy | CF-3791 CF-3793 |
| R-c4-080 | Registry skill · save failed | config_skills_15 | pane | RegistrySkillViewBody + PaneToaster | commitSkillRevision rejected: toast 'Could not save your changes.' with Retry | CF-3792 |
| R-c4-081 | Registry skill · leave with edits | config_skills_15 | pane | UnsavedChangesDialog | ViewForm.leaveDescription=registryLeaveDescription | CF-3794 |
| R-c4-082 | Registry skill · actions menu | config_skills_15 | pane | RegistrySkillViewBody > SkillActionsMenu | actions=[download, archive(danger)]; disabled while archiving | CF-3796 |
| R-c4-083 | Archive dialog | config_skills_15 | pane | ArchiveSkillDialog | phase='idle', usedByCount=2: warning Banner | CF-3797 |
| R-c4-084 | Archive dialog · archiving | config_skills_15 | pane | ArchiveSkillDialog | phase='archiving': buttons disabled, Esc and outside click ignored | CF-3798 |
| R-c4-085 | Archive dialog · failed | config_skills_15 | pane | ArchiveSkillDialog | phase='failed': destructive Banner first; dialog stays open | CF-3799 |
| R-c4-087 | Registry skill · Playground host | config_skills_15 | pane | RegistrySkillViewBody > SkillPaneEditor | same as R-c4-071, Playground host | CF-3770 |

### Skills · Registry skill view · archived and built-in

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-088 | Archived skill | config_skills_15 | pane | RegistrySkillViewBody > SkillPaneEditor | skill.archived: readOnly, hero badge 'Archived', header Restore (ghost), actions=[download], no footer | CF-3690 CF-3691 CF-3697 CF-3699 |
| R-c4-089 | Archived skill · restoring | config_skills_15 | pane | RegistrySkillViewBody > PaneViewHeader | restoring: Restore busy at the same width | CF-3692 |
| R-c4-090 | Archived skill · restored | config_skills_16 | pane | AgentTemplateControl root + PaneToaster | restore done: nav.cancel(); toast 'Skill restored.' | CF-3693 |
| R-c4-091 | Archived skill · restore failed | config_skills_16 | pane | RegistrySkillViewBody + PaneToaster | restore failed: toast 'Could not restore the skill.' with Retry | CF-3694 |
| R-c4-092 | Built-in skill | config_skills_16 | pane | RegistrySkillViewBody > SkillPaneEditor | origin='builtin': readOnly, muted lock Banner, no actions, no Files, no meta, no footer | CF-3695 |

### Skills · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-056 | Phone · Skills screen | config_sm_4 | compact window | SkillsSection (phone screen) + PanePinnedAction | layout.kind='phone'; no trash; built-in row badge 'Built-in'; pinned 'Add skill' | CF-3014 CF-3031 |
| R-c3-057 | Phone · Skills screen, empty | config_sm_4 | compact window | SkillsSection (phone screen) > EmptyRow + PanePinnedAction | layout.kind='phone'; skills=[] | CF-3013 |
| R-c3-070 | Phone · skill view, read-only | config_sm_5 | compact window | SkillViewBody > AgentOnlySkillBody > SkillPaneEditor | layout.kind='phone', readOnly; no hero, no footer; bar actions Files + Download | CF-3062 CF-3089 CF-3134 CF-3141 CF-3153 CF-3157 CF-3070 |
| R-c3-071 | Phone · Download skill | config_sm_5 | compact window | PaneViewHeader (phone) > SkillActionsMenu | layout.kind='phone', actions=[download] -> one direct icon button 'Download skill' | CF-3076 |
| R-c4-012 | Add skills · phone | config_sm_5 | compact window | AddSkillsBody > SearchInput + ListGroup + ListRow | layout.kind='phone'; 'New skill' button under the search; row actions always shown (hover: none) | CF-3543 |
| R-c4-054 | Skill editor · phone, content height | config_sm_5 | compact window | AgentSkillCreateBody > SkillPaneEditor | layout.kind='phone': content height, the view scrolls as one page, stacked full-width footer | CF-3703 |
| R-c4-057 | File view · read only, empty | config_sm_5 | compact window | SkillViewBody > AgentOnlySkillBody > SkillPaneEditor | layout.kind='phone', readOnly, body='' or file content='': muted empty line in the disabled editor | CF-3709 CF-3712 CF-3725 CF-3726 |
| R-c4-062 | Files · read only | config_sm_5 | compact window | SkillPaneEditor > SkillFilesPanel > FileTree + EmptyRow | layout.kind='phone', readOnly, files=[]; switch disabled | CF-3731 CF-3737 CF-3744 CF-3759 R-c3-093 CF-3108 CF-3171 CF-3173 |
| R-c4-093 | Registry skill · phone, read only | config_sm_5 | compact window | RegistrySkillViewBody > SkillPaneEditor | layout.kind='phone', readOnly: no hero, bar actions Files + Download | CF-3696 CF-3766 CF-3778 |

### Skills · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-011 | Add skills · narrow pane, long names, scroll | config_sm_5 | narrow pane | AddSkillsBody > SearchInput + ListGroup + ListRow | layout.size='narrow'; truncated names; scroll fade on the list | CF-3548 CF-3551 |
| R-c4-042 | Import · narrow pane | config_sm_6 | narrow pane | AgentSkillCreateBody > SkillGithubImport | layout.size='narrow', scan idle, url set; see the plan for the footer conflict with R-c4-041 | CF-3661 |

## Secrets, Volumes and Subagents


### Secrets · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-001 | Secrets · rows and row hover | config_secrets_1 | pane | SecretsSection | bindings: 3, canChange; ListRow right={action: remove, tooltip 'Remove {VAR}'}; per-person binding right={ScopeChip me, read-only} | CF-2447 CF-2449 CF-2456 CF-2457 CF-2458 |
| R-c3-002 | Secrets · empty | config_secrets_1 | pane | SecretsSection > EmptyRow | bindings: [], canChange; icon vault, docsHref; add in GroupLabel | CF-2455 |
| R-c3-003 | Secrets · loading | config_secrets_1 | pane | SecretsSection > row skeleton | vault loading; 2 rows (1 per binding, min 2); role=status 'Loading secrets' | CF-2454 CF-2529 |
| R-c3-004 | Secrets · no permission to edit secrets | config_secrets_1 | pane | SecretsSection > Banner | canEditSecrets=false; Banner tone=muted icon=lock; rows right=none, no onOpen, no add | CF-2451 CF-2460 |
| R-c3-005 | Secrets · new agent not saved yet | config_secrets_1 | pane | SecretsSection > EmptyRow | revisionId 'local-*'; text 'Save this agent to attach secrets.'; add disabled with the same text as tooltip | CF-2452 |
| R-c3-006 | Secrets · agent has unsaved changes | config_secrets_1 | pane | SecretsSection | agent draft dirty (held 1.5s); rows disabled; add disabled, tooltip 'Save or discard the agent changes first'; PaneTab.status='dirty' | CF-2453 |
| R-c3-007 | Secrets · read-only agent | config_secrets_1 | pane | SecretsSection | disabled (read-only agent); rows as values; no add | CF-2450 |
| R-c3-008 | Secrets · row needs setup | config_secrets_1 | pane | SecretsSection | requirementForItem(secret) set; ListRow right={badge warning 'Needs setup', tooltip reason} | CF-2459 |
| R-c3-009 | Remove secret · confirm | config_secrets_1 | pane | RemoveSecretDialog > PaneConfirmDialog | open; envVar in mono in the title | CF-2461 CF-2464 |
| R-c3-010 | Remove secret · saving | config_secrets_1 | pane | RemoveSecretDialog > PaneConfirmDialog | onConfirm pending: LoadingButton; close blocked | CF-2462 CF-2465 |
| R-c3-011 | Remove secret · failed | config_secrets_2 | pane | RemoveSecretDialog > PaneConfirmDialog | onConfirm gives false; errorText=reason (Banner destructive); dialog stays | CF-2463 |

### Secrets · Secret attach view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-013 | Attach a secret · loading | config_secrets_2 | pane | SecretAttachSkeleton | form.opening, or the lazyView fallback; two fields: Secret and Environment variable; footer drawn, primary off | CF-2466 CF-2470 CF-9514 |
| R-c3-014 | Attach a secret · pick a secret | config_secrets_2 | pane | SecretAttachViewBody | params={}; choice={kind:'shared'}; canSubmit; saveLabel 'Attach' | CF-2467 CF-2478 CF-9513 CF-9515 |
| R-c3-015 | Attach a secret · secret menu open | config_secrets_2 | pane | SecretAttachFields | Select open; entries with ScopeChip after the name; last row 'Create new secret'; form.loading gives 'Loading secrets...' + spinner in the trigger | CF-2472 |
| R-c3-016 | Attach a secret · personal secret picked | config_secrets_2 | pane | SecretAttachFields | choice={kind:'user'}; ScopeChip me in the trigger, tooltip 'Only you can use this secret.' | CF-2473 |
| R-c3-017 | Attach a secret · create from the agent's request | config_secrets_2 | pane | SecretAttachFields > SecretCreateFields + ScopeSwitch | params.request set, choice={kind:'new'}; owners=[user, project] -> levels [me, project]; Banner tone=info; focus on Value | CF-2471 CF-2474 CF-9047 CF-9048 |
| R-c3-018 | Attach a secret · empty vault opens in create mode | config_secrets_2 | pane | SecretAttachFields > SecretCreateFields | empty vault -> choice={kind:'new'}; owners undefined; focus on Name | CF-9046 CF-9049 CF-9513 CF-2540 |
| R-c3-019 | Attach a secret · variable name errors | config_secrets_2 | pane | SecretAttachFields | envError='invalid' \| 'duplicate'; Field error; Attach off | CF-2475 |
| R-c3-020 | Attach a secret · agent has unsaved changes | config_secrets_2 | pane | SecretAttachViewBody > PaneFooter status | agentDirty held 1.5s; footer status 'Save or discard the agent changes first'; valid=false | CF-2476 |
| R-c3-021 | Attach a secret · attach failed | config_secrets_2 | pane | SecretAttachViewBody + PaneToaster | form.submit false after the vault save; toast error + Retry=form.submit; the saved secret stays picked | CF-2477 |
| R-c3-022 | Attach a secret · name already used by another secret | config_secrets_3 | pane | SecretCreateFields | createController.slugError set; Field error under Name; line reserved | CF-9511 |
| R-c3-023 | Attach a secret · create failed | config_secrets_3 | pane | SecretAttachViewBody + PaneToaster | createController.submit fails (not 409); toast error + Retry; values kept | CF-9512 |
| R-c3-024 | Attach a secret · leave with changes | config_secrets_3 | pane | UnsavedChangesDialog | form.dirty and back; leaveDescription, saveLabel of the view | CF-2479 |
| R-c3-025 | Edit secret attachment | config_secrets_3 | pane | SecretAttachViewBody | params.envVar; title=envVar; header menu 'Remove from agent'; Save off while clean | CF-2480 CF-2478 |
| R-c3-026 | Edit secret attachment · removed elsewhere | config_secrets_3 | pane | RemovedItemState | params.envVar with no binding; icon vault | CF-2468 |
| R-c3-027 | Attach a secret · opened by a link, no permission | config_secrets_3 | pane | SecretAttachViewBody | canEditSecrets=false; Banner lock; footer {kind:'back'}; no form | CF-2469 |

### Subagents · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-105 | Phone · Subagents screen | config_sm_4 | compact window | SubagentsSection | PaneLayout phone; rows right=none; phoneAction 'Add subagent' | CF-3267 |
| R-c3-164 | Phone · Subagents screen, empty | config_sm_4 | compact window | SubagentsSection > EmptyRow | phone, entries: []; phoneAction on | CF-3269 |
| R-c3-115 | Phone · Add subagents | config_sm_4 | compact window | AddSubagentList | PaneLayout phone; two-line rows with description; '+' always shown; added rows right=... menu with Remove from agent | CF-3329 |
| R-c3-125 | Phone · Subagent view | config_sm_4 | compact window | SubagentViewBody | PaneLayout phone; no hero (the bar holds the name); header Open agent + ... menu | CF-3366 |

### Secrets · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-160 | Phone · Secrets screen | config_sm_6 | compact window | SecretsSection | PaneLayout phone; rows right=none, open the attach view; phoneAction 'Attach a secret' | CF-2447 CF-2450 |
| R-c3-161 | Phone · Secrets screen, agent has unsaved changes | config_sm_6 | compact window | SecretsSection > Banner | phone + agent draft dirty; rows and phoneAction disabled; Banner warning above the action with Discard and Save | CF-2453 CF-2460 |
| R-c3-162 | Phone · Secrets screen, empty | config_sm_6 | compact window | SecretsSection > EmptyRow | phone, bindings: []; phoneAction on | CF-2455 |

### Secrets · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-029 | Attach a secret · narrow pane | config_sm_6 | narrow pane | SecretAttachViewBody | PaneLayout docked/narrow; same body as R-c3-014 | - |

### Volumes · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-133 | Phone · Volumes screen | config_sm_6 | compact window | DrivesSection | PaneLayout phone; two-line rows: name + mono path, value=access, badge 'Home'; phoneAction unless full | CF-3386 |
| R-c3-163 | Phone · Volumes screen, empty | config_sm_6 | compact window | DrivesSection > EmptyRow | phone, rows: []; phoneAction on | CF-3391 |
| R-c3-149 | Phone · Create volume sheet | config_sm_7 | compact window | DriveFormDialog > FormDialog | phone window: PaneDialogFrame as a bottom sheet; Create on top, Cancel under it | CF-3458 |

### Subagents · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-101 | Subagents · empty | config_subagents_1 | pane | SubagentsSection > EmptyRow | entries: []; icon robot, docsHref; add in GroupLabel | CF-3269 CF-3264 |
| R-c3-102 | Subagents · row states | config_subagents_1 | pane | SubagentsSection > ListRow | SubagentFacts of ResolvedSubagents; badge 'Not an agent' (notAnAgent) or toolStatusFor (New, Edited, Incomplete) + remove action; nameLoading: the saved name, or a bar | CF-3274 CF-3275 CF-3276 CF-3277 CF-3278 CF-3279 CF-3280 CF-3281 CF-3282 CF-3289 CF-3290 CF-3491 CF-3284 |
| R-c3-103 | Subagents · read-only | config_subagents_1 | pane | SubagentsSection | disabled; rows as values; entries [] draws the label only | CF-3265 CF-3270 CF-3283 |
| R-c3-104 | Remove subagent · Undo toast | config_subagents_1 | pane | useSubagentRemoval + PaneToaster | remove() -> toast 'Removed {name}.' action=Undo, 5s; features.undoRemove | CF-3286 CF-3287 CF-3288 CF-3364 |

### Subagents · Add subagents view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-106 | Add subagents · loading | config_subagents_1 | pane | AddSubagentList | load={kind:'loading'}; search mounted; 2 groups x 3 skeleton rows; also the lazyView fallback | CF-3300 CF-3306 |
| R-c3-107 | Add subagents · list | config_subagents_1 | pane | AddSubagentList | load ready; options split by added; row press = add; ListRow right=action 'Add' | CF-3301 CF-3302 CF-3304 CF-3305 CF-3309 CF-3310 CF-3312 CF-3313 CF-3316 CF-3317 CF-3318 CF-3319 CF-3320 CF-3324 CF-3327 CF-3328 |
| R-c3-108 | Add subagents · remove an added row | config_subagents_1 | pane | AddSubagentList | added option; ListRow right={action: remove, tooltip 'Remove {name}'}; write by useSubagentRemoval | CF-3325 CF-3326 |
| R-c3-109 | Add subagents · adding | config_subagents_1 | pane | AddSubagentList | busyId=option.id; that row right=busy; the others disabled | CF-3321 CF-3322 CF-3323 CF-3492 |
| R-c3-110 | Add subagents · no agents yet | config_subagents_1 | pane | AddSubagentList > EmptyBlock | options: [], failedCount 0, no search; icon robot; search hidden | CF-3307 |
| R-c3-111 | Add subagents · no match | config_subagents_1 | pane | AddSubagentList > EmptyBlock | search with no match; icon magnifier; action 'Clear search' | CF-3308 |
| R-c3-112 | Add subagents · some agents failed to load | config_subagents_2 | pane | AddSubagentList > Banner | failedCount=2, options left; Banner warning + Retry under 'All agents' | CF-3314 |
| R-c3-113 | Add subagents · all failed | config_subagents_2 | pane | AddSubagentList > Banner | options: [], failedCount>0; text with no count + Retry | CF-3315 |
| R-c3-114 | Add subagents · all already added | config_subagents_2 | pane | AddSubagentList | every option added; 'All agents' group not drawn | CF-3311 |

### Subagents · Subagent view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-117 | Subagent view · loading | config_subagents_2 | pane | SubagentViewSkeleton, SubagentDetailSkeleton | lazyView fallback and detail loading; title '' -> skeleton crumb | CF-3340 CF-3349 CF-2507 |
| R-c3-118 | Subagent view | config_subagents_2 | pane | SubagentViewBody > SubagentDetailParts | detail ready; draft===original; header actions Open agent + ... menu; Save off | CF-3341 CF-3343 CF-3345 CF-3352 CF-3354 CF-3357 CF-3359 CF-3362 CF-3365 CF-2509 |
| R-c3-119 | Subagent view · edited | config_subagents_2 | pane | SubagentViewBody | draft!==original; dirty=true; Save on | CF-3347 CF-3355 |
| R-c3-120 | Subagent view · nothing configured | config_subagents_2 | pane | SubagentViewBody > SubagentDetailParts | detail with no model, instructions, integrations or skills -> EmptyRow each; href null hides Open agent | CF-3353 CF-3356 CF-3358 CF-3360 CF-3361 CF-2506 CF-3344 |
| R-c3-121 | Subagent view · detail failed | config_subagents_2 | pane | SubagentViewBody > Banner | detail load={kind:'error', onRetry?}; Banner warning under Description | CF-3350 CF-3351 CF-2508 |
| R-c3-122 | Subagent view · read-only | config_subagents_2 | pane | SubagentViewBody | writer.readOnly; Banner lock; textarea disabled; no footer, no ... menu | CF-3346 CF-3348 CF-3363 CF-2510 |
| R-c3-124 | Subagent view · removed elsewhere | config_subagents_2 | pane | RemovedItemState | findSubagentIndex(params.item) < 0; icon robot; title = key without '@slug:' | CF-3342 |

### Volumes · Section rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-127 | Volumes · rows, hover and not available | config_volumes_1 | pane | DrivesSection | rows with missing=true -> ListRow right={badge destructive 'Not available'} + remove; home row: no open, no remove | CF-3384 CF-3393 CF-3394 CF-3395 CF-3396 CF-3397 CF-3398 CF-3399 CF-3400 CF-3401 CF-3402 CF-3403 CF-3404 CF-3406 CF-3494 |
| R-c3-128 | Volumes · limit reached | config_volumes_1 | pane | DrivesSection | rows.length >= MAX_AGENT_DRIVES; add disabled, tooltip limitReached | CF-3385 CF-3408 |
| R-c3-129 | Volumes · loading | config_volumes_1 | pane | DrivesSection > row skeleton | drives.loading; count=max(rows, 1); role=status | CF-3390 CF-3388 |
| R-c3-130 | Volumes · empty | config_volumes_1 | pane | DrivesSection > EmptyRow | rows: [], loaded; icon hard-drive, docsHref | CF-3391 CF-3407 |
| R-c3-131 | Volumes · read-only | config_volumes_1 | pane | DrivesSection | disabled; rows as values; rows [] keeps EmptyRow | CF-3389 CF-3392 |
| R-c3-132 | Remove volume · confirm | config_volumes_1 | pane | RemoveFromAgentDialog | DrivesSection removing=slug; body removeBody | CF-3405 |

### Volumes · Attach a volume view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c3-135 | Attach a volume | config_volumes_1 | pane | DriveAttachViewBody | params={}; picked=''; access='read'; Attach off | CF-3420 CF-3421 CF-3425 CF-3436 CF-3438 |
| R-c3-136 | Attach a volume · select open | config_volumes_1 | pane | DriveAttachViewBody | Select open; optionGroups project + agent; canCreate -> last row 'Create new volume'; ScopeChip on a private volume | CF-3427 CF-3429 CF-3430 CF-3431 CF-3434 |
| R-c3-137 | Attach a volume · nothing to attach | config_volumes_1 | pane | DriveAttachViewBody > EmptyBlock | options: [], canCreate=false, or the mounts read failed; EmptyBlock in SelectContent | CF-3428 CF-3432 CF-3433 |
| R-c3-138 | Edit volume · loading | config_volumes_1 | pane | DriveAttachViewBody | params.slug, drives or names loading; title '' -> skeleton crumb; SkeletonBlock in place of the select | CF-3422 CF-3424 |
| R-c3-139 | Edit volume | config_volumes_1 | pane | DriveAttachViewBody | params.slug listed; select disabled; header menu 'Remove from agent'; saveLabel 'Save' | CF-3426 CF-3435 CF-3441 CF-3442 CF-3445 |
| R-c3-140 | Attach a volume · blocked | config_volumes_1 | pane | DriveAttachViewBody | full or legacyHomeSlug undefined; valid=false; invalidReason=tooltip | CF-3437 CF-3439 CF-3440 CF-3444 |
| R-c3-141 | Attach a volume · leave with changes | config_volumes_1 | pane | UnsavedChangesDialog | picked set and back; leaveDescription, saveLabel 'Attach' | CF-3443 |
| R-c3-142 | Edit volume · remove confirm | config_volumes_1 | pane | RemoveFromAgentDialog | DriveAttachViewBody confirming; confirm -> removeAgentDrive + nav.cancel() | CF-3446 |
| R-c3-143 | Edit volume · removed elsewhere | config_volumes_2 | pane | RemovedItemState | params.slug not listed, loaded; icon hard-drive | CF-3423 |
| R-c3-144 | Create volume dialog | config_volumes_2 | pane | DriveFormDialog | mount=undefined; slugShown=false -> 'Slug: {slug} · Edit' line; focus on Name | CF-3447 CF-3448 CF-3449 CF-3453 CF-3456 CF-3459 |
| R-c3-145 | Create volume · slug field and slug taken | config_volumes_2 | pane | DriveFormDialog | slugShown=true; slugError='Another volume uses this slug.'; 200ms height change | CF-3450 CF-3451 CF-3454 |
| R-c3-146 | Create volume · saving | config_volumes_2 | pane | DriveFormDialog | saving=true; LoadingButton; Cancel off; close blocked | CF-3455 |
| R-c3-147 | Create volume · save failed | config_volumes_2 | pane | DriveFormDialog > FormDialog > Banner | failure set (not 409); destructive Banner + Retry on top of the body; values and top edge stay | CF-3452 |
| R-c3-148 | Attach a volume · new volume picked | config_volumes_2 | pane | DriveAttachViewBody | picked={slug,name} from onSaved; name shown before projectMounts has it | CF-3457 CF-3493 |

## Automations


### Automations · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-044 | Phone · editor list | automations_sm_1 | compact window | AutomationsTab > AutomationList (automation-ui) | layout.kind "phone", canEdit true; AutomationRow right = switch; PanePinnedAction "Add automation" | CF-4009 CF-4137 CF-4138 CF-4139 CF-4140 CF-4144 CF-4145 CF-4146 CF-4147 CF-4149 CF-4151 CF-4152 CF-4154 |
| R-c5-045 | Phone · viewer | automations_sm_1 | compact window | AutomationsTab > AutomationList | layout.kind "phone", canEdit false; right = badge Paused or none; no PanePinnedAction | CF-4150 CF-4153 |
| R-c5-046 | Phone · empty | automations_sm_1 | compact window | AutomationsTab > AutomationList > EmptyBlock | layout.kind "phone", both loads ready, 0 rows; PanePinnedAction per Spec | CF-4141 CF-4519 |
| R-c5-047 | Phone · loading | automations_sm_1 | compact window | AutomationsTab > AutomationList > AutomationGroup | layout.kind "phone", both loads loading; PanePinnedAction stays for an editor | CF-4142 |
| R-c5-048 | Phone · load error | automations_sm_1 | compact window | AutomationsTab > AutomationList > ErrorBlock (row) | layout.kind "phone", schedules ready, subscriptions error | CF-4143 |
| R-c5-049 | Phone, switch toast | automations_sm_1 | compact window | AutomationsTab > PaneToaster | useAutomationToggle success toast; row switch already off | CF-4148 |
| R-c5-079 | Phone · Runs when sheet | automations_sm_1 | compact window | AutomationRunsWhenField > PickerOverlay (bottom sheet) | layout.kind "phone", kind schedule, open; footer Done and Cancel | CF-4231 CF-4242 CF-4243 |
| R-c5-107 | Phone · view footer | automations_sm_2 | compact window | AutomationViewBody > PaneFooter | layout.kind "phone", dirty; Cancel and Save equal width | CF-4347 |
| R-c5-118 | Phone · new automation | automations_sm_2 | compact window | AutomationNewViewBody > PickerOverlay (bottom sheet) | layout.kind "phone", onChangeKind set, short labels "Schedule" and "Event" | CF-4358 |
| R-c5-148 | Phone · run history and run | automations_sm_2 | compact window | AutomationRunViewBody | layout.kind "phone", run outcome ok, session present | CF-4421 CF-4456 CF-4462 |

### Automations · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-008 | Narrow pane · truncation | automations_sm_2 | narrow pane | AutomationsTab > AutomationList | layout.size "narrow", long names; label "Slack · <account>" | CF-4022 CF-4079 CF-4071 |
| R-c5-060 | Narrow pane · view | automations_sm_2 | narrow pane | AutomationViewBody | layout.size "narrow", long name and two run times | CF-4180 CF-4193 CF-4213 CF-4229 |
| R-c5-105 | Unsaved dialog · narrow pane | automations_sm_2 | narrow pane | UnsavedChangesDialog | layout.size "narrow", Builder automation tab dirty, closing | CF-4477 |

### Automations · Automations tab host

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-001 | Playground · Automations tab (editor) | config_automations_1 | pane | AutomationsTab > AutomationList | Playground host, canEdit true, both loads ready | CF-4001 CF-4006 CF-4008 CF-4010 CF-4005 CF-4016 CF-4017 CF-4035 CF-4038 CF-4040 CF-4042 CF-4049 CF-4050 CF-4051 CF-4053 CF-4055 CF-4061 CF-4064 CF-4074 CF-4080 |
| R-c5-002 | Builder · agent tab on Automations | config_automations_1 | pane | AutomationsTab > AutomationList | Builder host (AgentPane), canEdit true, both loads ready | CF-4002 |
| R-c5-003 | Builder · revision still loading | config_automations_1 | pane | AgentPane > AutomationsTab > AutomationGroup | Builder host, revisionId null, revision query pending | CF-4003 CF-4041 |
| R-c5-004 | Builder · revision failed to load | config_automations_1 | pane | AgentPane > PaneLoadFailed > ErrorBlock | "Could not load this agent", Retry busy while it reads | CF-4004 |
| R-c5-005 | Read-only · viewer | config_automations_1 | pane | AutomationsTab > AutomationList | canEdit false; rows have no onOpen; row menu = Run history only; no "+" | CF-4007 CF-4018 CF-4044 CF-4048 |

### Automations · Automations list, desktop

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-006 | Add tooltip and row hover | config_automations_1 | pane | AutomationsTab > AutomationList > GroupLabel, AutomationRow | GroupLabel action tooltip "Add automation"; first row hovered | CF-4019 CF-4020 CF-4021 CF-4015 CF-4013 CF-4043 CF-4045 CF-4159 CF-4160 |
| R-c5-007 | Row keyboard focus | config_automations_1 | pane | AutomationRow (ListRow) | keyboard focus on the whole row | CF-4046 CF-4047 |
| R-c5-009 | Loading | config_automations_1 | pane | AutomationsTab > AutomationList > AutomationGroup | schedules loading, subscriptions loading | CF-4023 CF-4024 CF-4025 |
| R-c5-010 | Partial load | config_automations_1 | pane | AutomationsTab > AutomationList | schedules ready, subscriptions loading (2 skeleton rows) | CF-4026 |
| R-c5-011 | Empty · editor | config_automations_1 | pane | AutomationsTab > AutomationList > EmptyBlock | both ready, 0 rows, canEdit true; GroupLabel "Automations" with "+" | CF-4027 CF-4029 CF-4030 |
| R-c5-012 | Empty · viewer | config_automations_1 | pane | AutomationsTab > AutomationList > EmptyBlock | both ready, 0 rows, canEdit false; no "+" | CF-4028 |
| R-c5-013 | Load failed, nothing loaded | config_automations_1 | pane | AutomationsTab > AutomationList > ErrorBlock (row) | both loads error; GroupLabel "Automations" with "+" | CF-4031 CF-4033 |
| R-c5-014 | Half loaded, one list failed | config_automations_2 | pane | AutomationsTab > AutomationList > ErrorBlock (row) | schedules ready, subscriptions error; Retry refetches subscriptions only | CF-4032 CF-4034 |
| R-c5-015 | One automation | config_automations_2 | pane | AutomationsTab > AutomationList | 1 schedule, 0 subscriptions: one group | CF-4036 |
| R-c5-016 | Many automations, scrolled | config_automations_2 | pane | AutomationsTab > AutomationList in PaneBody | many rows; body scrolls, bottom fade | CF-4037 CF-4039 |

### Automations · Automation rows

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-017 | Schedule row variants | config_automations_2 | pane | AutomationRow | kind schedule: cadence + countdown, unnamed, no cron, paused | CF-4052 CF-4054 CF-4056 CF-4057 CF-4058 CF-4059 CF-4060 |
| R-c5-018 | App trigger row variants | config_automations_2 | pane | AutomationRow | kind event: named, unnamed, no event, no logo (Lightning), nothing known | CF-4062 CF-4063 CF-4065 CF-4066 CF-4067 CF-4068 CF-4072 |
| R-c5-019 | Same app on two accounts | config_automations_2 | pane | AutomationList (automationGroups) | an app has 2 accounts: one group per app and account | CF-4069 CF-4070 CF-4073 |
| R-c5-020 | Status badges | config_automations_2 | pane | AutomationRow | right = badge Paused when !isActive, none when active | CF-4075 CF-4076 CF-4077 CF-4078 |

### Automations · Row menus and row actions

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-021 | Schedule menu · editor | config_automations_2 | pane | AutomationRow > ListRow | menu from useAutomationMenu, open; kind schedule, isActive, canEdit | CF-4081 CF-4084 CF-4085 CF-4086 CF-4087 CF-4088 CF-4089 CF-4108 CF-4109 CF-4014 |
| R-c5-022 | Schedule menu · paused, ··· tooltip | config_automations_2 | pane | AutomationRow > ListRow | menu from useAutomationMenu, open; kind schedule, isActive=false ("Switch on"); ··· tooltip "More actions" | CF-4090 CF-4082 CF-4083 |
| R-c5-023 | App trigger menu · editor | config_automations_2 | pane | AutomationRow > ListRow | menu from useAutomationMenu, open; kind event, isActive, canEdit; Run now has a caret with runNow.kind="playground"; Refresh, Revoke | CF-4094 |
| R-c5-024 | Run now disabled | config_automations_2 | pane | AutomationRow > ListRow | kind event, id absent: menu.disabledReason "This automation is not saved yet", all items disabled | CF-4095 |
| R-c5-025 | Viewer menu | config_automations_2 | pane | AutomationRow > ListRow | canEdit=false: the menu has Run history only; the row opens nothing | CF-4100 CF-4127 |
| R-c5-026 | Menu without Run history | config_automations_3 | pane | not built: every host has a run history place (onOpenRuns is required), so the menu always has Run history | - | CF-4101 |
| R-c5-169 | Schedule row with no id | config_automations_3 | pane | AutomationRow | kind schedule, id absent: no menu, row still has onOpen | CF-4102 |
| R-c5-027 | Run now · starting toast | config_automations_3 | pane | AutomationsTab > PaneToaster | useAutomationRowActions.runNow success | CF-4091 CF-4092 CF-4124 CF-4125 |
| R-c5-028 | Run now · agent not open | config_automations_3 | pane | AutomationsTab > PaneToaster | runNow with no open agent: info toast | CF-4093 CF-4517 |
| R-c5-029 | Switched off · optimistic | config_automations_3 | pane | AutomationsTab > PaneToaster | useAutomationToggle: optimistic Paused, success toast | CF-4104 CF-4106 CF-4103 |
| R-c5-030 | Switch failed · rolled back | config_automations_3 | pane | AutomationsTab > PaneToaster | useAutomationToggle failed: row rolled back, error toast with Retry | CF-4105 CF-9004 CF-4107 |
| R-c5-031 | Refresh or revoke done | config_automations_3 | pane | AutomationsTab > PaneToaster | refresh or revoke success | CF-4096 CF-4098 |
| R-c5-032 | Refresh or revoke failed | config_automations_3 | pane | AutomationsTab > PaneToaster | refresh or revoke failed, Retry | CF-4097 CF-4099 |

### Automations · Run now event picker

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-033 | Event picker · recent events | config_automations_3 | pane | EventSourcePicker | recent {kind:"ready", value: 4 events}, wait idle | CF-4110 CF-4111 CF-4112 CF-4117 CF-4119 CF-4120 CF-4126 |
| R-c5-034 | Event picker · waiting | config_automations_3 | pane | EventSourcePicker | wait "waiting": spinner and Stop in the first row | CF-4113 CF-4114 CF-4115 CF-4116 |
| R-c5-035 | Event picker · loading | config_automations_3 | pane | EventSourcePicker | recent {kind:"loading"} | CF-9002 CF-9003 |
| R-c5-036 | Event picker · no recent events | config_automations_3 | pane | EventSourcePicker | recent ready, 0 events | CF-4118 |
| R-c5-037 | Event picker · load or wait failed | config_automations_3 | pane | EventSourcePicker | recent {kind:"error"}; Retry row | CF-4121 CF-4122 |
| R-c5-038 | Event picker · wait timed out | config_automations_3 | pane | AutomationsTab > PaneToaster | useSubscriptionRun wait timed out; action "Try again" | CF-4123 CF-4525 |

### Automations · Delete confirmation

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-039 | Delete dialog | config_automations_4 | pane | AutomationDeleteDialog | open, name set, idle; focus on Cancel | CF-4128 CF-4130 CF-4136 CF-4343 CF-4508 |
| R-c5-040 | Delete dialog · unnamed | config_automations_4 | pane | AutomationDeleteDialog | open, name empty | CF-4129 |
| R-c5-041 | Delete dialog · deleting | config_automations_4 | pane | AutomationDeleteDialog | state "deleting" | CF-4131 CF-4134 CF-4344 |
| R-c5-042 | Delete dialog · failed | config_automations_4 | pane | AutomationDeleteDialog | state "failed": Banner destructive | CF-4133 CF-4135 CF-4345 |
| R-c5-043 | Deleted | config_automations_4 | pane | AutomationsTab > AutomationList, PaneToaster | row removed (HeightCollapse), success toast | CF-4132 |

### Automations · Operations skeleton

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-050 | Operations skeleton | config_automations_4 | pane | AutomationsTab > AutomationList > AutomationGroup | same as R-c5-009; no skeleton of its own | CF-4156 CF-4157 |

### Automations · Automation view: loading, errors, title

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-051 | View · loading | config_automations_4 | pane | AutomationViewSkeleton | load.kind "loading"; PaneViewHeader title skeleton; footer Save disabled | CF-4161 CF-4162 CF-4163 CF-4164 CF-4166 CF-4349 CF-4413 |
| R-c5-052 | View · schedule, clean | config_automations_4 | pane | AutomationViewBody > AutomationDetailBody | kind schedule, active, clean, last run ok | CF-4169 CF-4170 CF-4171 CF-4172 CF-4181 CF-4182 CF-4186 CF-4187 CF-4188 CF-4194 CF-4195 CF-4196 CF-4198 CF-4199 CF-4201 CF-4202 CF-4205 CF-4211 CF-4224 CF-4225 CF-4226 CF-4234 CF-4240 CF-4301 CF-4326 CF-4327 CF-4321 CF-4165 CF-4197 CF-4499 |
| R-c5-053 | View · header menu | config_automations_4 | pane | AutomationViewBody > PaneViewHeader menu | ··· open: Delete automation | CF-4343 |
| R-c5-054 | View · event automation | config_automations_4 | pane | AutomationViewBody > AutomationDetailBody | kind event, last run bad, instruction with pills, preview closed | CF-4200 CF-4206 CF-4227 CF-4228 CF-4233 CF-4307 CF-4308 CF-4310 CF-4315 CF-4316 CF-4317 |
| R-c5-055 | View · missing | config_automations_5 | pane | AutomationViewBody > AutomationDeleted | load "missing" (404); action Back to automations. 403: shared no-access block | CF-4168 CF-4414 |
| R-c5-056 | View · load failed | config_automations_5 | pane | AutomationViewBody > PaneLoadView > ErrorBlock | load.kind "error" (list or binding lookup); onRetry | CF-4167 CF-4515 |
| R-c5-057 | Title · hover | config_automations_5 | pane | ItemHero (editable title) | rest, name hovered, tooltip "Rename" | CF-4173 CF-4174 |
| R-c5-058 | Title · renaming | config_automations_5 | pane | ItemHero (editable title) | renaming; useAutomationTitleEditable | CF-4175 CF-4176 CF-4177 CF-4524 |
| R-c5-059 | Title · rename failed | config_automations_5 | pane | AutomationViewBody > PaneToaster | rename failed, Retry | CF-4178 CF-4179 |
| R-c5-061 | On/Off · switching | config_automations_5 | pane | AutomationOnRow | state "switching" | CF-4183 |
| R-c5-062 | On/Off · switched off | config_automations_5 | pane | AutomationOnRow, PaneToaster | active false; badge Paused; switch tooltip; success toast | CF-4184 CF-4232 |
| R-c5-063 | On/Off · failed | config_automations_5 | pane | AutomationOnRow, PaneToaster | toggle failed: switch rolled back, Retry | CF-4185 |
| R-c5-064 | Fact line variants | config_automations_5 | pane | AutomationFacts | agent: none \| unknown \| loading (80px skeleton) \| named | CF-4189 CF-4190 CF-4191 CF-4192 |

### Automations · Runs section

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-065 | Last run variants | config_automations_6 | pane | AutomationRunsSection > ListRow Last run | outcome pending \| skipped \| bad with no time; hover; History focused | CF-4207 CF-4208 CF-4209 CF-4210 CF-4212 |
| R-c5-066 | Last run · loading | config_automations_6 | pane | AutomationRunsSection | runs {kind:"loading"}: row skeleton | CF-4203 |
| R-c5-067 | Last run · never ran, read failed | config_automations_6 | pane | AutomationRunsSection > ErrorBlock (row) | runs {kind:"error"}; Retry. Never ran: no Last run row | CF-4204 CF-9001 |
| R-c5-068 | Run now · ready tooltip | config_automations_6 | pane | AutomationRunsSection > ListGroup > GroupLabel | action={kind:"text"} from runNow; ready, hovered: tooltip | CF-4214 CF-4223 |
| R-c5-069 | Run now · blocked | config_automations_6 | pane | AutomationRunsSection > ListGroup > GroupLabel | runNow.blockedReason: no agent, no instruction or unsaved changes; disabled, reason in the tooltip | CF-4215 CF-4216 CF-4217 |
| R-c5-070 | Run now · starting | config_automations_6 | pane | AutomationRunsSection > ListGroup > GroupLabel > LoadingButton | runNow.busy=true | CF-4218 CF-4219 CF-4220 CF-4221 CF-4222 |

### Automations · Runs when and schedule builder

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-071 | Runs when · daily | config_automations_6 | pane | AutomationRunsWhenField > ScheduleBuilderPanel | cadence daily, one time | CF-4230 CF-4241 CF-4244 CF-4245 CF-4252 CF-4254 CF-4257 CF-4259 CF-4260 |
| R-c5-072 | Runs when · weekly, several times | config_automations_6 | pane | ScheduleBuilderPanel | cadence weekly, 3 days, 2 times | CF-4246 CF-4253 |
| R-c5-073 | Runs when · monthly | config_automations_7 | pane | ScheduleBuilderPanel | cadence monthly, days 1 and 15 | CF-4247 |
| R-c5-074 | Runs when · hourly | config_automations_7 | pane | ScheduleBuilderPanel | cadence hourly, everyNHours 2, minute 15 | CF-4248 |
| R-c5-075 | Runs when · cron | config_automations_7 | pane | ScheduleBuilderPanel | cadence custom, valid cron, field focused | CF-4249 CF-4250 CF-4251 |
| R-c5-076 | Runs when · cron invalid | config_automations_7 | pane | ScheduleBuilderPanel | cadence custom, invalid cron: field error, no next run | CF-4236 CF-4237 CF-4238 CF-4239 CF-4258 |
| R-c5-077 | Runs when · invalid on the view | config_automations_7 | pane | AutomationRunsWhenField | closed, invalid cron: raw text, error under the field | CF-4235 CF-4523 |
| R-c5-078 | Times conflict | config_automations_7 | pane | ScheduleBuilderPanel > TimesField | refused time: error line in the Next run slot | CF-4255 CF-4256 |

### Automations · Event picker

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-080 | Event picker · browse | config_automations_7 | pane | EventPickerPanel > PickerChip, SearchInput, EventList | step browse, apps ready, bound event checked, row hovered | CF-4262 CF-4264 CF-4267 CF-4268 CF-4269 CF-4271 CF-4272 CF-4273 CF-4274 CF-4275 CF-4277 CF-4278 CF-4280 CF-4281 CF-4287 CF-4288 CF-4289 CF-4290 CF-4300 |
| R-c5-081 | Event picker · search, loading more | config_automations_7 | pane | EventList | search "react", isFetchingNextPage: 2 skeleton rows | CF-4291 |
| R-c5-082 | Event picker · loading | config_automations_8 | pane | EventPickerPanel | apps {kind:"loading"} | CF-4265 CF-4270 CF-4282 CF-9517 |
| R-c5-083 | Event picker · no apps | config_automations_8 | pane | EventPickerPanel > EmptyBlock (menu size) | apps ready, 0 apps; row "Connect an app" | CF-4266 CF-4279 |
| R-c5-084 | Event picker · apps or events failed | config_automations_8 | pane | EventPickerPanel > EmptyBlock (menu size) | apps or events {kind:"error"}; Retry row | CF-4518 |
| R-c5-085 | Event picker · app has no events | config_automations_8 | pane | EventList > EmptyBlock (menu size) | events ready, 0, no search | CF-4283 |
| R-c5-086 | Event picker · search while the catalog loads | config_automations_8 | pane | EventList | search with no local match while hasNextPage: skeleton rows | CF-4284 CF-4285 |
| R-c5-087 | Event picker · search, no match | config_automations_8 | pane | EventList > EmptyBlock (menu size) | search, all pages read, 0 matches; Clear search row | CF-4286 |
| R-c5-088 | Event picker · filters | config_automations_8 | pane | EventPickerPanel > EventFilters | step filters, schema ready, required filter empty: Done disabled | CF-4261 CF-4263 CF-4292 CF-4294 CF-4296 CF-4299 |
| R-c5-089 | Event picker · filters loading | config_automations_8 | pane | EventPickerPanel > EventFilters | event detail loading | CF-4293 |
| R-c5-090 | Event picker · no filters | config_automations_9 | pane | EventPickerPanel > EventFilters | schema null: no filters; Done enabled | CF-4295 CF-9518 |
| R-c5-091 | Event picker · Done checking, error | config_automations_9 | pane | EventPickerPanel > EventFilters | Done checking, then the field error | CF-4297 CF-4298 |

### Automations · Instruction field

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-092 | Schedule instruction · empty | config_automations_9 | pane | AutomationInstructionField > MessageComposer | kind schedule, empty, focused | CF-4302 CF-4303 CF-4305 |
| R-c5-093 | Richer inputs warning | config_automations_9 | pane | AutomationInstructionField > Banner | stored inputs richer than one message; tone warning | CF-4304 CF-4314 |
| R-c5-094 | Instruction migrated on open | config_automations_9 | pane | AutomationViewBody | misplaced message key moved on open: form dirty | CF-4306 |
| R-c5-095 | Event instruction · editing | config_automations_9 | pane | AutomationInstructionField > EventMessageComposer | kind event, focused; field chip hovered | CF-4309 CF-4311 CF-4312 |
| R-c5-096 | Event instruction · empty, no fields | config_automations_9 | pane | EventMessageComposer | kind event, empty, 0 catalog fields: placeholder, no chips | CF-4313 CF-9519 |
| R-c5-097 | Event preview · open, and with an empty instruction | config_automations_9 | pane | AutomationInstructionField > AgentGetsRow (ListRow) | open; preview text \| empty | CF-4318 CF-4320 CF-9005 |
| R-c5-098 | No preview row | config_automations_9 | pane | AutomationInstructionField | kind event, preview null: no preview row | CF-4319 |

### Automations · Run person notice

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-099 | Runs as you notice | config_automations_9 | pane | AutomationViewBody > PaneFooter start | useRunPersonNotice true: "Runs as you when saved" | CF-4323 CF-4322 CF-4324 CF-4325 |

### Automations · View footer and unsaved guard

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-100 | Footer · unsaved | config_automations_10 | pane | AutomationViewBody > PaneFooter | dirty: Save enabled | CF-4328 CF-4342 |
| R-c5-101 | Footer · saving | config_automations_10 | pane | AutomationViewBody > PaneFooter | saving: LoadingButton, Cancel disabled | CF-4329 CF-4333 |
| R-c5-102 | Footer · saved | config_automations_10 | pane | AutomationViewBody > PaneFooter, PaneToaster | saved: Save disabled, success toast | CF-4330 CF-4334 |
| R-c5-103 | Footer · save failed | config_automations_10 | pane | AutomationViewBody > PaneFooter, PaneToaster | save failed: error toast with Retry, Save enabled | CF-4331 CF-4332 |
| R-c5-104 | Unsaved dialog | config_automations_10 | pane | UnsavedChangesDialog | form dirty, leaving; saveLabel "Save changes" | CF-4335 CF-4336 CF-4337 CF-4338 CF-4339 CF-4340 CF-4341 CF-4379 CF-4380 CF-4511 CF-4512 |
| R-c5-108 | Delete from the view | config_automations_10 | pane | AutomationsTab > AutomationList, PaneToaster | deleted from the view: nav leaves, success toast | CF-4346 CF-4476 |

### Automations · New automation view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-109 | New automation · schedule | config_automations_10 | pane | AutomationNewViewBody > AutomationCreateBody | kind schedule, untouched, agent bound; title focused | CF-4348 CF-4350 CF-4351 CF-4353 CF-4357 CF-4359 CF-4364 CF-4371 CF-4378 CF-4383 CF-4015 |
| R-c5-110 | Title after rename | config_automations_10 | pane | ItemHero (editable title) | New automation, name typed, hovered | CF-4354 CF-4355 CF-4356 |
| R-c5-111 | New · event kind | config_automations_11 | pane | AutomationNewViewBody > EventPickerPanel | kind event, onChangeKind set (ChoiceSwitch), popover open | CF-4352 CF-4362 CF-4363 CF-4370 |
| R-c5-112 | New · blocked create | config_automations_11 | pane | AutomationCreateBody | attempted; errors.agent and errors.runsWhen; AutomationAgentField shown | CF-4361 CF-4365 CF-4366 CF-4367 CF-4372 CF-4382 CF-9520 |
| R-c5-113 | New · agent still loading | config_automations_11 | pane | AutomationNewViewBody > PaneFooter | agent revision loading: Create disabled with invalidReason | CF-4368 CF-4369 |
| R-c5-114 | New · creating | config_automations_11 | pane | AutomationNewViewBody > PaneFooter | creating: LoadingButton | CF-4373 CF-4411 |
| R-c5-115 | New · created | config_automations_11 | pane | AutomationsTab > AutomationList, PaneToaster | created: new row fades in, success toast | CF-4374 CF-4375 |
| R-c5-116 | New · create failed | config_automations_11 | pane | AutomationNewViewBody > PaneToaster | create failed, Retry | CF-4376 CF-4377 |
| R-c5-117 | Unsaved dialog · create failed | config_automations_11 | pane | UnsavedChangesDialog | save failed: Banner; saveLabel "Create automation" | CF-4381 |
| R-c5-119 | Agent picker · open | config_automations_11 | pane | AutomationAgentField > AgentPicker | open, agents ready | CF-4360 CF-9521 CF-9616 CF-9617 |
| R-c5-120 | Agent picker · loading | config_automations_11 | pane | AutomationAgentField > AgentPicker | open, agents loading | CF-9612 |
| R-c5-121 | Agent picker · no agents, failed | config_automations_11 | pane | AutomationAgentField > AgentPicker | open, agents error (Retry row) \| 0 agents | CF-9613 CF-9614 |
| R-c5-122 | Agent picker · no match | config_automations_12 | pane | AutomationAgentField > AgentPicker | open, search with no match | CF-9615 |

### Automations · Integration catalog from Connect another app

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-123 | Catalog · with connections | config_automations_12 | pane | TriggerCatalogViewBody | connections ready, integrations ready, next page loading | CF-4011 CF-4012 CF-4276 CF-4384 CF-4385 CF-4386 CF-4389 CF-4390 CF-4391 CF-4394 CF-4395 CF-4406 CF-4407 |
| R-c5-124 | Catalog · connections loading | config_automations_12 | pane | TriggerCatalogViewBody | connections {kind:"loading"} | CF-4387 CF-4388 |
| R-c5-125 | Catalog · loading, no match | config_automations_12 | pane | TriggerCatalogViewBody > EmptyBlock | search with no match | CF-4392 CF-4393 |
| R-c5-126 | Catalog · choose an event | config_automations_12 | pane | TriggerAppViewBody | connected app, events ready | CF-4396 CF-4397 CF-4399 CF-9523 CF-4409 |
| R-c5-127 | Catalog · app not connected | config_automations_12 | pane | TriggerAppViewBody | app not connected: rows disabled, tooltip; Connect in the hero | CF-4398 |
| R-c5-128 | Catalog · events empty or no match | config_automations_12 | pane | TriggerAppViewBody > EventList > EmptyBlock | search with no match \| app with 0 events | CF-9522 |
| R-c5-129 | Connect dialog | config_automations_12 | pane | TriggerConnectDialog | idle, 2 auth modes | CF-4400 |
| R-c5-130 | Connect dialog · name missing | config_automations_12 | pane | TriggerConnectDialog | name missing: field error | CF-4401 |
| R-c5-131 | Connect dialog · connecting | config_automations_12 | pane | TriggerConnectDialog | connecting: LoadingButton, Cancel disabled | CF-4402 CF-4403 |
| R-c5-132 | Connect dialog · failed, popup blocked | config_automations_13 | pane | TriggerConnectDialog > PaneDialog (failure), PaneToaster | failed \| popup blocked (warning toast) | CF-4404 CF-4405 |

### Automations · Automation drawer from other openers

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-133 | New automation from a picked event | config_automations_13 | pane | AutomationNewViewBody > AutomationCreateBody | params.event set by TriggerAppViewBody | CF-4410 CF-4516 |
| R-c5-134 | Edit with last-run failure | config_automations_13 | pane | AutomationViewBody > Banner | last run failed with status 409: action "Reconnect <app>" | CF-4412 CF-4415 CF-4416 CF-4417 |

### Automations · Run history view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-135 | Run history · list | config_automations_13 | pane | AutomationRunHistoryViewBody > AutomationRunHistory > ListGroup, ListRow | runs ready, grouped by day, canFilter=false; one row hovered | CF-4419 CF-4420 CF-4423 CF-4426 CF-4427 CF-4428 CF-4439 CF-4441 CF-4445 CF-4446 CF-4449 CF-4450 CF-4451 CF-4452 CF-4453 CF-4455 CF-4457 CF-4418 |
| R-c5-137 | Run history · loading | config_automations_13 | pane | AutomationRunHistoryViewBody > AutomationRunHistorySkeleton | automation or runs loading | CF-4436 CF-4514 |
| R-c5-138 | Run history · caption variants | config_automations_13 | pane | AutomationRunHistoryViewBody | caption: over the cap \| skeleton until counted | CF-4424 CF-4425 |
| R-c5-139 | Run history · failed | config_automations_13 | pane | AutomationRunHistoryViewBody > ErrorBlock | automation or first page error, Retry | CF-4422 CF-4437 |
| R-c5-140 | Run history · more failed | config_automations_14 | pane | AutomationRunHistory > LoadErrorRow | next page failed, loaded rows stay; Retry | CF-4438 CF-4442 |
| R-c5-141 | Run history · empty | config_automations_14 | pane | AutomationRunHistoryViewBody > EmptyBlock | 0 runs; Run now (primary) | CF-4433 CF-4434 CF-4444 |
| R-c5-142 | Run rows · selected, focus, dates | config_automations_14 | pane | AutomationRunHistory > ListRow | selected (selectedId, aria-current) or focused; day labels from runGroups: weekday, date, Earlier | CF-4447 CF-4448 CF-4454 CF-4209 |

### Automations · Run pane and conversation

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-143 | Run open · succeeded | config_automations_14 | pane | AutomationRunViewBody > AutomationRunConversation | outcome ok, session present | CF-4429 CF-4430 CF-4431 CF-4432 CF-4435 CF-4458 CF-4459 CF-4461 CF-4463 CF-4464 CF-4469 CF-4210 |
| R-c5-144 | Run open · running | config_automations_14 | pane | AutomationRunViewBody | outcome pending, live transcript | CF-4460 |
| R-c5-145 | Run open · no conversation | config_automations_14 | pane | AutomationRunViewBody > Banner, EmptyBlock | outcome skipped, no session | CF-4465 CF-4466 |
| R-c5-146 | Run open · resolving agent | config_automations_14 | pane | AutomationRunConversation | agent resolving: transcript skeleton under the hero | CF-4467 |
| R-c5-147 | Run open · agent gone | config_automations_14 | pane | AutomationRunConversation > EmptyBlock | agent not resolved | CF-4468 |

### Automations · Builder automation tab

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-149 | Builder · automation tab | config_automations_15 | pane | AutomationTabContent > AutomationViewBody | Builder automation tab, stack root (no PaneViewHeader): ··· in ItemHero | CF-4470 CF-4472 CF-4473 CF-4478 |
| R-c5-150 | Builder · automation tab loading | config_automations_15 | pane | AutomationTabContent > AutomationViewSkeleton | root, loading; PaneTab status "loading" | CF-4471 |
| R-c5-151 | Builder · automation tab failed | config_automations_15 | pane | AutomationTabContent > AutomationViewBody > ErrorBlock | root, load error, Retry | CF-4474 |
| R-c5-152 | Builder · automation deleted | config_automations_15 | pane | AutomationTabContent > EmptyBlock | root, missing (404), no action | CF-4475 |

### Automations · Agent Automations page

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c5-153 | Agent page · list | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList | layout.kind "page", wide: last run in the row meta at the right | CF-4479 CF-4480 CF-4484 CF-4485 CF-4486 CF-4487 CF-4489 CF-4492 CF-4494 CF-4495 CF-4496 CF-4498 CF-4500 CF-4501 |
| R-c5-154 | Agent page · narrow | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList | layout.kind "page", list under 690px: last run joins the meta line | CF-4493 |
| R-c5-155 | Agent page · loading | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList | layout.kind "page", loading or roster loading | CF-4481 |
| R-c5-156 | Agent page · error | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList > ErrorBlock | both lists or the agent failed; one Retry | CF-4482 |
| R-c5-157 | Agent page · first run | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList > EmptyBlock | 0 automations, no search, agentId set; + New automation | CF-4483 |
| R-c5-158 | Agent page · filter menu | config_automations_15 | pane | AutomationFilterMenu > FilterMenu flat | open at the default; group "type" | CF-4488 |
| R-c5-159 | Agent page · no match | config_automations_15 | pane | AutomationNoMatch | term set \| filters hide all | CF-4490 CF-4491 |
| R-c5-160 | Agent page · cards | config_automations_15 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList > AutomationCard | view.mode "cards" | CF-4497 CF-4509 |
| R-c5-161 | Agent page · row menu | config_automations_16 | pane | AutomationPageGroups > AutomationGroup > AutomationRow > ListRow | menu from useAutomationMenu, open; kind event, isActive; runNow.kind="session", so Run now has no caret | CF-4502 CF-4503 CF-4506 CF-4507 CF-4510 CF-4505 |
| R-c5-162 | Agent page · Run now blocked | config_automations_16 | pane | AgentAutomationsScreen > AutomationsTab > AutomationList > PaneToaster | useAutomationRunNow blocked "instruction" | CF-4504 |

## Access


### Access · Access tab in each host

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-157 | Access tab · owner, shared | config_access_1 | pane | AccessTab > AgentPrivacyPanel > ScopeSwitch, GroupLabel, ListRow | host=playground, role=owner, visibility=project | CF-5398 CF-5400 CF-5401 CF-5405 CF-5414 CF-5420 CF-5446 R-c6-173 CF-5436 |
| R-c6-158 | Access tab · Builder | config_access_1 | pane | AccessTab > AgentPrivacyPanel | host=builder, role=owner, visibility=project; same body as 157 | - |

### Access · Who can see it and owner

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-159 | Access tab · names not loaded | config_access_1 | pane | AgentPrivacyPanel | projectName="" -> "the project"; agentName="" -> "your agent" | CF-5399 CF-5406 CF-5403 R-c6-160 CF-5404 |
| R-c6-197 | Access tab · owner, own account not loaded | config_access_1 | pane | AgentPrivacyPanel > ListRow skeleton | role=owner, owner=null while the account loads | - |
| R-c6-162 | Privacy · loading | config_access_1 | pane | AgentPrivacySkeleton | load=loading; label bar, one block, label bar, one-line row | CF-5407 CF-5408 CF-5409 |
| R-c6-163 | Privacy · load error | config_access_1 | pane | AgentPrivacyPanel > ErrorBlock | load=error; onRetry, retrying | CF-5410 CF-5411 CF-5412 CF-5413 |
| R-c6-164 | Privacy · owner, private | config_access_1 | pane | AgentPrivacyPanel > ScopeSwitch | role=owner, visibility=private | CF-5415 CF-5416 CF-5417 |
| R-c6-165 | Privacy · saving visibility | config_access_1 | pane | AgentPrivacyPanel > ScopeSwitch | saving="visibility": target choice busy, both disabled | CF-5418 |
| R-c6-166 | Privacy · owner row variants | config_access_1 | pane | AgentPrivacyPanel > ListRow (owner) | own name with "(you)", name only, email only; email at the right, hidden when narrow or phone | CF-5419 CF-5421 |
| R-c6-167 | Privacy · not the owner | config_access_1 | pane | AgentPrivacyPanel > Banner, ScopeSwitch | role=not_owner; lock banner, disabled switch, no Transfer action | CF-5422 CF-5434 CF-5423 |
| R-c6-168 | Privacy · no owner | config_access_1 | pane | AgentPrivacyPanel > Banner, ListRow | owner=none; admin sees "Take ownership", non-admin sees no Owner group | CF-5424 CF-5427 CF-5493 |
| R-c6-169 | Privacy · owner left | config_access_1 | pane | AgentPrivacyPanel > Banner, ListRow | owner=left; admin or non-admin text | CF-5425 CF-5426 |
| R-c6-170 | Privacy · taking ownership | config_access_1 | pane | AgentPrivacyPanel > ListRow, PaneToaster | saving="take" (action busy); then success toast | CF-5428 CF-5429 |
| R-c6-171 | Privacy · notices | config_access_1 | pane | AgentPrivacyPanel > Banner; PaneToaster | notice=conflict or owner_active -> Banner; notice=failed -> toast with Retry | CF-5430 CF-5431 CF-5432 CF-5433 |
| R-c6-172 | Privacy · channels off notice | config_access_2 | pane | AgentPrivacyPanel > Banner | channelsOff; ghost action "Open Channels" | CF-5435 |

### Access · Access confirm dialogs

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-176 | Make private · confirm | config_access_2 | pane | AgentPrivacyPanel > PaneConfirmDialog | open (confirm="private"), tone="destructive", confirmLabel "Make private" | CF-5437 CF-5445 |
| R-c6-177 | Make private · pending, done, failed | config_access_2 | pane | AgentPrivacyPanel > PaneConfirmDialog; PaneToaster | onConfirm pending: action busy, Cancel disabled; then the dialog closes: success toast, pinned error toast with Retry, or a Banner in the panel for a conflict | CF-5438 CF-5439 CF-5440 |
| R-c6-178 | Share with project · confirm | config_access_2 | pane | AgentPrivacyPanel > PaneConfirmDialog > ListGroup | open (confirm="project"), title and body from the disclosure; the list only with disclosure.personalAccounts | CF-5441 CF-5442 CF-5443 |
| R-c6-179 | Share with project · done | config_access_2 | pane | AgentPrivacyPanel; PaneToaster | visibility=project after the save; success toast | CF-5444 |

### Access · Transfer ownership

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-182 | Transfer · step open | config_access_2 | pane | AgentTransferForm | open, target=null; Transfer disabled, GroupLabel action hidden | CF-5447 CF-5448 CF-5449 CF-5450 CF-5464 CF-5465 |
| R-c6-183 | Transfer · member list | config_access_2 | pane | AgentTransferForm > MemberPicker | members ready; current owner left out | CF-5451 CF-5456 CF-5457 CF-5458 CF-5459 CF-5462 |
| R-c6-184 | Transfer · list loading, failed, empty, no match | config_access_2 | pane | AgentTransferForm > MemberPicker | list=loading, error (Retry), empty, or no match for the query | CF-5452 CF-5453 CF-5454 CF-5455 |
| R-c6-185 | Transfer · picked | config_access_2 | pane | AgentTransferForm | target picked; Transfer enabled | CF-5460 CF-5461 CF-5492 |
| R-c6-186 | Transfer · confirm (shared) | config_access_2 | pane | AgentTransferForm > PaneConfirmDialog | confirming=true, isPrivate=false; tone="default" | CF-5466 |
| R-c6-187 | Transfer · confirm (private) | config_access_2 | pane | AgentTransferForm > PaneConfirmDialog > Banner | confirming=true, isPrivate=true; tone="destructive" | CF-5467 |
| R-c6-188 | Transfer · saving and done | config_access_2 | pane | AgentTransferForm > PaneConfirmDialog; PaneToaster | onTransfer pending: action busy, Cancel disabled, member field disabled (saving); then a success toast and the step closes | CF-5463 CF-5468 CF-5469 |
| R-c6-189 | Transfer · target not a member | config_access_3 | pane | AgentTransferForm | invalidTarget=true; field error, picker stays open | CF-5470 |
| R-c6-190 | Transfer · other failure and dropped step | config_access_3 | pane | AgentTransferForm; PaneToaster | other failure -> toast with Retry; the step drops when the role changes | CF-5471 CF-5472 |

### Access · Playground top bar control (outside the pane)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-192 | Top bar privacy control · states | config_access_3 | pane | not built: the app mounts no privacy control in the Playground top bar, so it was deleted (architecture.md); the Access tab does this job | - | CF-5473 CF-5474 CF-5475 CF-5476 CF-5477 |
| R-c6-193 | Top bar privacy popover · owner | config_access_3 | pane | not built: the app mounts no privacy control in the Playground top bar, so it was deleted (architecture.md); the Access tab does this job | - | CF-5478 CF-5480 CF-5481 CF-5483 |
| R-c6-194 | Top bar popover · loading and error | config_access_3 | pane | not built: the app mounts no privacy control in the Playground top bar, so it was deleted (architecture.md); the Access tab does this job | - | CF-5479 |
| R-c6-195 | Top bar popover · ownerless | config_access_3 | pane | not built: the app mounts no privacy control in the Playground top bar, so it was deleted (architecture.md); the Access tab does this job | - | CF-5482 CF-5484 |
| R-c6-196 | Privacy and owner dialog | config_access_3 | pane | not built: the app mounts no privacy control in the Playground top bar, so it was deleted (architecture.md); the Access tab does this job | - | - |

### Access · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-161 | Access tab · phone | config_sm_7 | compact window | AccessTab > AgentPrivacyPanel | PaneLayout=phone; email hidden, 44px rows | - |
| R-c6-181 | Make private · phone sheet | config_sm_7 | compact window | AgentPrivacyPanel > PaneConfirmDialog | confirm="private"; PaneLayout=phone: bottom sheet, action first, then Cancel, full width | - |

### Access · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c6-175 | Privacy · narrow pane | config_sm_7 | narrow pane | AccessTab > AgentPrivacyPanel | PaneLayout narrow (320px): ScopeSwitch stacked, email hidden | - |

## Builder pane, Builder chat and Settings


### Builder chat · Ask entry and pane frame

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-002 | Ask pane · loading the chat | builder_builder_chat_1 | pane | BuilderAskPane > ChatLoading | panel chunk, user, revision or chat pick pending; new-chat skeleton shape | BP-9 BP-20 BP-23 BP-24 BP-88 BP-21 BP-53 |
| R-builder-003 | Ask pane · docked, resize edge | builder_builder_chat_1 | pane | BuilderAskPane > PaneShell | PaneLayout=docked; resize edge hover, focus, drag | BP-10 BP-15 BP-16 BP-17 BP-5 BP-6 BP-7 BP-11 BP-22 |

### Builder chat · Builder chat body

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-007 | New chat · agent subject | builder_builder_chat_1 | pane | BuilderChat > NewChatIntro, QuickActions, RecentChats | subject.kind=agent, linked=false, chats=1..n (3 rows shown) | BP-31 BP-36 BP-69 BP-78 BP-85 BP-86 BP-58 BP-27 BP-28 BP-29 BP-30 BP-33 BP-91 BP-980 BP-90 |
| R-builder-009 | New chat · first project, no stored chats | builder_builder_chat_1 | pane | BuilderChat > NewChatIntro, QuickActions | chats=[]; no Recent chats group | BP-84 |
| R-builder-010 | Chat · linked, with messages | builder_builder_chat_1 | pane | BuilderChat > LiveConversation | linked=true | BP-32 BP-38 BP-37 BP-39 BP-142 |
| R-builder-011 | Chat · has messages but not linked to this page | builder_builder_chat_1 | pane | BuilderChat > LiveConversation | linked=false, hasMessages=true; title New chat, ready requests stay, no Recent chats | BP-951 |
| R-builder-012 | Chat · deleted or archived elsewhere | builder_builder_chat_1 | pane | BuilderChat | linked=true, chat missing from both reads; messages stay, title New chat, no ready requests | BP-981 |
| R-builder-013 | Builder unreachable | builder_builder_chat_2 | pane | ChatUnreachable | retrying=false | BP-25 BP-163 |
| R-builder-014 | Builder unreachable · retrying | builder_builder_chat_2 | pane | ChatUnreachable | retrying=true | BP-26 BP-979 |

### Builder chat · Builder panel header

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-017 | Title menu open | builder_builder_chat_2 | pane | BuilderHeader > DropdownMenu | menu open; up to 5 chats, check on the current one, ages | BP-41 BP-43 BP-46 BP-59 BP-45 BP-107 BP-987 BP-988 |
| R-builder-019 | Title menu · no chats, list loading or failed | builder_builder_chat_2 | pane | BuilderHeader > DropdownMenu | chats empty, pending or failed; only "Chat history" | BP-44 BP-929 |
| R-builder-021 | Header icons · tooltips | builder_builder_chat_2 | pane | PaneBar, BuilderHeader | tooltips of New chat, Full screen, Close | BP-48 BP-49 |

### Builder chat · Hover menu icon

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-022 | Expand icon · hover menu open | builder_builder_chat_2 | pane | PaneBar > HoverMenuIcon | items=Swap with the chat, Open in a new tab; open by hover | BP-52 BP-60 BP-61 BP-62 BP-67 BP-68 BP-147 BP-148 |
| R-builder-023 | Expand icon · keyboard and touch | builder_builder_chat_2 | pane | PaneBar > HoverMenuIcon | open by keyboard focus, arrows; first tap opens on touch | BP-63 BP-64 BP-65 BP-66 |

### Builder chat · New chat intro and ready requests

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-024 | Ready request · hover | builder_builder_chat_3 | pane | QuickActions > ListRow | hover | BP-80 |
| R-builder-025 | Ready request · picked, composer filled | builder_builder_chat_3 | pane | QuickActions; Composer | onPick -> composer filled and focused, nothing sent | BP-82 BP-83 |
| R-builder-026 | New chat · Skill subject | builder_builder_chat_3 | pane | BuilderChat > NewChatIntro, QuickActions | subject.kind=skill | BP-71 BP-118 BP-79 BP-952 |
| R-builder-027 | New chat · Automation subject | builder_builder_chat_3 | pane | BuilderChat > NewChatIntro, QuickActions | subject.kind=automation | BP-72 |
| R-builder-028 | New chat · Skills list | builder_builder_chat_3 | pane | BuilderChat > NewChatIntro, QuickActions | subject=skills list | BP-73 BP-119 |
| R-builder-029 | New chat · Automations list | builder_builder_chat_3 | pane | BuilderChat > NewChatIntro, QuickActions | subject=automations list | BP-74 |
| R-builder-030 | New chat · Agents list | builder_builder_chat_3 | pane | BuilderChat > NewChatIntro, QuickActions | subject=agents list | BP-75 |
| R-builder-031 | New chat · Sessions list | builder_builder_chat_4 | pane | BuilderChat > NewChatIntro, QuickActions | subject=sessions list | BP-76 |
| R-builder-032 | New chat · Integrations (Settings > Tools) | builder_builder_chat_4 | pane | BuilderChat > NewChatIntro, QuickActions | subject=integrations list; fixed chip | BP-77 BP-121 |
| R-builder-033 | New chat · agent with no name yet | builder_builder_chat_4 | pane | NewChatIntro, ContextChip | agent name="" -> "this agent"; chip "Agent" | BP-70 BP-U10 BP-985 |

### Builder chat · Recent chats

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-034 | Recent chats · failed | builder_builder_chat_4 | pane | RecentChats > Banner | failed=true; Retry, busy while it runs | BP-87 |

### Builder chat · Chat history view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-035 | Chat history · list | builder_builder_chat_4 | pane | ChatHistory > PaneViewHeader, ChatHistoryList > ListRow | chats ready; crumb Chat > Chat history | BP-47 BP-92 BP-103 BP-104 BP-105 BP-108 BP-109 BP-97 |
| R-builder-037 | Chat history · loading | builder_builder_chat_4 | pane | ChatHistoryList | status=loading; one-line row skeletons | BP-94 BP-95 |
| R-builder-038 | Chat history · searching with rows on screen | builder_builder_chat_4 | pane | ChatHistoryList > SearchInput | searching=true: rows stay, spinner in the field | BP-96 |
| R-builder-039 | Chat history · failed | builder_builder_chat_5 | pane | ChatHistoryList > Banner | status=failed; Retry | BP-98 |
| R-builder-040 | Chat history · no match | builder_builder_chat_5 | pane | ChatHistoryList > EmptyBlock | status=no-match; Clear search | BP-99 BP-989 |
| R-builder-041 | Chat history · empty, agent | builder_builder_chat_5 | pane | ChatHistoryList > EmptyBlock | status=empty, subject.kind=agent; "+ New chat" only when onNewChat is given | BP-100 BP-102 |
| R-builder-042 | Chat history · empty, other subject | builder_builder_chat_5 | pane | ChatHistoryList > EmptyBlock | status=empty, any other subject | BP-101 |

### Builder chat · Context chip and picker

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-044 | Context chip · variants | builder_builder_chat_5 | pane | ContextChip > ComposerChip | agent; agent + session; agent + configuration item; long name; agent mark or fallback | BP-110 BP-111 BP-112 BP-113 BP-123 BP-909 |
| R-builder-045 | Context chip · tooltip and remove on hover | builder_builder_chat_5 | pane | ContextChip > ComposerChip | tooltip on the name; remove on tile hover or focus | BP-114 BP-145 |
| R-builder-046 | Context chip · removed | builder_builder_chat_5 | pane | ContextChip | removed=true; "+ Add this page as context" | BP-116 BP-117 BP-133 |
| R-builder-048 | Context picker · open | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | list={kind:"ready"} | BP-124 BP-129 |
| R-builder-049 | Context picker · item picked | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | pickedId set: check on its row, lastAction "Ask about all of them" | BP-120 BP-130 BP-986 |
| R-builder-051 | Context picker · loading | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | list={kind:"loading"}: three skeleton rows | BP-125 |
| R-builder-052 | Context picker · failed | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | list={kind:"error"}: error row with Retry | BP-126 |
| R-builder-053 | Context picker · nothing to pick | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | list ready with no rows: emptyText | BP-127 BP-131 |
| R-builder-054 | Context picker · no match | builder_builder_chat_6 | pane | ContextPicker > PaneSearchMenu | query with no match: noMatchText, Clear search | BP-128 |

### Builder chat · Sent context dividers

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-056 | Sent context dividers in a chat | builder_builder_chat_7 | pane | SentContextDivider > ContextDivider | group start per subject or picked item; no agent; untitled agent; time formats | BP-134 BP-135 BP-136 BP-137 BP-138 BP-139 BP-140 BP-141 BP-990 |
| R-builder-057 | Sent context divider · stuck while scrolling | builder_builder_chat_7 | pane | ContextDivider | stuck=true; hairline | BP-143 BP-144 BP-146 |

### Builder page, outside the pane · Chat

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-062 | Builder page · chat loading | builder_builder_chat_8 | pane | BuilderPageChat > ChatLoading | OUTSIDE: chat or builder pending | BP-162 |
| R-builder-063 | Builder page · new chat | builder_builder_chat_8 | pane | BuilderPageChat > NewBuilderChat, PageQuickActions | OUTSIDE: new chat, hero idle (or its fallback) | BP-164 BP-165 BP-166 BP-168 BP-169 BP-170 BP-171 BP-172 BP-U1 BP-190 BP-191 |
| R-builder-064 | Builder page · typing | builder_builder_chat_8 | pane | BuilderPageChat > BuilderHero | OUTSIDE: composer has text | BP-167 BP-174 |
| R-builder-065 | Builder page · narrow chat column | builder_builder_chat_8 | pane | PageQuickActions, NewAgentIdeas | OUTSIDE: narrow column; one scrolling row, More ideas pinned | BP-173 BP-180 |
| R-builder-066 | Builder page · new agent ideas, engineering | builder_builder_chat_8 | pane | NewAgentIdeas | OUTSIDE: new agent, persona=engineering | BP-177 BP-178 BP-910 |
| R-builder-067 | Builder page · new agent ideas, other | builder_builder_chat_8 | pane | NewAgentIdeas | OUTSIDE: new agent, other or no persona | BP-179 |
| R-builder-068 | Agent picker · Which agent? | builder_builder_chat_8 | pane | AgentPicker > PaneSearchMenu | OUTSIDE: list={kind:"ready"}, no row checked | BP-175 BP-176 BP-905 BP-906 BP-907 BP-908 BP-U6 |
| R-builder-070 | Agent picker · loading | builder_builder_chat_8 | pane | AgentPicker > PaneSearchMenu | OUTSIDE: list={kind:"loading"} | BP-901 |
| R-builder-071 | Agent picker · no agents | builder_builder_chat_8 | pane | AgentPicker > PaneSearchMenu | OUTSIDE: agents=[]: emptyText | BP-902 |
| R-builder-072 | Agent picker · could not load | builder_builder_chat_9 | pane | AgentPicker > PaneSearchMenu | OUTSIDE: list={kind:"error"}; Retry | BP-903 |
| R-builder-073 | Agent picker · no match | builder_builder_chat_9 | pane | AgentPicker > PaneSearchMenu | OUTSIDE: query with no match: noMatchText, Clear search | BP-904 |
| R-builder-074 | More ideas dialog | builder_builder_chat_9 | pane | MoreIdeasDialog | OUTSIDE: open; category chip row, search, cards | BP-181 BP-182 BP-183 BP-184 BP-186 BP-187 BP-189 |
| R-builder-076 | More ideas · no match | builder_builder_chat_9 | pane | MoreIdeasDialog > EmptyBlock | OUTSIDE: no match; Clear search | BP-185 |

### Builder page, outside the pane · Chat column header

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-078 | Column header · new chat | builder_builder_chat_9 | pane | BuilderPage chat header | OUTSIDE: new chat, plain "New session"; Open items button when the pane is hidden | BP-192 BP-194 BP-213 |
| R-builder-079 | Column header · saved chat menu, owner | builder_builder_chat_9 | pane | BuilderChatTitle > SessionRowMenu | OUTSIDE: owner or ownerless chat | BP-193 BP-195 BP-198 BP-199 |
| R-builder-080 | Column header · menu, another owner's chat | builder_builder_chat_9 | pane | BuilderChatTitle > SessionRowMenu | OUTSIDE: another owner's chat: Pin, Copy share link | BP-196 |
| R-builder-081 | Column header · menu, archived chat | builder_builder_chat_9 | pane | BuilderChatTitle > SessionRowMenu | OUTSIDE: archived chat | BP-197 |
| R-builder-082 | Column header · menu while the owner loads | builder_builder_chat_9 | pane | BuilderChatTitle > SessionRowMenu | OUTSIDE: session row not read yet: owner-only entries are skeletons | BP-975 |
| R-builder-083 | Column header · renaming | builder_builder_chat_9 | pane | BuilderChatTitle > InlineRenameInput | OUTSIDE: renaming; spinner while the save runs | BP-200 BP-201 BP-203 BP-976 |
| R-builder-084 | Toast · rename, archive or delete failed | builder_builder_chat_9 | pane | PaneToaster | OUTSIDE: rename, archive or delete failed; Retry | BP-202 BP-205 BP-206 BP-207 |
| R-builder-085 | Toast · share link | builder_builder_chat_9 | pane | PaneToaster | OUTSIDE: share link copied, not copied, no link | BP-204 |
| R-builder-086 | Delete chat · confirm | builder_builder_chat_9 | pane | SessionDeleteHost > PaneConfirmDialog | OUTSIDE: request set; words of the chat, "This chat" when unnamed | BP-208 BP-209 |
| R-builder-087 | Delete chat · deleting | builder_builder_chat_9 | pane | SessionDeleteHost > PaneConfirmDialog | OUTSIDE: onDelete pending: Delete busy, Cancel disabled | BP-977 |
| R-builder-088 | Not saved · builder config | builder_builder_chat_9 | pane | PaneToaster | builder config save failed; pinned, Retry | BP-210 BP-211 BP-212 |
| R-builder-089 | Not saved · retrying | builder_builder_chat_9 | pane | PaneToaster | save status=saving after Retry; Retry busy | BP-978 |

### Builder page, outside the pane · Sidebar and chat search

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-105 | Builder sidebar · chats by day | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: chats ready, grouped by day | BP-268 BP-269 BP-270 BP-271 BP-275 BP-276 BP-916 BP-U7 |
| R-builder-107 | Sidebar row · hover and touch | builder_builder_chat_10 | pane | SessionRowActions | OUTSIDE: row hover, focus, touch | BP-917 BP-918 |
| R-builder-108 | Sidebar row · actions menu, owner | builder_builder_chat_10 | pane | SessionRowActions menu | OUTSIDE: owner | BP-919 BP-920 BP-921 BP-922 |
| R-builder-109 | Sidebar row · actions menu, member | builder_builder_chat_10 | pane | SessionRowActions menu | OUTSIDE: member | BP-924 |
| R-builder-110 | Sidebar row · renaming | builder_builder_chat_10 | pane | SessionRowActions > InlineRenameInput | OUTSIDE: renaming | BP-923 |
| R-builder-111 | Builder sidebar · loading | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: chats pending; row skeletons. No Builder -> empty, not loading | BP-272 BP-971 |
| R-builder-112 | Builder sidebar · failed | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: chats failed or a later page failed; error row with Retry | BP-273 BP-973 |
| R-builder-113 | Builder sidebar · empty | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: chats=[] | BP-274 |
| R-builder-114 | Builder sidebar · next page loading | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: fetching the next page; skeleton rows at the end | BP-972 |
| R-builder-115 | Builder sidebar · collapsed | builder_builder_chat_10 | pane | builderSidebarScope | OUTSIDE: sidebar collapsed | BP-974 BP-277 |
| R-builder-116 | Search chats · open | builder_builder_chat_10 | pane | BuilderChatSearchWindow > CommandPalette | OUTSIDE: query="", chats ready | BP-278 BP-279 BP-283 BP-284 BP-285 BP-914 BP-915 BP-U5 |
| R-builder-117 | Search chats · searching | builder_builder_chat_10 | pane | BuilderChatSearchWindow > CommandPalette | OUTSIDE: debounce or request pending; skeleton | BP-280 BP-281 BP-913 |
| R-builder-118 | Search chats · no match and empty | builder_builder_chat_10 | pane | BuilderChatSearchWindow > CommandPalette | OUTSIDE: no match, or no chats at all (two texts) | BP-282 BP-912 |
| R-builder-119 | Search chats · failed | builder_builder_chat_10 | pane | BuilderChatSearchWindow > CommandPalette | OUTSIDE: failed (new branch); Retry | BP-911 BP-U4 |

### Builder page, outside the pane · Analytics view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-120 | Analytics · loaded | builder_builder_chat_10 | pane | BuilderAnalyticsScreen | OUTSIDE: Builder id ready; Agent filter locked | BP-287 BP-289 BP-290 |
| R-builder-121 | Analytics · loading | builder_builder_chat_10 | pane | BuilderAnalyticsScreen | OUTSIDE: Builder id pending; card skeletons | BP-286 |
| R-builder-122 | Analytics · failed | builder_builder_chat_10 | pane | BuilderAnalyticsScreen > ErrorBlock | OUTSIDE: failed, or no Builder; Retry | BP-288 |

### Builder pane · Agent pages: Builder right pane

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-056 | Agent page · Builder docked | builder_builder_pane_1 | pane | AgentPageBuilderHost > PaneShell > BuilderPanel | PaneLayout=docked regular | PF-180 PF-181 PF-182 PF-183 PF-185 PF-189 PF-202 PF-208 PF-906 PF-188 |
| R-frame-059 | Agent page · Builder docked (640 to 1023px) | builder_builder_pane_1 | pane | AgentPageBuilderHost > PaneShell | 640-1023px; docked | PF-203 PF-209 |
| R-frame-060 | Agent page · Builder full | builder_builder_pane_1 | pane | AgentPageBuilderHost > PaneShell | PaneLayout=page; full reset on close | PF-198 PF-199 PF-204 R-builder-004 BP-13 BP-50 BP-14 BP-983 |

### Builder pane · Builder page pane: open, hidden, full, phone, resize

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-063 | Builder page · pane on an agent tab | builder_builder_pane_1 | pane | BuilderPage > PaneBar, PaneTabStrip, AgentPane | active tab kind=agent, following=true | PF-212 PF-295 PF-299 PF-300 PF-245 PF-246 PF-262 PF-276 PF-228 PF-307 PF-305 |
| R-frame-103 | Agent tab · agent list failed | builder_builder_pane_1 | pane | AgentTabContent > Banner | agents failed and no cached rows; Retry | PF-297 |
| R-frame-070 | Builder page · Hide the side pane | builder_builder_pane_1 | pane | PaneBar hide button | tooltip "Hide the side pane" | PF-216 PF-217 |
| R-frame-071 | Builder page · full screen | builder_builder_pane_1 | pane | BuilderPage > PaneShell | layout.fullScreen=true | PF-218 PF-239 PF-250 PF-221 |
| R-frame-073 | Builder page · seam rest and hover | builder_builder_pane_1 | pane | SplitPane seam | rest, hover, focus | PF-229 PF-230 PF-231 PF-236 |
| R-frame-074 | Builder page · seam dragging | builder_builder_pane_2 | pane | SplitPane seam | dragging; min 360, max 2400, chat at least 320 | PF-232 PF-233 PF-234 PF-235 PF-241 |
| R-frame-075 | Builder page · requests open the pane | builder_builder_pane_2 | pane | BuilderPage | openTab request from a card, Manage, View session or an agent link; pane shows | PF-225 PF-242 PF-243 PF-326 PF-327 PF-328 PF-329 PF-330 PF-331 |

### Builder pane · Builder page pane bar controls

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-076 | Follow the builder · off | builder_builder_pane_2 | pane | PaneBar follow button | following=false; eye-slash | PF-247 PF-248 PF-249 |
| R-frame-077 | Follow the builder · on, tooltip | builder_builder_pane_2 | pane | PaneBar follow button | following=true; eye pressed, tooltip | PF-246 R-builder-103 BP-254 BP-256 BP-257 BP-258 BP-259 BP-262 BP-263 BP-264 BP-267 |
| R-frame-078 | Full screen alone on other tabs | builder_builder_pane_2 | pane | PaneBar full screen button | active tab kind is not agent; no menu | PF-251 |
| R-frame-079 | Split menu on Full screen | builder_builder_pane_2 | pane | PaneBar > HoverMenuIcon | fullScreen.menu, only with an agent tab active: Swap with the chat, Open in a new tab | PF-252 PF-253 PF-254 PF-255 PF-256 PF-257 R-builder-060 BP-151 BP-153 |

### Builder pane · Builder tab strip and tab button

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-081 | Tab strip · many tabs | builder_builder_pane_2 | pane | PaneTabStrip | many tabs; scroll with no edge fade (user decision), arrows | PF-263 PF-264 PF-259 PF-265 PF-266 |
| R-frame-083 | Tab button · states | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab | rest, hover, active, loading | PF-274 PF-275 PF-282 PF-272 |
| R-frame-104 | Tab button · keyboard focus | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab | focus-visible; arrows, Home, End, Delete | PF-277 |
| R-frame-105 | Tab button · touch | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab | touch; close always visible | PF-278 |
| R-frame-084 | Tab button · changed by the builder | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab badge | changed=true on a tab that is not active | PF-279 |
| R-frame-085 | Tab button · long name and fallback label | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab | long label; label fallback to the kind name | PF-280 PF-283 |
| R-frame-086 | Tab button · each kind | builder_builder_pane_2 | pane | PaneTabStrip > PaneTab mark | kind=agent, automation, tool, app, files, settings, configuration | PF-284 |
| R-frame-087 | Tab strip · closing tabs | builder_builder_pane_2 | pane | PaneTabStrip | onClose; the nearest tab gets the focus, the last one opens home | PF-267 PF-268 PF-269 PF-271 PF-908 |

### Builder pane · + menu and agent picker

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-088 | + button · hover and tooltip | builder_builder_pane_2 | pane | PaneAddMenu | closed; hover tooltip | PF-285 |
| R-frame-089 | + menu · open | builder_builder_pane_2 | pane | PaneAddMenu | open, view=menu | PF-286 PF-287 PF-291 PF-290 |
| R-frame-090 | + menu · agent picker | builder_builder_pane_2 | pane | PaneAddMenu > PaneSearchList | view="agents"; list={kind:"ready"} | PF-288 PF-289 PF-293 |
| R-frame-091 | Agent picker · loading | builder_builder_pane_3 | pane | PaneAddMenu > PaneSearchList | view="agents"; list={kind:"loading"} | PF-294 |
| R-frame-106 | Agent picker · no match | builder_builder_pane_3 | pane | PaneAddMenu > PaneSearchList | view="agents"; query with no match | PF-294 |
| R-frame-107 | Agent picker · no agents yet | builder_builder_pane_3 | pane | PaneAddMenu > PaneSearchList | view="agents"; agents=[]: emptyText | PF-294 |

### Builder pane · Builder page pane content containers

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-093 | Agent tab · configuration loading | builder_builder_pane_3 | pane | AgentPane > AgentConfigSkeleton | config pending | PF-308 |
| R-frame-094 | Agent tab · configuration failed | builder_builder_pane_3 | pane | AgentPane > Banner | config failed; Retry | PF-309 |
| R-frame-096 | Tool or app tab · not shown yet | builder_builder_pane_3 | pane | BuilderTabContent > EmptyBlock | tab kind=tool or app | PF-296 |

### Builder pane · Swap to agent and open in new tab

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-058 | Agent link in a panel chat | builder_builder_pane_3 | pane | BuilderChat | onOpenAgent -> swapToAgent (behavior; no new visual) | BP-149 BP-150 BP-155 BP-156 |
| R-builder-059 | Leave guard · unsaved form | builder_builder_pane_4 | pane | UnsavedChangesDialog | leave guard on swap, tab change or home open | BP-154 BP-227 BP-984 BP-260 |

### Builder pane · Pane home

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-090 | Pane home · with open items | builder_builder_pane_4 | pane | BuilderPaneHome > ListGroup, ListRow | tabs open, agents ready | BP-214 BP-215 BP-216 BP-218 BP-222 BP-223 BP-224 BP-225 BP-226 BP-U8 R-frame-065 PF-213 PF-261 PF-273 PF-260 PF-292 PF-219 PF-322 PF-318 PF-324 PF-227 PF-270 |
| R-builder-092 | Pane home · nothing open, no agents | builder_builder_pane_4 | pane | BuilderPaneHome > ListGroup, EmptyRow | tabs=[], agents=[] | BP-217 BP-221 R-frame-066 PF-317 PF-321 |
| R-builder-093 | Pane home · agents loading | builder_builder_pane_4 | pane | BuilderPaneHome > ListGroup | agents pending; row skeletons | BP-219 R-frame-067 PF-319 |
| R-builder-094 | Pane home · agents failed | builder_builder_pane_4 | pane | BuilderPaneHome > ListGroup, Banner | agents failed; Retry | BP-220 R-frame-102 PF-320 |
| R-frame-068 | Builder page · home row states, long list | builder_builder_pane_4 | pane | BuilderPaneHome > ListRow | hover, focus, long list scrolls | PF-323 PF-325 |

### Builder pane · Sessions pane tab

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-095 | Sessions tab · list | builder_builder_pane_4 | pane | PaneSessions > PaneSessionList > ListRow | sessions ready; current, running, blank session first | BP-230 BP-241 BP-245 BP-246 BP-247 BP-248 BP-249 BP-250 BP-251 BP-238 BP-239 BP-240 BP-236 BP-U2 BP-U3 R-frame-098 PF-311 |
| R-builder-097 | Agent tab · sections the builder changed | builder_builder_pane_4 | pane | AgentPane > ConfigPane > AgentTemplateSectionList > GroupLabel | changedSections through SectionMarksContext; info badge "Changed by the builder" until the section is opened or used | BP-228 BP-992 BP-252 BP-991 BP-265 |
| R-builder-098 | Sessions tab · session view | builder_builder_pane_5 | pane | AgentPane > PaneInnerView > PaneSessions | one session; crumb title={kind:"menu"} with PaneSessionMenuRows; action New session | BP-229 BP-231 BP-232 BP-233 BP-237 BP-253 R-frame-097 PF-310 PF-313 |
| R-builder-099 | Session switcher · open | builder_builder_pane_5 | pane | AgentPane > PaneInnerView > PaneSessionMenuRows | menu of the session crumb open; check on the current session, spinner on a running one | BP-234 BP-235 BP-927 BP-928 BP-993 |
| R-builder-100 | Sessions tab · loading | builder_builder_pane_5 | pane | PaneSessionList | sessions pending; row skeletons | BP-242 |
| R-builder-101 | Sessions tab · failed | builder_builder_pane_5 | pane | PaneSessionList > Banner | sessions failed and no rows; Retry. A blank or cached row hides it | BP-243 BP-925 BP-926 |
| R-builder-102 | Sessions tab · empty | builder_builder_pane_5 | pane | PaneSessionList > EmptyRow | sessions=[] | BP-244 |

### Builder pane · Save-follow behaviour

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-104 | Follow off · builder saved elsewhere | builder_builder_pane_5 | pane | PaneBar follow button; PaneTabStrip badge | following=false; changed agent tab gets the badge | BP-255 BP-261 BP-266 |

### Builder pane · Openers outside the pane

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-057 | Agent page · Ask button | builder_builder_pane_5 | pane | AskBuilderButton | OUTSIDE (opener): pressed=false, hover, focus; hidden with no builder host | PF-186 PF-187 R-builder-001 BP-1 BP-3 BP-4 |
| R-frame-058 | Agent page · Ask pressed | builder_builder_pane_5 | pane | AskBuilderButton | OUTSIDE (opener): pressed=true | PF-186 R-builder-123 BP-2 |
| R-frame-069 | Builder page · pane hidden, Open items | builder_builder_pane_5 | pane | BuilderPage chat header | OUTSIDE (opener): layout.hidden=true, "Open items" button | PF-211 PF-214 PF-215 PF-217 PF-220 PF-237 PF-224 |

### Settings · Settings tab root

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-094 | Settings tab · root | builder_settings_1 | pane | SettingsTabRoot > ListGroup, ListRow | Mark and title only; no value or badge | CF-3800 CF-3801 CF-3805 CF-6043 R-c4-096 CF-3810 CF-3811 CF-3812 CF-3841 |
| R-c4-095 | Settings tab · row hover and focus | builder_settings_1 | pane | SettingsTabRoot > ListRow | hover, focus | CF-3802 CF-3803 CF-3804 |
| R-c4-097 | Settings tab · opened by a request | builder_settings_1 | pane | SettingsTabContent > ViewStackHost | request=providers or add provider; opens that view | CF-3806 CF-3807 CF-3808 CF-3809 |

### Settings · View stack chrome around the provider views

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-098 | Header · depth 1 and depth 2 | builder_settings_1 | pane | PaneViewChrome > PaneViewHeader | depth 1 and depth 2 crumbs | CF-3813 CF-3814 CF-3817 CF-3819 |
| R-c4-099 | Header · catalog crumb | builder_settings_1 | pane | PaneViewChrome > PaneViewHeader | providerAddView; crumb Model providers > Add a provider | CF-3815 |
| R-c4-102 | Footer · instant views have none | builder_settings_1 | pane | PaneViewChrome | apply=immediate, actionRow=false; no footer | CF-3821 CF-3996 CF-6016 |
| R-c4-103 | Footer · connection form, Save off | builder_settings_1 | pane | PaneViewChrome > PaneFooter | form.valid=false; Save disabled with invalidReason tooltip | CF-3822 CF-3824 CF-3825 |
| R-c4-104 | Footer · saving | builder_settings_2 | pane | PaneViewChrome > PaneFooter > LoadingButton | saving=true | CF-3826 CF-3827 CF-3831 |
| R-c4-105 | Footer · save failed | builder_settings_2 | pane | PaneViewChrome; PaneToaster | save resolved false; pinned toast with Retry, form stays | CF-3828 CF-3829 CF-3941 CF-6039 |
| R-c4-107 | Unsaved changes dialog | builder_settings_2 | pane | UnsavedChangesDialog | dirty, canSave=true | CF-3832 CF-3835 CF-3837 CF-3838 CF-3839 CF-3849 |
| R-c4-108 | Unsaved changes dialog · Save not possible | builder_settings_2 | pane | UnsavedChangesDialog > Banner | dirty, canSave=false; reason from invalidReason | CF-3833 CF-6032 |
| R-c4-109 | Unsaved changes dialog · save failed | builder_settings_2 | pane | UnsavedChangesDialog | saveFailed=true | CF-3834 |
| R-c4-112 | Lazy view loading | builder_settings_2 | pane | PaneViewChrome | view chunk pending; form skeleton | CF-3846 |

### Settings · Model providers list

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-113 | Model providers · list | builder_settings_2 | pane | ProviderListBody > ListGroup, ListRow | built-in, subscriptions, API keys; badge "Needs sign-in"; masked key | CF-3855 CF-3857 CF-3858 CF-3859 CF-3860 CF-3861 CF-3863 CF-3866 CF-3867 CF-3870 CF-3874 CF-3875 CF-3876 CF-3862 CF-6040 R-c4-106 CF-3830 CF-3878 R-c4-111 CF-3840 CF-3843 CF-3844 CF-3845 CF-3848 |
| R-c4-114 | Model providers · loading | builder_settings_2 | pane | ProviderListBody | vault pending; row skeletons | CF-3850 |
| R-c4-115 | Model providers · could not load | builder_settings_2 | pane | ProviderListBody > Banner | vault failed, no cache; Retry | CF-3851 CF-6045 |
| R-c4-116 | Model providers · retrying | builder_settings_3 | pane | ProviderListBody > Banner | vault refetch runs; Retry busy | CF-3852 |
| R-c4-118 | Model providers · nothing set up | builder_settings_3 | pane | ProviderListBody > EmptyBlock | no built-in, no subscription, no key | CF-3854 |
| R-c4-119 | Model providers · many rows | builder_settings_3 | pane | ProviderListBody | many rows; body scrolls | CF-3865 |
| R-c4-120 | Model providers · add button hover | builder_settings_3 | pane | PaneViewHeader action "+ Add provider" | hover, focus | CF-3872 CF-3873 |
| R-c4-121 | Model providers · row hover | builder_settings_3 | pane | ProviderListBody > ListRow | hover; the whole row opens | CF-3877 |

### Settings · Add a provider catalog

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-124 | Catalog · loaded | builder_settings_3 | pane | ProviderCatalogBody > ListGroup, ListRow | connections ready; Connected, Subscriptions, API keys, Cloud platforms | CF-3880 CF-3883 CF-3884 CF-3885 CF-3886 CF-3888 CF-3890 CF-3891 CF-3892 CF-3894 CF-3896 CF-3897 CF-3902 |
| R-c4-125 | Catalog · loading | builder_settings_3 | pane | ProviderCatalogBody | chunk or vault pending; row skeletons | CF-3879 CF-3847 |
| R-c4-126 | Catalog · could not load connections | builder_settings_4 | pane | ProviderCatalogBody > Banner | connections failed; catalog stays usable | CF-3881 |
| R-c4-127 | Catalog · new project | builder_settings_4 | pane | ProviderCatalogBody | no connections; no Connected group | CF-3882 CF-3887 CF-3889 |
| R-c4-128 | Catalog · search with matches | builder_settings_4 | pane | ProviderCatalogBody > GroupLabel > SearchInput | query with matches; empty groups drop | CF-3903 CF-3904 CF-3905 CF-3908 |
| R-c4-129 | Catalog · no match | builder_settings_4 | pane | ProviderCatalogBody > EmptyBlock | query with no match; Clear search | CF-3906 CF-3907 |
| R-c4-131 | Catalog · pick flow | builder_settings_4 | pane | ProviderCatalogBody | pick -> nav.replace(providerConnectionView or subscription view) | CF-3898 CF-3899 CF-3900 CF-3901 |

### Settings · Connection form · shared parts

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-133 | OpenAI · new, idle | builder_settings_4 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=openai, new, keyCheck=idle | CF-3910 CF-3913 CF-3914 CF-3916 CF-3917 CF-3918 CF-3935 CF-3936 CF-3950 CF-3952 CF-3934 |
| R-c4-134 | OpenAI · checking | builder_settings_4 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=checking; Stop | CF-3919 CF-3920 CF-3921 CF-3922 CF-3933 CF-6046 |
| R-c4-135 | OpenAI · stopped | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=stopped; Check again | CF-3923 CF-3924 |
| R-c4-136 | OpenAI · key works | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=works; recommended models checked | CF-3925 CF-3937 CF-3965 CF-3940 |
| R-c4-137 | Key saved untested | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=unproven; Save enabled | CF-3926 CF-3929 |
| R-c4-138 | OpenAI · key rejected | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=rejected; Save disabled | CF-3927 CF-3928 |
| R-c4-140 | OpenAI · check could not finish | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | keyCheck=timeout or unreachable | CF-3930 CF-3931 CF-3932 CF-3960 |
| R-c4-141 | Show and hide a secret | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard > SecretField | visible=true or false | CF-3915 |
| R-c4-142 | Saved connection · edit | builder_settings_5 | pane | ProviderConnectionViewBody > ProviderConnectionCard | connectionId set; stored key masked, name filled | CF-3943 CF-3945 CF-3947 CF-3948 CF-3912 CF-3911 |
| R-c4-143 | Saved connection · other secrets and re-check | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | connectionId set, other secret fields; a field change starts the check again | CF-3944 CF-3946 CF-3949 |
| R-c4-144 | Save gate · no model checked | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | 0 models checked; invalidReason="Check at least one model." | CF-3938 CF-3939 CF-3942 |

### Settings · Connection form · kind variants

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-145 | Azure OpenAI | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=azure | CF-3953 CF-3961 CF-3962 |
| R-c4-146 | AWS Bedrock | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=bedrock | CF-3954 |
| R-c4-147 | Google Vertex AI | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=vertex | CF-3955 |
| R-c4-148 | OpenAI-compatible endpoint | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=custom; protocol control | CF-3956 CF-3957 |
| R-c4-149 | OpenAI-compatible · endpoint notes | builder_settings_6 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=custom; endpoint notes per check result | CF-3958 CF-3959 CF-3967 CF-3971 |
| R-c4-150 | Legacy SageMaker connection | builder_settings_7 | pane | ProviderConnectionViewBody > ProviderConnectionCard | kind=sagemaker (legacy, read of an old record) | CF-3963 |

### Settings · Active models section

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-152 | Active models · search and add | builder_settings_7 | pane | ActiveModelsSection | query; add row for an unknown id, Enter adds | CF-3964 CF-3966 CF-3968 CF-3969 CF-3970 CF-3972 |
| R-c4-153 | Active models · rows | builder_settings_7 | pane | ActiveModelsSection > ListGroup, ListRow | checked, unchecked, hover, custom id | CF-3973 CF-3974 CF-3975 |
| R-c4-154 | Active models · long list | builder_settings_7 | pane | ActiveModelsSection | more rows than 320px; scroll with edge fade | CF-3976 CF-3977 CF-3978 |
| R-c4-155 | Active models · list line states | builder_settings_7 | pane | ActiveModelsSection | list status=updating, failed, updated | CF-3979 CF-3980 CF-3981 |

### Settings · Harnesses section

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-156 | Harnesses · none checked | builder_settings_7 | pane | HarnessesSection > ListGroup, ListRow | none checked | CF-3982 CF-3983 CF-3984 CF-3985 CF-3986 CF-6041 |
| R-c4-157 | Harnesses · rows | builder_settings_8 | pane | HarnessesSection > ListGroup, ListRow | checked; unsupported row disabled with tooltip | CF-3987 CF-3988 CF-3989 CF-3990 CF-3991 |

### Settings · Agenta built-in models

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-158 | Agenta · built-in models | builder_settings_8 | pane | BuiltinModelsViewBody > InputAffix, ModelRows, HarnessesSection | models ready; lockedReason on all rows | CF-3992 CF-3993 CF-3995 CF-3997 |
| R-c4-159 | Agenta · no models | builder_settings_8 | pane | BuiltinModelsViewBody > EmptyRow | models=[] | CF-3994 |

### Settings · ChatGPT sign-in view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-160 | ChatGPT · idle | builder_settings_8 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard | state={phase:"idle",lost:false} | CF-3998 CF-6013 |
| R-c4-161 | ChatGPT · starting | builder_settings_8 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard | state={phase:"busy"}: skeleton of the code box in place of the button | CF-3999 |
| R-c4-162 | ChatGPT · waiting for sign-in | builder_settings_8 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard | state={phase:"waiting",copied:false}; code, Copy, countdown, footer Cancel | CF-6001 CF-6002 CF-6017 CF-6014 |
| R-c4-164 | ChatGPT · after Copy | builder_settings_8 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard | state={phase:"waiting",copied:true} | CF-6003 CF-6004 |
| R-c4-165 | ChatGPT · connected | builder_settings_9 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard | state={phase:"connected"}; badge, Sign in again | CF-6005 CF-6006 |
| R-c4-166 | ChatGPT · lost track | builder_settings_9 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard > Banner | state={phase:"idle",lost:true}; tone warning | CF-6007 |
| R-c4-167 | ChatGPT · sign-in errors | builder_settings_9 | pane | SubscriptionSignInViewBody > SubscriptionSignInCard > Banner | error set (could not start, no code, timed out, expired, declined, other); tone destructive, Retry | CF-6008 CF-6009 CF-6010 CF-6011 CF-6012 |
| R-c4-168 | ChatGPT · cancelled first sign-in | builder_settings_9 | pane | ProviderListBody > ListRow; ProviderCatalogBody > ListRow | first sign-in left unfinished: list badge Needs sign-in, catalog offers it again | CF-6015 |

### Settings · Claude token view

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-169 | Claude · not connected | builder_settings_9 | pane | SubscriptionTokenViewBody > SubscriptionTokenSteps | token.ready=false; footer Cancel, Connect | CF-6018 CF-6019 CF-6020 CF-6021 CF-6024 |
| R-c4-170 | Claude · copied command | builder_settings_9 | pane | SubscriptionTokenSteps | copied=true | CF-6019 |
| R-c4-171 | Claude · not a setup token | builder_settings_9 | pane | SubscriptionTokenSteps | token has the wrong prefix; field error | CF-6022 |
| R-c4-172 | Claude · setup token pasted | builder_settings_9 | pane | SubscriptionTokenSteps | token valid; Connect enabled | CF-6023 |
| R-c4-173 | Claude · checking | builder_settings_9 | pane | SubscriptionTokenSteps; PaneFooter | status=checking; "Checking" busy | CF-6025 CF-6026 |
| R-c4-174 | Claude · token refused | builder_settings_10 | pane | SubscriptionTokenSteps | status=refused or could not check; field error | CF-6027 CF-6028 CF-6029 CF-6033 |
| R-c4-176 | Claude · connected | builder_settings_10 | pane | SubscriptionTokenViewBody > ItemHero, Button | token.connected=true: badge Connected, Replace token; no footer | CF-6030 |
| R-c4-177 | Claude · replacing the token | builder_settings_10 | pane | SubscriptionTokenViewBody > SubscriptionTokenSteps | token.ready=true, token.replacing=true: badge Connected stays; Cancel closes the steps | CF-6031 |
| R-c4-178 | Claude · refused first token | builder_settings_10 | pane | SubscriptionTokenViewBody > SubscriptionTokenSteps; ProviderListBody > ListRow | token.error under the field, connection created; the list row stays with the badge Needs sign-in | CF-6034 |

### Builder pane · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-061 | Agent page · Builder on a phone | builder_sm_1 | compact window | AgentPageBuilderHost > PaneShell > BuilderPanel | PaneLayout=phone | PF-205 PF-184 PF-905 |
| R-frame-072 | Configuration · phone · save failed | builder_sm_1 | compact window | ConfigurationContent; PaneToaster | PaneLayout=phone; save failed. Agent tab area draws the body | PF-222 PF-223 PF-244 PF-910 |

### Builder pane · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-frame-082 | Tab strip · narrow pane | builder_sm_1 | narrow pane | PaneTabStrip | PaneLayout narrow | PF-264 |

### Builder chat · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-006 | Phone · builder chat | builder_sm_1 | compact window | BuilderPanel > BuilderHeader > PhoneScreenHeader | PaneLayout=phone, linked chat | BP-12 BP-8 BP-55 BP-57 BP-51 BP-982 |
| R-builder-016 | Phone · new chat | builder_sm_1 | compact window | BuilderPanel > BuilderChat | PaneLayout=phone, new chat | BP-34 BP-35 BP-89 |
| R-builder-043 | Phone · chat history | builder_sm_1 | compact window | ChatHistory > PhoneScreenHeader | PaneLayout=phone, view=history; system Back returns to the chat | BP-56 BP-93 BP-106 |
| R-builder-047 | Phone · context chip with remove button | builder_sm_1 | compact window | ContextChip > ComposerChip | touch=true; trailing remove, no caret | BP-115 BP-122 |
| R-builder-055 | Phone · context picker | builder_sm_1 | compact window | ContextPicker > PaneSearchMenu > MenuSheet | PaneLayout=phone; bottom sheet | BP-132 |

### Builder chat · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-020 | Narrow pane · long title | builder_sm_2 | narrow pane | BuilderHeader | PaneLayout narrow; long title truncates, "+" is icon only | BP-42 BP-81 |

### Settings · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-101 | Phone · view chrome | builder_sm_2 | compact window | PaneViewChrome | PaneLayout=phone; back title, full-width footer | CF-3820 CF-3823 CF-3842 CF-3951 |
| R-c4-122 | Model providers · phone | builder_sm_2 | compact window | ProviderListBody | PaneLayout=phone; same group order, pinned add button | CF-3868 CF-3869 CF-3871 |

### Settings · narrow pane (320px)

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-c4-100 | Header · long names and lazy title | builder_sm_2 | narrow pane | PaneViewChrome > PaneViewHeader | PaneLayout narrow; long crumb truncates, title loads late | CF-3816 CF-3818 |
| R-c4-110 | Unsaved changes dialog · narrow pane | builder_sm_2 | narrow pane | UnsavedChangesDialog | PaneLayout narrow; centered dialog, buttons on one line | CF-3836 |
| R-c4-117 | Model providers · refetch failed with cache | builder_sm_2 | narrow pane | ProviderListBody | PaneLayout narrow; refetch failed with cache, rows stay | CF-3853 CF-3856 CF-3864 |
| R-c4-130 | Catalog · narrow, focus, scroll | builder_sm_2 | narrow pane | ProviderCatalogBody | PaneLayout narrow; focus, scroll | CF-3893 CF-3895 CF-3909 CF-6042 |
| R-c4-151 | Connection form · narrow pane | builder_sm_3 | narrow pane | ProviderConnectionViewBody > ProviderConnectionCard | PaneLayout narrow, kind=custom; fields stack | CF-3956 |

### Builder page, outside the pane · phone

| State | Name | Board | Size | Component | Props or state | Coverage |
|---|---|---|---|---|---|---|
| R-builder-077 | Phone · More ideas | builder_sm_3 | compact window | MoreIdeasDialog | OUTSIDE: phone; bottom sheet | BP-188 |
| R-builder-124 | Phone · save failed toast | builder_sm_3 | compact window | PaneToaster | PaneLayout=phone; config save failed, pinned | BP-212 |

## Channels

| State | Title | Board | Host | Component | Coverage |
|---|---|---|---|---|---|
| R-c6-001 | Channels tab · Playground | confichannels_1 | pane | ChannelList | CF-5002 CF-5003 CF-5006 CF-5019 CF-5024 CF-5037 CF-5034 CF-5048 CF-5058 CF-5059 CF-5061 |
| R-c6-002 | Channels tab · Builder | confichannels_1 | pane | ChannelList | CF-5018 CF-5023 |
| R-c6-003 | Channels tab · first code load | confichannels_1 | pane | ChannelList | CF-5001 |
| R-c6-004 | Channels tab · narrow pane | channels_sm_1 | narrow pane | ChannelList | CF-5007 |
| R-c6-005 | Open channel view · first level | confichannels_1 | pane | ChannelManagePanel > manage/ | CF-5008 CF-5010 CF-5011 CF-5016 CF-5017 CF-5012 CF-5015 CF-5021 |
| R-c6-006 | Open channel view · second level | confichannels_1 | pane | AgentEmbedPanel | CF-5009 CF-5369 |
| R-c6-007 | Open channel view · Escape with a menu open | confichannels_1 | pane | ChannelManagePanel > manage/ | CF-5013 CF-5014 |
| R-c6-008 | Leaving connect · late install appears | confichannels_1 | pane | ChannelList | CF-5022 CF-5062 CF-5063 |
| R-c6-009 | Viewer opens Channels | confichannels_1 | pane | ChannelList | CF-5485 |
| R-c6-010 | Channels list · first load | confichannels_1 | pane | ChannelList | CF-5026 CF-5027 CF-5028 |
| R-c6-011 | Channels list · load error | confichannels_1 | pane | ChannelList | CF-5029 CF-5031 CF-5033 |
| R-c6-012 | Channels list · retrying | confichannels_1 | pane | ChannelList | CF-5030 CF-5032 |
| R-c6-013 | Channels list · read again failed with old data | confichannels_1 | pane | ChannelList | CF-9524 CF-9525 |
| R-c6-014 | Channels list · connected and to add | confichannels_1 | pane | ChannelList | CF-5035 CF-5038 CF-5039 CF-5040 CF-5041 |
| R-c6-015 | Channels list · every platform connected | confichannels_1 | pane | ChannelList | CF-5036 |
| R-c6-016 | Channels list · needs attention | confichannels_2 | pane | ChannelList | CF-5042 CF-5043 CF-5044 CF-5047 CF-5060 CF-5072 CF-5073 |
| R-c6-017 | Channels list · attention, narrow pane | channels_sm_1 | narrow pane | ChannelList | CF-5045 CF-5486 CF-5487 |
| R-c6-018 | Channels list · connection off | confichannels_2 | pane | ChannelList | CF-5046 |
| R-c6-019 | Add row · hover and focus | confichannels_2 | pane | ChannelList | CF-5050 CF-5051 CF-5052 CF-5053 |
| R-c6-020 | Add rows · special states | confichannels_2 | pane | ChannelList | CF-5054 CF-5055 CF-5056 CF-5057 CF-5076 |
| R-c6-021 | Add rows · rest | confichannels_2 | pane | ChannelList | CF-5049 |
| R-c6-023 | Phone · Configuration tabs without Channels | channels_sm_1 | compact window | ChannelList | CF-5004 CF-5005 CF-5402 |
| R-c6-024 | Phone · Channels page list | channels_sm_1 | compact window | ChannelList | CF-5064 CF-5065 CF-5066 CF-5070 CF-5075 CF-5077 CF-5078 CF-5074 |
| R-c6-025 | Phone · load error | channels_sm_1 | compact window | ChannelList | CF-5067 CF-5068 CF-5069 |
| R-c6-026 | Phone · needs attention row | channels_sm_1 | compact window | ChannelList | CF-5071 |
| R-c6-027 | Phone · open channel view | channels_sm_1 | compact window | ChannelManagePanel > manage/ | CF-5079 CF-5080 CF-5081 CF-5082 CF-5083 CF-5496 |
| R-c6-028 | Builder pane at phone width | channels_sm_1 | compact window | ChannelList | CF-5020 CF-5495 |
| R-c6-029 | Phone · disconnect sheet | channels_sm_1 | compact window | ChannelManagePanel > manage/ | - |
| R-c6-030 | Channels page | confichannels_2 | pane | ChannelList | CF-5085 CF-5086 CF-5025 |
| R-c6-031 | Channels page · loading | confichannels_2 | pane | ChannelList | CF-5084 |
| R-c6-032 | Channels page · open view | confichannels_2 | pane | ChannelList | CF-5087 CF-5088 CF-5089 CF-5090 CF-5091 CF-5092 CF-5093 |
| R-c6-033 | Connect view · code loading | confichannels_2 | pane | ChannelConnectSkeleton | CF-5094 CF-5095 |
| R-c6-034 | Manage view · code loading | confichannels_2 | pane | ChannelManageSkeleton | CF-5096 |
| R-c6-035 | View code failed to load | confichannels_2 | pane | useChannelPanel | CF-5097 CF-5098 CF-5491 |
| R-c6-036 | Manage view · connection gone | confichannels_2 | pane | useChannelPanel | CF-5099 |
| R-c6-037 | Rows open the right view | confichannels_2 | pane | channelRoutes | CF-5100 CF-5101 CF-5102 CF-5103 CF-5104 CF-5105 CF-5107 |
| R-c6-038 | Action with no connection id | confichannels_2 | pane | ChannelManagePanel | CF-5106 CF-5489 |
| R-c6-039 | Slack · workspaces list | confichannels_2 | pane | ChannelConnectionList | CF-5108 CF-5109 CF-5110 CF-5113 CF-5114 CF-5115 |
| R-c6-040 | Bots list · revoked and disabled rows | confichannels_2 | pane | ChannelConnectionList | CF-5111 CF-5112 |
| R-c6-041 | Numbers list · empty | confichannels_3 | pane | ChannelConnectionList | CF-5116 |
| R-c6-042 | Connect · method choice | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5117 CF-5118 CF-5119 CF-5120 CF-5121 CF-5123 CF-5124 CF-5128 |
| R-c6-043 | Connect · method disabled | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5122 CF-5186 |
| R-c6-044 | Connect · method switch motion | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5125 CF-5127 |
| R-c6-045 | Connect · error | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5126 |
| R-c6-046 | Connect · setup loading | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5129 CF-5130 CF-5131 |
| R-c6-047 | Setup field · states | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5132 CF-5133 CF-5134 CF-5135 CF-5136 |
| R-c6-048 | Connect · pending and rejected | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5137 CF-5138 |
| R-c6-049 | Numbered steps | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5139 CF-5140 |
| R-c6-051 | Slack · waiting for the install | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5142 CF-5143 |
| R-c6-052 | Slack · install cancelled or found | confichannels_3 | pane | ChannelConnectFlow > connect/ | CF-5144 CF-5149 CF-5141 |
| R-c6-053 | Slack · install errors | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5145 CF-5146 CF-5147 CF-5148 |
| R-c6-054 | Slack · own app, choose | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5150 |
| R-c6-055 | Slack · name step | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5151 CF-5152 CF-5153 CF-5154 CF-5155 CF-5157 |
| R-c6-056 | Slack · name at limit and preparing | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5156 CF-5158 |
| R-c6-057 | Slack · manifest failed | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5159 |
| R-c6-058 | Slack · manifest guide | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5160 CF-5162 CF-5164 CF-5168 |
| R-c6-059 | Slack · no manifest, copy refused | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5161 CF-5163 |
| R-c6-060 | Slack · credentials step | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5165 CF-5166 CF-5167 |
| R-c6-061 | Telegram · get link | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5169 |
| R-c6-062 | Telegram · preparing link | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5170 CF-5184 |
| R-c6-063 | Telegram · QR shown | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5171 CF-5172 CF-5173 CF-5174 CF-5178 |
| R-c6-064 | Telegram · link copied and downloaded | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5175 CF-5176 CF-5177 |
| R-c6-065 | Telegram · waiting in Telegram | confichannels_4 | pane | ChannelConnectFlow > connect/ | CF-5179 CF-5183 |
| R-c6-066 | Telegram · linked | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5180 |
| R-c6-067 | Telegram · link expired | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5181 CF-5490 |
| R-c6-068 | Telegram · hosted bot unavailable | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5182 |
| R-c6-070 | Telegram · own bot | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5187 |
| R-c6-071 | WhatsApp · connect | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5188 |
| R-c6-072 | Setup failed · try again | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5189 CF-5197 CF-5203 |
| R-c6-073 | WhatsApp · connected, one step left | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5190 CF-5192 CF-5195 |
| R-c6-074 | Copy field · copied and refused | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5193 CF-5194 |
| R-c6-075 | WhatsApp · connected without webhook values | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5191 |
| R-c6-076 | Discord · connect | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5196 CF-5198 |
| R-c6-077 | Discord · connected, add to a server | confichannels_5 | pane | ChannelConnectFlow > connect/ | CF-5199 CF-5200 CF-5201 |
| R-c6-078 | Teams · connect | confichannels_6 | pane | ChannelConnectFlow > connect/ | CF-5202 |
| R-c6-079 | Teams · connected, two steps left | confichannels_6 | pane | ChannelConnectFlow > connect/ | CF-5204 CF-5205 |
| R-c6-080 | Teams app · download states | confichannels_6 | pane | ChannelConnectFlow > connect/ | CF-5206 CF-5207 CF-5208 |
| R-c6-081 | Manage · live | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5209 CF-5210 CF-5211 CF-5212 |
| R-c6-083 | Manage · Telegram with a handle | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5213 |
| R-c6-084 | Manage · answering as another agent | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5214 CF-5216 CF-5217 CF-5222 |
| R-c6-085 | Manage · answers as no agent | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5215 |
| R-c6-086 | Manage · moving and move failed | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5218 CF-5219 |
| R-c6-087 | Manage · move done or own bot | confichannels_6 | pane | ChannelManagePanel > manage/ | CF-5220 CF-5221 |
| R-c6-088 | Manage · Slack app uninstalled | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5223 CF-5226 CF-5227 |
| R-c6-089 | Manage · token revoked | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5224 CF-5225 CF-5229 |
| R-c6-090 | Manage · token form | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5228 CF-5232 CF-5233 CF-5237 |
| R-c6-091 | Token form · loading and fallback | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5230 CF-5231 |
| R-c6-092 | Token form · saving and rejected | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5234 CF-5235 |
| R-c6-093 | Token saved | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5236 |
| R-c6-094 | Manage · binding off | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5238 CF-5239 CF-5240 CF-5241 |
| R-c6-095 | Answers in · switches | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5242 CF-5247 CF-5249 |
| R-c6-096 | Answers in · WhatsApp | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5243 |
| R-c6-097 | Answers in · loading and read failed | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5244 CF-5245 |
| R-c6-098 | Answers in · saving and failed | confichannels_7 | pane | ChannelManagePanel > manage/ | CF-5246 CF-5248 |
| R-c6-099 | Places · list | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5250 CF-5253 CF-5254 CF-5257 CF-9625 |
| R-c6-100 | Places · off, loading, error, discovery | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5251 CF-5252 CF-5255 CF-5256 |
| R-c6-101 | Places · empty | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5258 |
| R-c6-102 | Places · Discord invite | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5259 CF-5260 CF-5261 |
| R-c6-103 | Slack channel picker · open | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5262 CF-5263 CF-5269 CF-5270 CF-5271 CF-5272 CF-5273 |
| R-c6-104 | Slack channel picker · loading, empty, no match | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5264 CF-5265 CF-5267 CF-5268 |
| R-c6-105 | Slack channel picker · adding and failures | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5266 CF-5274 CF-5275 CF-5276 |
| R-c6-107 | Who can message it · everyone | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5277 CF-5280 CF-5281 |
| R-c6-108 | Who can message it · loading and read failed | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5278 CF-5279 |
| R-c6-109 | Specific people · nobody yet | confichannels_8 | pane | ChannelManagePanel > manage/ | CF-5282 |
| R-c6-110 | Specific people · restricted list | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5283 CF-5310 CF-5311 CF-5312 CF-5287 |
| R-c6-111 | Who can message it · saving and failed | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5284 CF-5285 CF-5286 |
| R-c6-112 | Slack people search · results | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5288 CF-5289 CF-5291 CF-5292 CF-5294 CF-5295 CF-5304 CF-5305 |
| R-c6-113 | Slack people search · searching and empty | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5290 CF-5293 CF-5296 CF-5301 |
| R-c6-114 | Slack people search · errors and directory | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5297 CF-5298 CF-5299 CF-5300 CF-5302 |
| R-c6-115 | Slack people search · by email | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5303 |
| R-c6-116 | Telegram people · add by id | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5306 CF-5307 CF-5308 CF-5309 |
| R-c6-118 | Advanced · collapsed | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5313 CF-5335 CF-5338 |
| R-c6-119 | Advanced · open | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5314 CF-5317 CF-5318 CF-5326 |
| R-c6-120 | Advanced · loading and read failed | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5315 CF-5316 |
| R-c6-121 | Advanced · only these channels | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5319 CF-5320 CF-5321 CF-5322 CF-5323 CF-5324 |
| R-c6-122 | Advanced · save failed | confichannels_9 | pane | ChannelManagePanel > manage/ | CF-5325 |
| R-c6-123 | Channels it answers in | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5327 CF-5328 CF-5329 CF-5330 CF-5331 CF-5334 |
| R-c6-124 | Channels it answers in · disabled and failed | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5332 CF-5333 |
| R-c6-125 | Manage · Teams app and WhatsApp webhook sections | confichannels_10 | pane | ChannelConnectFlow > connect/ | CF-5336 CF-5337 |
| R-c6-126 | Disconnect · confirm | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5339 CF-5340 |
| R-c6-127 | Disconnect · pending link | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5341 CF-5488 |
| R-c6-128 | Disconnect · in progress | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5342 CF-5347 |
| R-c6-129 | Disconnect · failed | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5343 CF-5344 |
| R-c6-130 | Disconnected | confichannels_10 | pane | ChannelManagePanel > manage/ | CF-5345 CF-5346 |
| R-c6-132 | Manage · narrow pane | channels_sm_1 | narrow pane | ChannelManagePanel > manage/ | - |
| R-c6-133 | API view | confichannels_10 | pane | AgentApiPanel | CF-5348 CF-5351 CF-5356 CF-5357 CF-5358 CF-5360 |
| R-c6-134 | API view · endpoint copied, long URL | confichannels_10 | pane | AgentApiPanel | CF-5349 CF-5350 CF-5359 |
| R-c6-135 | API view · creating a key | confichannels_10 | pane | AgentApiPanel | CF-5352 |
| R-c6-136 | API view · key created and shown | confichannels_10 | pane | AgentApiPanel | CF-5353 CF-9006 CF-9007 CF-9627 |
| R-c6-137 | API view · key errors | confichannels_11 | pane | AgentApiPanel | CF-5354 CF-5355 |
| R-c6-138 | API view · key lost on leave | confichannels_11 | pane | AgentApiPanel | CF-9626 |
| R-c6-140 | API view · phone | channels_sm_2 | compact window | AgentApiPanel | - |
| R-c6-141 | Embed list | confichannels_11 | pane | AgentEmbedPanel | CF-5364 CF-5365 |
| R-c6-142 | Embed list · loading and error | confichannels_11 | pane | AgentEmbedPanel | CF-5361 CF-5362 |
| R-c6-143 | Embed list · empty | confichannels_11 | pane | AgentEmbedPanel | CF-5363 |
| R-c6-144 | Embed list · creating and failed | confichannels_11 | pane | AgentEmbedPanel | CF-5366 CF-5367 |
| R-c6-145 | Embed list · cached after failed read, empty origins | confichannels_11 | pane | AgentEmbedPanel | CF-9008 CF-9009 |
| R-c6-146 | Embed gone | confichannels_11 | pane | AgentEmbedPanel | CF-5368 |
| R-c6-147 | Embed settings · form | confichannels_11 | pane | AgentEmbedPanel | CF-5370 CF-5371 CF-5372 CF-5377 CF-5378 CF-5388 |
| R-c6-148 | Embed settings · snippet loading and failed | confichannels_11 | pane | AgentEmbedPanel | CF-5375 CF-5376 |
| R-c6-149 | Embed settings · domains | confichannels_11 | pane | AgentEmbedPanel | CF-5373 CF-5379 CF-5380 CF-5374 |
| R-c6-150 | Embed settings · appearance | confichannels_11 | pane | AgentEmbedPanel | CF-5381 CF-5383 CF-5385 CF-5386 CF-5384 CF-9628 |
| R-c6-151 | Embed settings · preview | confichannels_12 | pane | AgentEmbedPanel | CF-5387 CF-5382 |
| R-c6-152 | Embed settings · save failed | confichannels_12 | pane | AgentEmbedPanel | CF-5389 CF-5390 CF-5391 CF-5392 |
| R-c6-153 | Embed · archive confirm | confichannels_12 | pane | AgentEmbedPanel | CF-5393 CF-5394 |
| R-c6-154 | Embed · archived or archive failed | confichannels_12 | pane | AgentEmbedPanel | CF-5395 CF-5396 |
| R-c6-155 | Embed · back with unsaved edits | confichannels_12 | pane | AgentEmbedPanel | CF-5397 CF-5494 |
