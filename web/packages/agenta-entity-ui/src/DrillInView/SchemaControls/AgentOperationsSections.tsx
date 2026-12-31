/**
 * AgentOperationsSections
 *
 * The agent playground's operational panel regions — Triggers and Files — rendered as SIBLING
 * sections of the Configuration section, not inside it. Each region carries the same sticky
 * header bar as the panel's "Configuration" header (PlaygroundVariantConfigHeader), so the panel
 * reads as three vertically stacked sections and scrolling swaps the pinned header per region.
 * Operational state never enters the draftable/committable agent config — that's why these live
 * outside {@link AgentTemplateControl}.
 *
 * Naming: "Files", not "Storage"/"mounts" — a mount is the MECHANISM (geesefs/FUSE mount points).
 * The config surface shows one flat file view; the agent's durable folder is a SUBFOLDER of the
 * conversation's working folder, not a separate "App drive" (that split lives only in the drawer).
 */
import {type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import agentOperationsCatalog from "@agenta/i18n/catalogs/entityUi.agentOperations"
import {CONFIG_REGION_BAR, ConfigRowTrailing} from "@agenta/ui/components/presentational"
import {SkeletonBlock} from "@agenta/ui/ui"

import {SkeletonSectionRow} from "./agentTemplate/AgentConfigSkeleton"
import {
    AddAutomationPhoneAction,
    AddTriggerDropdown,
    TriggerManagementSection,
    type TriggerOwnerRef,
} from "./TriggerManagementSection"

const barClass = (sticky: boolean) =>
    `${CONFIG_REGION_BAR} ${sticky ? "sticky top-0 z-[10]" : ""} bg-muted`
const titleClass = "text-subtitle text-foreground"

/** A region header bar. `children` follow the {@link ConfigRowTrailing} convention. */
export function AgentRegionHeaderBar({
    title,
    sticky = true,
    children,
}: {
    title: ReactNode
    sticky?: boolean
    children?: ReactNode
}) {
    return (
        <div className={barClass(sticky)}>
            <span className={titleClass}>{title}</span>
            {children}
        </div>
    )
}
// Region BODIES are the white sheet the Configuration region's field list already paints
// (`ag-drill-in-field-list`). Without it they'd expose the raised panel tint behind collapsed
// section headers, so Subscriptions/Schedules would not match collapsed Tools/Skills.
const bodyClass = "bg-background px-4 pb-3 pt-1"
// Sections-holding body: no vertical padding, so an expanded section's band runs flush into the
// region header above and the next region below instead of leaving white slivers.
const sectionsBodyClass = "bg-background px-4"

/**
 * Loading shape for the operational regions, shown while the panel's hydration/agent-ness is
 * still pending: the REAL header bars (their titles are static) over pulsing bodies — so the
 * three-section structure is present from first paint and nothing shifts when data lands.
 */
export function AgentOperationsSkeleton({sticky = true}: {sticky?: boolean}) {
    const t = useT(agentOperationsCatalog)
    return (
        <>
            <section className="flex flex-col" aria-busy>
                {/* The Automations region has no header bar; its "Add automation" button sits at
                    the top right of the list. */}
                <div className={`flex flex-col ${bodyClass}`}>
                    <div className="flex justify-end pb-1 pt-2.5">
                        <SkeletonBlock active className="h-7 w-[132px] shrink-0" />
                    </div>
                    <SkeletonSectionRow title={112} value={44} withAdd divider />
                    <SkeletonSectionRow title={82} value={44} withAdd />
                </div>
            </section>
            <section className="flex grow flex-col" aria-busy>
                <AgentRegionHeaderBar
                    title={t("entityUi.agentOperations.recentFiles")}
                    sticky={sticky}
                >
                    <ConfigRowTrailing>
                        <SkeletonBlock active className="h-3.5 w-11 shrink-0" />
                    </ConfigRowTrailing>
                </AgentRegionHeaderBar>
                <div className={`flex grow flex-col ${bodyClass}`}>
                    <SkeletonSectionRow title={86} value={90} divider />
                    <SkeletonSectionRow title={110} value={110} />
                </div>
            </section>
        </>
    )
}

export function AgentOperationsSections({
    revisionId,
    disabled,
    sticky = true,
    storage,
    storageHeader,
    automationDrawer,
    onOpenRunHistory,
    onOpenAutomation,
    onAddAutomation,
    showFiles = true,
    phone = false,
    flat = false,
}: {
    /** The open agent's revision id (the playground's variantId). */
    revisionId: string | null
    disabled?: boolean
    /** Non-sticky headers for embedded (drawer) surfaces, matching the embedded config header. */
    sticky?: boolean
    /** The Files region body (the flat file listing), slotted in by the app layer — it owns the
     * chat session state this package can't reach. Absent → static placeholder. */
    storage?: ReactNode
    /** Right-side content of the Files header bar (file count + browse entry), slotted by the app
     * layer for the same reason as `storage`. Follows the shared `ConfigRowTrailing` convention so
     * its folder glyph lands on the panel's affordance axis. */
    storageHeader?: ReactNode
    /** The automations create/edit drawer, passed down to the Automations section. */
    automationDrawer: ReactNode
    /** A row's "Run history" destination; see {@link TriggerManagementSection}. */
    onOpenRunHistory?: (owner: TriggerOwnerRef) => void
    /** A row's destination; see {@link TriggerManagementSection}. */
    onOpenAutomation?: (owner: TriggerOwnerRef) => void
    /** False drops the Files region (a host with no session, such as the Configuration page). */
    showFiles?: boolean
    /** Where "Add automation" opens the chosen form; absent, the automation drawer. */
    onAddAutomation?: (
        kind: TriggerOwnerRef["kind"],
        references: Record<string, {id?: string; slug?: string}>,
    ) => void
    /**
     * The phone shape (M10): no Automations header bar (the tab already names the list), no Files
     * region, phone rows, and "Add automation" as the full-width button at the bottom, which opens
     * a bottom sheet (M11). The host decides it (`useIsPhone`) and makes its scrolling column a flex
     * column, so the button sits at the bottom of the screen.
     */
    phone?: boolean
    /** The panel's flat list of automations; see {@link TriggerManagementSection}. */
    flat?: boolean
}) {
    const t = useT(agentOperationsCatalog)

    return (
        <>
            {/* On a phone the list is the whole screen: its white sheet runs down to the button. */}
            {/* The empty list grows to the pane's height, so its EmptyState sits in the center. */}
            <section
                className={
                    phone
                        ? "flex grow flex-col"
                        : "flex flex-col has-[[data-automations-empty]]:grow"
                }
            >
                {/* No header bar: the tab already names the list. */}
                <div
                    className={
                        phone
                            ? `${sectionsBodyClass} grow`
                            : `${sectionsBodyClass} flex flex-col has-[[data-automations-empty]]:grow`
                    }
                >
                    <TriggerManagementSection
                        entityId={revisionId}
                        disabled={disabled}
                        automationDrawer={automationDrawer}
                        onOpenRunHistory={onOpenRunHistory}
                        onOpenAutomation={onOpenAutomation}
                        phone={phone}
                        flat={flat}
                        onAdd={onAddAutomation}
                    />
                </div>
                {/* "Add automation" follows the list, as on a phone (M10). */}
                {/* The flat list has its "Add" on the heading. */}
                {phone || disabled || flat ? null : (
                    <div className={`${sectionsBodyClass} flex pb-3.5`}>
                        <AddTriggerDropdown entityId={revisionId} onAdd={onAddAutomation} />
                    </div>
                )}
            </section>

            {/* Last region: it grows so its white sheet runs to the panel's bottom edge instead of
                stopping at the last file row. */}
            {/* A phone shows the automation list alone (M10). */}
            {showFiles && !phone ? (
                <section className="flex grow flex-col">
                    <AgentRegionHeaderBar
                        title={t("entityUi.agentOperations.recentFiles")}
                        sticky={sticky}
                    >
                        {storageHeader}
                    </AgentRegionHeaderBar>
                    {/* Files never recolours on expand (unlike Triggers' sections) — it stays a white sheet. */}
                    <div className={`flex grow flex-col ${bodyClass}`}>
                        {storage ?? (
                            // Static fallback for surfaces that don't slot the live Files body.
                            <span className="text-meta text-muted-foreground">
                                {t("entityUi.agentOperations.workingFilesHint")}
                            </span>
                        )}
                    </div>
                </section>
            ) : null}

            {/* A viewer gets no "Add automation", as on the desktop. */}
            {phone && !disabled ? (
                <AddAutomationPhoneAction entityId={revisionId} onAdd={onAddAutomation} />
            ) : null}
        </>
    )
}
