import {useEffect, useState} from "react"

import {useT} from "@agenta/i18n"
import billingBillingTabCatalog from "@agenta/i18n/catalogs/billing.billingTab"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {ANALYTICS_COLOR_CSS} from "@agenta/observability-ui/analytics"
import {fetchBillingUsage, useBillingCatalog, useBillingSubscription} from "@agenta/settings-ui"
import {isBillingEnabled} from "@agenta/shared/api"
import {classicModeEnabledAtom} from "@agenta/shared/state"
import {Button} from "@agenta/ui/ui"
import {useQuery, useQueryClient} from "@tanstack/react-query"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {useProjectPermission} from "../context/useProjectPermission"
import {useWalletSummary} from "../wallet/useWalletSummary"
import {dailyCredit, monthlyCredit} from "../wallet/walletCredits"
import {formatCredits} from "../wallet/walletFormat"

import {planMonthlyCreditsMusd} from "./billingFormat"
import {BillingPaymentsSection} from "./BillingPaymentsSection"
import {CancelSubscriptionSheet} from "./CancelSubscriptionSheet"
import {PlanChooserSheet} from "./PlanChooserSheet"
import {PlanCreditsCard} from "./PlanCreditsCard"
import {planLimits} from "./planLimits"
import {PlanStatTile} from "./PlanStatTile"
import {PlanSummaryCard} from "./PlanSummaryCard"
import type {SettingsTabProps} from "./settingsTabProps"
import {BillingLoadError} from "./states/BillingLoadError"
import {BillingPageSkeleton} from "./states/BillingPageSkeleton"
import {useBillingPortal} from "./useBillingPortal"

