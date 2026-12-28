import {describe, expect, it} from "vitest"

import {
    getSettingsSidebarTabs,
    getSettingsTabLabel,
    isSettingsTabVisible,
    resolveSettingsTab,
    type SettingsAccess,
} from "../../src/navigation"

const baseAccess: SettingsAccess = {
    billingEnabled: true,
    canShowMcpEndpoints: true,
    canShowTools: true,
    canViewEvents: true,
    isEE: true,
    isOwner: true,
}

describe("service accounts tab", () => {
    it("shows only to a reader with view_service_accounts", () => {
        expect(isSettingsTabVisible("serviceAccounts", baseAccess)).toBe(false)
        expect(
            isSettingsTabVisible("serviceAccounts", {...baseAccess, canViewServiceAccounts: true}),
        ).toBe(true)
    })
})

describe("resolveSettingsTab", () => {
    it("falls back to workspace for unknown tabs", () => {
        expect(resolveSettingsTab("unknown", baseAccess)).toBe("workspace")
    })

    it("falls back to workspace when a tab is hidden", () => {
        expect(resolveSettingsTab("organization", {...baseAccess, isOwner: false})).toBe(
            "workspace",
        )
    })

    it("lists Access & Security and Audit Log on OSS, where they show a locked state", () => {
        const oss = {...baseAccess, isEE: false}
        expect(resolveSettingsTab("organization", oss)).toBe("organization")
        expect(resolveSettingsTab("auditLog", oss)).toBe("auditLog")
    })

    it("keeps the organizations tab reachable for members, not just owners", () => {
        // It lists every organization you belong to; ownership only gates the row actions.
        expect(resolveSettingsTab("organizationGeneral", {...baseAccess, isEE: false})).toBe(
            "organizationGeneral",
        )
        expect(resolveSettingsTab("organizationGeneral", {...baseAccess, isOwner: false})).toBe(
            "organizationGeneral",
        )
    })

    it("gates tools", () => {
        expect(resolveSettingsTab("tools", {...baseAccess, canShowTools: false})).toBe("workspace")
    })

    it("gates MCP endpoints on the deployment serving the MCP gateway", () => {
        // A deployment with AGENTA_MCP_GATEWAY_ENABLED=false refuses every MCP gateway route,
        // so the tab would list endpoints nothing can reach.
        expect(
            resolveSettingsTab("mcpEndpoints", {...baseAccess, canShowMcpEndpoints: false}),
        ).toBe("workspace")
    })

    it("keeps MCP endpoints listed while the gateway serves", () => {
        expect(resolveSettingsTab("mcpEndpoints", baseAccess)).toBe("mcpEndpoints")
    })

    it("hides the MCP endpoints tab in the sidebar when the gateway is off", () => {
        const hidden = getSettingsSidebarTabs({...baseAccess, canShowMcpEndpoints: false}).find(
            (tab) => tab.key === "mcpEndpoints",
        )

        expect(hidden?.isHidden).toBe(true)
    })

    it("keeps personal preferences available in OSS", () => {
        const ossAccess = {...baseAccess, isEE: false, isOwner: false}

        expect(resolveSettingsTab("preferences", ossAccess)).toBe("preferences")
        expect(resolveSettingsTab("account", ossAccess)).toBe("workspace")
    })
})

describe("settings sidebar scopes", () => {
    it("shows the credits view only where the organization's wallet is enforced", () => {
        expect(isSettingsTabVisible("credits", {...baseAccess, walletsEnabled: true})).toBe(false)
        expect(
            isSettingsTabVisible("credits", {
                ...baseAccess,
                walletsEnabled: true,
                walletEnforced: true,
            }),
        ).toBe(true)
        expect(getSettingsTabLabel("credits", baseAccess)).toBe("Credits")
    })
})

describe("tabs a role cannot read", () => {
    it("hides Analytics when the reader may not read trace content", () => {
        expect(isSettingsTabVisible("analytics", {...baseAccess, canViewAnalytics: false})).toBe(
            false,
        )
        expect(isSettingsTabVisible("analytics", {...baseAccess, canViewAnalytics: true})).toBe(
            true,
        )
    })

    it("keeps Analytics visible for a host that says nothing about it", () => {
        expect(isSettingsTabVisible("analytics", baseAccess)).toBe(true)
    })

    it("shows the plan page to a non-owner who may read billing", () => {
        expect(
            isSettingsTabVisible("billing", {
                ...baseAccess,
                isOwner: false,
                canViewBilling: true,
            }),
        ).toBe(true)
    })

    it("falls back to the owner check for a host that says nothing about billing", () => {
        expect(isSettingsTabVisible("billing", {...baseAccess, isOwner: false})).toBe(false)
    })
})

describe("license tab", () => {
    it("shows only to an instance admin of a deployment without billing", () => {
        const selfHosted = {...baseAccess, billingEnabled: false}
        expect(isSettingsTabVisible("license", {...selfHosted, isInstanceAdmin: true})).toBe(true)
        expect(isSettingsTabVisible("license", {...selfHosted, isInstanceAdmin: false})).toBe(false)
        expect(isSettingsTabVisible("license", selfHosted)).toBe(false)
        expect(isSettingsTabVisible("license", {...baseAccess, isInstanceAdmin: true})).toBe(false)
        expect(getSettingsTabLabel("license", baseAccess)).toBe("License")
    })
})
