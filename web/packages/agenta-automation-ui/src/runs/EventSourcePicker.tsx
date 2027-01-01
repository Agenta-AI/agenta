import {useT} from "@agenta/i18n"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ArrowClockwiseIcon as ArrowClockwise} from "@agenta/ui/icons"
import type {PaneLoad} from "@agenta/ui/pane"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    SkeletonBlock,
} from "@agenta/ui/ui"
import {CircleNotch, Hourglass} from "@phosphor-icons/react"

import type {SampledEvent} from "./sampledEvents"

export interface EventSourcePickerProps {
    recent: PaneLoad<SampledEvent[]>
    waiting: boolean
    onWait: () => void
    onStop: () => void
    onPick: (event: SampledEvent) => void
    onClose: () => void
}

/** The menu that picks the event an app trigger runs with now. It opens with its mount. */
export function EventSourcePicker({
    recent,
    waiting,
    onWait,
    onStop,
    onPick,
    onClose,
}: EventSourcePickerProps) {
    const t = useT(automationsPanelCatalog, commonCatalog)
    return (
        <DropdownMenu open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DropdownMenuTrigger asChild>
                {/* It stands where the ··· menu closed, and takes no place in the row. */}
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("automations.panel.pickEvent")}
                    className="pointer-events-none absolute bottom-1 right-2 size-6 border-0 bg-transparent p-0 opacity-0"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                aria-label={t("automations.panel.pickEvent")}
                className="w-75 max-w-[calc(100vw-1rem)]"
            >
                {/* One row for both: Tab does not reach a button inside a menu row. */}
                <DropdownMenuItem
                    onSelect={(event) => {
                        event.preventDefault()
                        if (waiting) onStop()
                        else onWait()
                    }}
                >
                    {waiting ? (
                        <CircleNotch aria-hidden className="animate-spin" />
                    ) : (
                        <Hourglass aria-hidden />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col" aria-live="polite">
                        <span>
                            {waiting
                                ? t("automations.panel.waitingForEvent")
                                : t("automations.panel.waitForEvent")}
                        </span>
                        <span className="text-meta text-muted-foreground">
                            {t("automations.panel.waitHint")}
                        </span>
                    </span>
                    {waiting ? (
                        <span className="font-medium">{t("automations.panel.stop")}</span>
                    ) : null}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t("automations.panel.recentEvents")}</DropdownMenuLabel>
                <RecentEvents recent={recent} onPick={onPick} />
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

const NOTE = "flex flex-col gap-1 px-4 py-6 text-center"

function RecentEvents({
    recent,
    onPick,
}: {
    recent: PaneLoad<SampledEvent[]>
    onPick: (event: SampledEvent) => void
}) {
    const t = useT(automationsPanelCatalog, commonCatalog)
    switch (recent.kind) {
        case "loading":
            return (
                <div role="status" aria-label={t("common.loading")}>
                    {["w-3/4", "w-1/2"].map((width) => (
                        <div key={width} className="flex h-8.5 items-center gap-2 px-2">
                            <SkeletonBlock shape="mark" className="size-4 shrink-0" />
                            <SkeletonBlock className={`h-3 ${width}`} />
                        </div>
                    ))}
                </div>
            )
        case "error":
        case "no-access":
            return (
                <>
                    <div role="alert" className={NOTE}>
                        <span className="text-body font-medium leading-5 text-foreground">
                            {t("automations.panel.eventsFailed")}
                        </span>
                    </div>
                    {recent.kind === "error" ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                aria-busy={recent.retrying || undefined}
                                onSelect={(event) => {
                                    event.preventDefault()
                                    if (!recent.retrying) recent.onRetry()
                                }}
                            >
                                {recent.retrying ? (
                                    <CircleNotch aria-hidden className="animate-spin" />
                                ) : (
                                    <ArrowClockwise aria-hidden />
                                )}
                                {t("common.retry")}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                </>
            )
        case "ready":
            if (recent.value.length === 0)
                return (
                    <div className={NOTE}>
                        <span className="text-body font-medium leading-5 text-foreground">
                            {t("automations.panel.noRecentEvents")}
                        </span>
                        <span className="text-body-sm text-muted-foreground">
                            {t("automations.panel.noRecentEventsHint")}
                        </span>
                    </div>
                )
            return recent.value.map((event) => (
                <DropdownMenuItem key={event.id} onSelect={() => onPick(event)}>
                    <span className="min-w-0 flex-1 truncate">{event.label}</span>
                    <span className="shrink-0 text-meta text-muted-foreground">{event.time}</span>
                </DropdownMenuItem>
            ))
    }
}
