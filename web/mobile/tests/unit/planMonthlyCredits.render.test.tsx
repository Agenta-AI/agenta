// @vitest-environment jsdom
/**
 * The plan card's monthly credits come from the current plan. The wallet's grant keeps the old
 * plan's amount until the renewal, so it must not win after a change in the middle of a period.
 */
import type {BillingPlanOption, BillingSubscription} from "@agenta/settings-ui"
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {planMonthlyCreditsMusd} from "@/features/settings/billingFormat"
import {PlanSummaryCard} from "@/features/settings/PlanSummaryCard"

afterEach(cleanup)

const STARTER_GRANT = {amount_musd: 29_000_000}

const card = (subscription: BillingSubscription, plan: Partial<BillingPlanOption>) =>
    render(
        <PlanSummaryCard
            subscription={subscription}
            plan={{description: "", features: [], plan: subscription.plan, title: "", ...plan}}
            monthlyCreditsMusd={planMonthlyCreditsMusd(subscription, STARTER_GRANT)}
            isOnFreePlan={false}
            isCustomPlan={false}
        />,
    )

describe("the plan card's monthly credits", () => {
    it("shows the new plan's credits right after an upgrade", () => {
        card({plan: "cloud_v0_business", monthly_credits_musd: 320_000_000}, {title: "Business"})
        expect(screen.queryByText("32,000 credits a month")).not.toBeNull()
        expect(screen.queryByText("2,900 credits a month")).toBeNull()
    })

    it("does not show the old plan's credits after a move to a plan with none", () => {
        card({plan: "cloud_v0_hobby", monthly_credits_musd: 0}, {title: "Hobby"})
        expect(screen.queryByText(/credits a month/)).toBeNull()
    })

    it("keeps the grant's amount for an API that does not send the plan's credits", () => {
        card({plan: "cloud_v0_pro"}, {title: "Starter"})
        expect(screen.queryByText("2,900 credits a month")).not.toBeNull()
    })

    it("has no amount with no plan credits and no grant", () => {
        expect(planMonthlyCreditsMusd({plan: "cloud_v0_pro"}, null)).toBeNull()
        expect(planMonthlyCreditsMusd(undefined, null)).toBeNull()
    })
})
