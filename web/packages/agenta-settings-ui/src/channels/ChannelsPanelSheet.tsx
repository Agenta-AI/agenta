import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {LoadingButton, SimpleTooltip} from "@agenta/ui/composed"
import {PaneFooterSlotContext, PaneLayoutProvider, PaneMoreMenu} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle} from "@agenta/ui/ui"
import {ArrowLeftIcon} from "@phosphor-icons/react"

import type {ChannelsPanelRenderProps} from "./useChannelPanel"

export interface ChannelsPanelSheetProps extends ChannelsPanelRenderProps {
    /**
     * `responsive` (default): a bottom sheet on a phone. `right`: the right-edge drawer on every
     * screen, clamped to the viewport, as the playground's drawers open.
     */
    side?: "responsive" | "right"
}

/**
 * The container for the Publish and Channels panels where no pane is around them: a bottom sheet
 * on a phone and the floating right-edge drawer from `lg` up, with Back and the view's mark before
 * the title, and the view's actions and Close at the right edge. A view's footer stays at the foot
 * while its body scrolls.
 */
export const ChannelsPanelSheet = ({
    open,
    title,
    subtitle,
    onClose,
    children,
    onBack,
    icon,
    actions = [],
    menu = [],
    side = "responsive",
}: ChannelsPanelSheetProps) => {
    const t = useT(commonCatalog)
    const phone = useIsPhone()
    const [footer, setFooter] = useState<HTMLElement | null>(null)
    return (
        <Sheet
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose()
            }}
        >
            <SheetContent
                side={side}
                data-part-size={phone ? "phone" : undefined}
                // The right edge takes the width inline, clamped so the floating panel fits a phone.
                className={side === "right" ? "sm:max-w-none" : undefined}
                style={side === "right" ? {width: 480, maxWidth: "calc(100% - 1rem)"} : undefined}
            >
                <PaneLayoutProvider layout={{kind: phone ? "phone" : "page"}}>
                    <SheetHeader className="py-3.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                            {onBack ? (
                                <SimpleTooltip title={t("common.back")}>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("common.back")}
                                        onClick={onBack}
                                    >
                                        <ArrowLeftIcon />
                                    </Button>
                                </SimpleTooltip>
                            ) : null}
                            {icon ? (
                                <span className="flex flex-none items-center text-foreground [&_svg]:size-4">
                                    {icon}
                                </span>
                            ) : null}
                            {/* On a phone the subtitle goes under the title, where it has the width
                            to be read; beside the title it was cut to a few words. */}
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
                                <SheetTitle className="min-w-0 truncate text-body">
                                    {title}
                                </SheetTitle>
                                {/* A div: the subtitle may be the agent picker, a button. */}
                                {subtitle ? (
                                    <SheetDescription asChild>
                                        <div className="min-w-0 text-label sm:truncate">
                                            {subtitle}
                                        </div>
                                    </SheetDescription>
                                ) : null}
                            </div>
                            {actions.map((action) => (
                                <LoadingButton
                                    key={action.key}
                                    variant="ghost"
                                    size={action.display === "icon" ? "icon-sm" : "sm"}
                                    className="shrink-0"
                                    aria-label={
                                        action.display === "icon" ? action.label : undefined
                                    }
                                    tooltip={action.display === "icon" ? action.label : undefined}
                                    disabledReason={action.disabledReason}
                                    loading={action.busy}
                                    onClick={action.onSelect}
                                >
                                    {action.icon}
                                    {action.display === "icon" ? null : action.label}
                                </LoadingButton>
                            ))}
                            {menu.length ? <PaneMoreMenu items={menu} /> : null}
                        </div>
                    </SheetHeader>
                    <PaneFooterSlotContext.Provider value={footer}>
                        <div className="@container/pane-view flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
                            {children}
                        </div>
                    </PaneFooterSlotContext.Provider>
                    {/* Its corners follow the sheet's. */}
                    <div
                        ref={setFooter}
                        className="shrink-0 overflow-hidden rounded-b-[inherit] empty:hidden"
                    />
                </PaneLayoutProvider>
            </SheetContent>
        </Sheet>
    )
}
