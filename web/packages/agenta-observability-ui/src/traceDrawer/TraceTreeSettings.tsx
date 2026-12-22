import {ReactNode} from "react"

import {useT} from "@agenta/i18n"
import drawerCatalog from "@agenta/i18n/catalogs/observabilityUi.traceDrawer"
import {SPAN_VISIBILITY_OPTIONS, type SpanVisibilityMode} from "@agenta/observability"
import {Divider} from "@agenta/ui/composed"
import {Switch} from "@agenta/ui/ui"
import {Check} from "@phosphor-icons/react"
import clsx from "clsx"

import type {TraceTreeSettingsProps} from "./traceTreeSettingsTypes"

const DISPLAY_TOGGLES = [
    {key: "latency", label: "observabilityUi.traceDrawer.showLatency"},
    {key: "cost", label: "observabilityUi.traceDrawer.showCost"},
    {key: "tokens", label: "observabilityUi.traceDrawer.showTokens"},
] as const

const VISIBILITY_KEYS = {
    all: {
        label: "observabilityUi.traceDrawer.visibilityAll",
        hint: "observabilityUi.traceDrawer.visibilityAllHint",
    },
    key: {
        label: "observabilityUi.traceDrawer.visibilityKey",
        hint: "observabilityUi.traceDrawer.visibilityKeyHint",
    },
} as const

const SectionLabel = ({children}: {children: ReactNode}) => (
    <span className="block px-3 pt-2 pb-1 text-meta font-medium text-muted-foreground">
        {children}
    </span>
)

const TraceTreeSettings = ({
    settings,
    setSettings,
    showVisibility = false,
    turnCount,
}: TraceTreeSettingsProps) => {
    const t = useT(drawerCatalog)
    const handleSwitchChange = (key: (typeof DISPLAY_TOGGLES)[number]["key"], checked: boolean) => {
        setSettings((prev) => ({...prev, [key]: checked}))
    }

    const visibility = settings.visibility ?? "key"
    const setVisibility = (mode: SpanVisibilityMode) => {
        setSettings((prev) => ({...prev, visibility: mode}))
    }

    return (
        <div className="flex flex-col py-1">
            <SectionLabel>{t("observabilityUi.traceDrawer.display")}</SectionLabel>
            {DISPLAY_TOGGLES.map(({key, label}) => (
                <div key={key} className="flex items-center justify-between gap-3 px-3 py-1.5">
                    <span>{t(label)}</span>
                    <Switch
                        size="sm"
                        checked={settings[key]}
                        onCheckedChange={(checked) => handleSwitchChange(key, checked)}
                    />
                </div>
            ))}

            {showVisibility && (
                <>
                    <Divider className="my-1" />
                    <SectionLabel>{t("observabilityUi.traceDrawer.visibility")}</SectionLabel>
                    {SPAN_VISIBILITY_OPTIONS.map((option) => (
                        <div
                            key={option.value}
                            role="menuitemradio"
                            aria-checked={visibility === option.value}
                            tabIndex={0}
                            className="flex items-center justify-between gap-3 px-3 py-1.5 cursor-pointer rounded-sm hover:bg-accent"
                            onClick={() => setVisibility(option.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault()
                                    setVisibility(option.value)
                                }
                            }}
                        >
                            <div className="flex flex-col min-w-0">
                                <span>
                                    {Object.hasOwn(VISIBILITY_KEYS, option.value)
                                        ? t(VISIBILITY_KEYS[option.value].label)
                                        : option.label}
                                </span>
                                <span className="text-meta text-muted-foreground">
                                    {Object.hasOwn(VISIBILITY_KEYS, option.value)
                                        ? t(VISIBILITY_KEYS[option.value].hint)
                                        : option.hint}
                                </span>
                            </div>
                            <Check
                                size={14}
                                className={clsx("shrink-0 text-primary", {
                                    invisible: visibility !== option.value,
                                })}
                            />
                        </div>
                    ))}
                </>
            )}

            {turnCount !== undefined && (
                <>
                    <Divider className="my-1" />
                    <div className="flex flex-col gap-0.5 px-3 py-1.5">
                        <div className="flex items-center justify-between gap-3">
                            <span className={clsx(turnCount < 2 && "text-muted-foreground")}>
                                {t("observabilityUi.traceDrawer.groupTurns")}
                            </span>
                            <Switch
                                size="sm"
                                aria-label={t("observabilityUi.traceDrawer.groupTurns")}
                                checked={turnCount >= 2 && Boolean(settings.groupTurns)}
                                disabled={turnCount < 2}
                                onCheckedChange={(checked) =>
                                    setSettings((prev) => ({...prev, groupTurns: checked}))
                                }
                            />
                        </div>
                        <span className="text-meta text-muted-foreground">
                            {turnCount < 2
                                ? t("observabilityUi.traceDrawer.groupTurnsOneTurn")
                                : t("observabilityUi.traceDrawer.groupTurnsHint")}
                        </span>
                    </div>
                </>
            )}
        </div>
    )
}

export default TraceTreeSettings
