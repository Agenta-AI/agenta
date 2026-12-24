import {useState} from "react"

import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {SimpleTooltip} from "@agenta/ui/composed"
import {PaneFooterSlotContext} from "@agenta/ui/pane"
import {Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle} from "@agenta/ui/ui"
import {ArrowLeft} from "@phosphor-icons/react"

import type {ChannelsPanelRenderProps} from "./useChannelPanel"

export interface ChannelsPanelSheetProps extends ChannelsPanelRenderProps {
    /** The panel's width from `lg` up, in px; 480 when unset. `wide` (720) wins. */
    width?: number
    /**
     * `responsive` (default): a bottom sheet on a phone. `right`: the right-edge drawer on every
     * screen, clamped to the viewport, as the playground's drawers open.
     */
    side?: "responsive" | "right"
}

/**
 * The container for the Publish and Channels panels, in both apps: a bottom sheet on a phone and
 * the floating right-edge drawer from `lg` up, with Back and the view's mark before the title and
 * Close at the right edge. A panel's footer stays at the foot while its body scrolls.
 */
export const ChannelsPanelSheet = ({
    open,
    title,
    subtitle,
    onClose,
    children,
    wide,
    onBack,
    icon,
    width,
    side = "responsive",
}: ChannelsPanelSheetProps) => {
    const t = useT(commonCatalog)
    const [footer, setFooter] = useState<HTMLElement | null>(null)
    return (
        <Sheet
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose()
            }}
        >
            {/* `responsive`: a bottom sheet on a phone, the right-edge drawer from lg up. `right`: the
            right edge everywhere. */}
            <SheetContent
                side={side}
                // The right edge takes the width inline, clamped so the floating panel fits a phone.
                className={side === "right" ? "sm:max-w-none" : undefined}
                style={
                    side === "right"
                        ? {width: wide ? 720 : (width ?? 480), maxWidth: "calc(100% - 1rem)"}
                        : wide || width
                          ? ({
                                "--ag-sheet-responsive-width": `${wide ? 720 : width}px`,
                            } as React.CSSProperties)
                          : undefined
                }
            >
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
                                    <ArrowLeft />
                                </Button>
                            </SimpleTooltip>
                        ) : null}
                        {icon ? (
                            <span className="flex flex-none items-center text-foreground [&_svg]:size-4">
                                {icon}
                            </span>
                        ) : null}
                        {/* On a phone the subtitle goes under the title, where it has the width to
                        be read; beside the title it was cut to a few words. */}
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
                            <SheetTitle className="flex-none text-body">{title}</SheetTitle>
                            {/* A div: the subtitle may be the agent picker, a button. */}
                            {subtitle ? (
                                <SheetDescription asChild>
                                    <div className="min-w-0 text-label sm:truncate">{subtitle}</div>
                                </SheetDescription>
                            ) : null}
                        </div>
                    </div>
                </SheetHeader>
                <PaneFooterSlotContext.Provider value={footer}>
                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
                        {children}
                    </div>
                </PaneFooterSlotContext.Provider>
                {/* Its corners follow the sheet's. */}
                <div
                    ref={setFooter}
                    className="shrink-0 overflow-hidden rounded-b-[inherit] empty:hidden"
                />
            </SheetContent>
        </Sheet>
    )
}
