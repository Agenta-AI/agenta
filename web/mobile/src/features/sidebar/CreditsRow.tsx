import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {
    FailureLine,
    GLIDE_ROW,
    GlideArea,
    MenuItem,
    RowLink,
    useSidebarView,
} from "@agenta/navigation-ui/sidebar"
import {isWalletsEnabled} from "@agenta/shared/api"
import {SimpleTooltip} from "@agenta/ui/composed"
import {cn, SkeletonBlock} from "@agenta/ui/ui"
import {CoinsIcon, WarningIcon, XCircleIcon, type Icon} from "@phosphor-icons/react"
import {useAtom, useAtomValue} from "jotai"
import {atomWithStorage} from "jotai/utils"

import {hiddenSidebarSectionsAtom} from "../nav/sidebarSections"
import {creditAlert, type CreditAlert} from "../wallet/creditAlert"
import {useWalletSummary} from "../wallet/useWalletSummary"
import {formatCredits, formatCreditsShort} from "../wallet/walletFormat"

import {SIDEBAR_FEATURES} from "./sidebarFeatures"

/** Whether the row showed last time: only then it keeps its place while the wallet loads. */
const creditsShownAtom = atomWithStorage("agenta:sidebar:credits-shown", false, undefined, {
    getOnInit: true,
})

interface Tone {
    text: string
    bar: string
    Icon: Icon | null
}
const QUIET: Tone = {text: "text-muted-foreground", bar: "bg-muted-foreground", Icon: null}
const TONES: Record<CreditAlert["kind"], Tone> = {
    none: QUIET,
    daily: QUIET,
    low: {text: "text-warning", bar: "bg-warning", Icon: WarningIcon},
    empty: {text: "text-destructive", bar: "bg-destructive", Icon: XCircleIcon},
}

const SLOW_POLL_MS = 60_000

const Credits = ({projectId, projectURL}: {projectId: string; projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const {surface} = useSidebarView()
    // The docked sidebar stays mounted where a narrow window hides it: poll only on screen.
    const box = useRef<HTMLDivElement>(null)
    const [onScreen, setOnScreen] = useState(false)
    useEffect(() => {
        if (!box.current) return
        const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting))
        observer.observe(box.current)
        return () => observer.disconnect()
    }, [])
    // Fast only while credits need watching.
    const [watching, setWatching] = useState(false)
    const wallet = useWalletSummary(projectId, {
        poll: onScreen && (watching || SLOW_POLL_MS),
    })
    const data = wallet.data?.mode === "enforce" ? wallet.data : null
    const alert = creditAlert(data).kind
    useEffect(() => setWatching(alert !== "none"), [alert])
    const [shownBefore, setShownBefore] = useAtom(creditsShownAtom)
    const answered = Boolean(wallet.data)
    useEffect(() => {
        if (answered) setShownBefore(data !== null)
    }, [answered, data, setShownBefore])

    const content = () => {
        // A phone shows the row only while credits are short.
        if (surface === "phone" && alert !== "low" && alert !== "empty") return null
        if (!wallet.data) {
            if (wallet.isError)
                return (
                    <FailureLine
                        className="mb-1.25"
                        text={t("sidebar.credits.failed")}
                        onRetry={() => void wallet.refetch()}
                        retrying={wallet.isFetching}
                    />
                )
            if (!shownBefore) return null
            return (
                <div
                    role="status"
                    aria-label={t("sidebar.loading")}
                    className="ag-sb-row ag-sb-credits pointer-events-none"
                >
                    <div className="ag-sb-row-main text-body">
                        <span className="flex items-center gap-2">
                            <CoinsIcon size={16} className="shrink-0" />
                            <span className="ag-sb-name">{t("sidebar.credits.title")}</span>
                            <SkeletonBlock active className="h-3 w-16" />
                        </span>
                        <span className="block h-1 rounded-xs bg-accent" />
                    </div>
                </div>
            )
        }
        if (!data) return null
        const left = Math.max(0, data.spendable_musd ?? 0)
        const total = data.active_credit_total_musd ?? 0
        const exact = {remaining: formatCredits(left), total: formatCredits(total)}
        const text = {
            none: t("sidebar.credits.of", exact),
            low: t("sidebar.credits.low", exact),
            empty: t("sidebar.credits.empty"),
            daily: t("sidebar.credits.daily", exact),
        }[alert]
        const {Icon: AlertIcon, ...tone} = TONES[alert]
        return (
            <GlideArea>
                <SimpleTooltip
                    title={surface === "phone" ? undefined : text}
                    side="top"
                    align="start"
                >
                    <div {...GLIDE_ROW} className="ag-sb-row ag-sb-credits">
                        <RowLink
                            link={`${projectURL}/settings?tab=credits`}
                            label={`${t("sidebar.credits.title")}, ${text}`}
                        >
                            <span className="flex items-center gap-2">
                                <CoinsIcon size={16} className="shrink-0" />
                                <span className="ag-sb-name">{t("sidebar.credits.title")}</span>
                                <span
                                    className={cn(
                                        "ag-sb-credits-value flex shrink-0 items-center gap-1 text-meta tabular-nums",
                                        tone.text,
                                    )}
                                >
                                    {AlertIcon ? <AlertIcon size={12} /> : null}
                                    {t("sidebar.credits.of", {
                                        remaining: formatCreditsShort(left),
                                        total: formatCreditsShort(total),
                                    })}
                                </span>
                            </span>
                            <span className="block h-1 overflow-hidden rounded-xs bg-accent">
                                <span
                                    className={cn(
                                        "block h-full rounded-xs transition-[width] duration-base",
                                        tone.bar,
                                    )}
                                    style={{
                                        width: `${total > 0 ? Math.min(100, (left / total) * 100) : 0}%`,
                                    }}
                                />
                            </span>
                        </RowLink>
                    </div>
                </SimpleTooltip>
            </GlideArea>
        )
    }
    return <div ref={box}>{content()}</div>
}

const CreditsMenuItem = ({projectId, projectURL}: {projectId: string; projectURL: string}) => {
    const t = useT(sidebarCatalog)
    const {data} = useWalletSummary(projectId)
    if (data?.mode !== "enforce") return null
    return (
        <MenuItem
            icon={<CoinsIcon size={16} />}
            label={t("sidebar.credits.title")}
            link={`${projectURL}/settings?tab=credits`}
            end={
                <span className="ag-sb-item-value font-normal tabular-nums text-muted-foreground">
                    {t("sidebar.credits.of", {
                        remaining: formatCreditsShort(Math.max(0, data.spendable_musd ?? 0)),
                        total: formatCreditsShort(data.active_credit_total_musd ?? 0),
                    })}
                </span>
            }
        />
    )
}

/** The credits in a phone's project sheet. */
export const CreditsItem = (props: {projectId: string; projectURL: string}) =>
    SIDEBAR_FEATURES.credits && isWalletsEnabled() ? <CreditsMenuItem {...props} /> : null

/** What is left of the organization's credits. Off, or on the icon rail, it asks for nothing. */
export const CreditsRow = (props: {projectId: string; projectURL: string}) => {
    const {collapsed} = useSidebarView()
    const hidden = useAtomValue(hiddenSidebarSectionsAtom).includes("credits")
    const off = !SIDEBAR_FEATURES.credits || !isWalletsEnabled() || collapsed || hidden
    return off ? null : <Credits {...props} />
}
