import {useEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import walletCreditsCatalog from "@agenta/i18n/catalogs/wallet.credits"
import {isWalletsEnabled} from "@agenta/shared/api"
import {type Icon, WarningIcon, XCircleIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"
import Link from "next/link"

import {hiddenSidebarSectionsAtom} from "../nav/sidebarSections"

import {creditAlert, type CreditAlert} from "./creditAlert"
import {useWalletSummary} from "./useWalletSummary"
import {formatCredits, formatCreditsShort} from "./walletFormat"

/**
 * Sidebar meter: spendable credits against the original total of the credits active now. Shown
 * only where the organization's wallet is enforced, the one mode where credits stop work. Opens
 * the Credits tab.
 */
export const CreditsRemainingWidget = ({
    projectId,
    settingsURL,
    collapsed,
}: {
    projectId: string
    settingsURL: string
    collapsed: boolean
}) => {
    const hidden = useAtomValue(hiddenSidebarSectionsAtom).includes("credits")
    // Not mounted while collapsed or turned off in Edit sidebar, so a hidden meter does not poll.
    return !isWalletsEnabled() || collapsed || hidden ? null : (
        <CreditsMeter projectId={projectId} settingsURL={settingsURL} />
    )
}

interface MeterTone {
    text: string
    bar: string
    Icon: Icon | null
}

const DEFAULT_TONE: MeterTone = {
    text: "text-muted-foreground",
    bar: "bg-border-strong",
    Icon: null,
}
const METER_TONES: Partial<Record<CreditAlert["kind"], MeterTone>> = {
    low: {text: "text-warning", bar: "bg-warning", Icon: WarningIcon},
    empty: {text: "text-destructive", bar: "bg-destructive", Icon: XCircleIcon},
}

const CreditsMeter = ({projectId, settingsURL}: {projectId: string; settingsURL: string}) => {
    const t = useT(walletCreditsCatalog)
    // The docked rail stays mounted under `display: none` on narrow screens; poll only on screen.
    const ref = useRef<HTMLDivElement>(null)
    const [onScreen, setOnScreen] = useState(false)
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting))
        observer.observe(el)
        return () => observer.disconnect()
    }, [])
    // Fast only while credits need watching: this poll sets the rate for every reader of the summary.
    const [watching, setWatching] = useState(false)
    const summary = useWalletSummary(projectId, {
        poll: !onScreen ? false : watching ? true : 60_000,
    })
    const data = summary.data?.mode === "enforce" ? summary.data : null

    const remaining = Math.max(0, data?.spendable_musd ?? 0)
    const total = data?.active_credit_total_musd ?? 0
    const ratio = total > 0 ? Math.min(1, remaining / total) : 0
    const alertKind = creditAlert(data).kind
    useEffect(() => setWatching(alertKind !== "none"), [alertKind])
    const tone = METER_TONES[alertKind] ?? DEFAULT_TONE

    return (
        <div ref={ref}>
            {data && (
                <Link
                    href={`${settingsURL}?tab=credits`}
                    title={t("wallet.credits.remainingOfTotal", {
                        remaining: formatCredits(remaining),
                        total: formatCredits(total),
                    })}
                    className="focus-ring hover:bg-accent mx-2 mb-1 flex flex-col gap-1 rounded-md px-2 py-1 text-meta no-underline"
                >
                    <span className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-muted-foreground">
                            {t("wallet.credits.remainingTitle")}
                        </span>
                        <span
                            className={`flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums ${tone.text}`}
                        >
                            {tone.Icon ? <tone.Icon className="size-3 shrink-0" /> : null}
                            <span>
                                {t("wallet.credits.remainingOfTotal", {
                                    remaining: formatCreditsShort(remaining),
                                    total: formatCreditsShort(total),
                                })}
                            </span>
                        </span>
                    </span>
                    <span className="block h-1 overflow-hidden rounded-xs bg-border">
                        <span
                            className={`block h-full rounded-xs ${tone.bar}`}
                            style={{width: `${ratio * 100}%`}}
                        />
                    </span>
                </Link>
            )}
        </div>
    )
}