/** Plan & billing: the plan and what it grants, its limits, and where payments live. */
export const BillingTab = ({projectId}: SettingsTabProps) => {
    const t = useT(billingBillingTabCatalog, commonCatalog)
    const router = useRouter()
    const queryClient = useQueryClient()
    const billingEnabled = isBillingEnabled()

    const [planChooserOpen, setPlanChooserOpen] = useState(false)
    const [cancelOpen, setCancelOpen] = useState(false)
    const portal = useBillingPortal(projectId)
    // Reading the plan is open to every role; changing it, cancelling it and the payments portal
    // are what the API keeps for `edit_billing`.
    const canEditBilling = useProjectPermission(projectId, "edit_billing")
    const developerMode = useAtomValue(classicModeEnabledAtom)

    const usage = useQuery({
        queryKey: ["billing", "usage", projectId],
        queryFn: () => fetchBillingUsage(projectId),
        enabled: Boolean(projectId),
    })
    const subscription = useBillingSubscription({projectId})
    const catalog = useBillingCatalog({
        projectId,
        currentPlan: subscription.data?.plan,
        enabled: billingEnabled,
    })
    const wallet = useWalletSummary(projectId, {poll: false})

    // "See plans" elsewhere lands here with the chooser open.
    useEffect(() => {
        if (router.query.plans !== "1" || !billingEnabled || !canEditBilling) return
        setPlanChooserOpen(true)
        const {plans: _plans, ...rest} = router.query
        void router.replace({pathname: router.pathname, query: rest}, undefined, {shallow: true})
    }, [router, billingEnabled, canEditBilling])

    // A plan change moves the wallet's grants too.
    const refresh = () => {
        void queryClient.invalidateQueries({queryKey: ["billing"]})
        void queryClient.invalidateQueries({queryKey: ["wallet"]})
    }

    if (usage.isPending || subscription.isPending) return <BillingPageSkeleton />
    if (usage.isError && subscription.isError)
        return (
            <BillingLoadError
                message={t("billing.billingTab.loadPlanAndLimitsError")}
                onRetry={() => {
                    void usage.refetch()
                    void subscription.refetch()
                }}
            />
        )

    const enforced = wallet.data?.mode === "enforce" ? wallet.data : null
    const monthly = enforced ? monthlyCredit(enforced) : null
    const planSlug = subscription.data?.plan
    // Enterprise has no slug, so an unknown plan must not match it.
    const currentPlan = planSlug ? catalog.plans.find((plan) => plan.plan === planSlug) : undefined
    const showPlanCard = !subscription.isError && (billingEnabled || Boolean(subscription.data))
    const daily = enforced ? dailyCredit(enforced) : null
    const limits = planLimits(usage.data, {quotas: developerMode})
    const viewMembers = () =>
        void router.replace(
            {pathname: router.pathname, query: {...router.query, tab: "workspace"}},
            undefined,
            {
                shallow: true,
            },
        )

    return (
        <div className="flex flex-col gap-10">
            <style>{ANALYTICS_COLOR_CSS}</style>
            <div className="flex flex-col gap-2.5">
                {subscription.isError ? (
                    <BillingLoadError
                        message={t("billing.billingTab.loadPlanError")}
                        onRetry={() => void subscription.refetch()}
                    />
                ) : null}
                {usage.isError ? (
                    <BillingLoadError
                        message={t("billing.billingTab.loadLimitsError")}
                        onRetry={() => void usage.refetch()}
                    />
                ) : null}
                {showPlanCard || enforced ? (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(260px,1fr))]">
                        {showPlanCard ? (
                            <PlanSummaryCard
                                subscription={subscription.data}
                                plan={currentPlan}
                                monthlyCreditsMusd={
                                    enforced
                                        ? planMonthlyCreditsMusd(subscription.data, monthly)
                                        : null
                                }
                                isOnFreePlan={catalog.isOnFreePlan}
                                isCustomPlan={catalog.isCustomPlan}
                                selfHosted={!billingEnabled}
                                onChangePlan={
                                    billingEnabled && canEditBilling
                                        ? () => setPlanChooserOpen(true)
                                        : undefined
                                }
                                onCancel={
                                    billingEnabled && canEditBilling
                                        ? () => setCancelOpen(true)
                                        : undefined
                                }
                            />
                        ) : null}
                        {enforced ? (
                            <PlanCreditsCard
                                monthly={monthly}
                                balanceMusd={Math.max(0, enforced.spendable_musd ?? 0)}
                            />
                        ) : null}
                    </div>
                ) : null}
                {/* Pricing counts only credits, so the trace and evaluation quotas are not listed. */}
                {daily || limits.length ? (
                    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
                        {daily ? (
                            <PlanStatTile
                                label={t("billing.billingTab.dailyCredits")}
                                value={formatCredits(daily.amount_musd)}
                                note={t("billing.billingTab.dailyCreditsNote")}
                            />
                        ) : null}
                        {limits.map((limit) => (
                            <PlanStatTile
                                key={limit.key}
                                label={limit.label}
                                value={limit.value}
                                note={limit.note}
                                action={
                                    limit.key === "users" ? (
                                        <Button
                                            size="xs"
                                            variant="link"
                                            className="h-auto px-0"
                                            onClick={viewMembers}
                                        >
                                            {t("common.view")}
                                        </Button>
                                    ) : null
                                }
                            />
                        ))}
                    </div>
                ) : null}
            </div>

            {billingEnabled && canEditBilling ? (
                <BillingPaymentsSection
                    onOpenPortal={portal.open}
                    opening={portal.opening}
                    error={portal.error}
                />
            ) : null}

            <PlanChooserSheet
                open={planChooserOpen}
                onOpenChange={setPlanChooserOpen}
                projectId={projectId}
                plans={catalog.plans}
                loading={catalog.isLoading}
                currentPlan={subscription.data?.plan}
                freePlanSlug={catalog.freePlanSlug}
                isCurrentPlanCustom={catalog.isCustomPlan}
                onCancelSubscription={() => setCancelOpen(true)}
                onChanged={refresh}
            />
            <CancelSubscriptionSheet
                open={cancelOpen}
                onOpenChange={setCancelOpen}
                projectId={projectId}
                onChanged={refresh}
            />
        </div>
    )
}
