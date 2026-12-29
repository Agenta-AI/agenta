import type {ReactNode} from "react"

import {isBillingEnabled} from "@agenta/shared/api"
import {FolderSimpleIcon, KeyIcon, UserIcon} from "@agenta/ui/icons"
import {
    Broadcast,
    Buildings,
    Certificate,
    ChartLine,
    ClockCounterClockwise,
    Coins,
    Cpu,
    CreditCard,
    HardDrive,
    HardDrives,
    Plugs,
    Receipt,
    Robot,
    ShieldCheck,
    SlidersHorizontal,
    UsersThree,
    Vault,
    WebhooksLogo,
} from "@phosphor-icons/react"

import type {SettingsTabKey} from "./navigation"

/** The one tab→icon map. A new tab fails the exhaustive check here until it has an icon. */
export const getSettingsSidebarIcon = (key: SettingsTabKey): ReactNode => {
    switch (key) {
        case "apiKeys":
            return <KeyIcon size={16} />
        case "drives":
            return <HardDrive size={16} />
        case "serviceAccounts":
            return <Robot size={16} />
        case "secrets":
            return <Vault size={16} />
        case "llms":
            return <Cpu size={16} />
        case "analytics":
            return <ChartLine size={16} />
        case "tools":
            return <Plugs size={16} />
        case "channels":
            return <Broadcast size={16} />
        case "webhooks":
            return <WebhooksLogo size={16} />
        case "mcpEndpoints":
            return <HardDrives size={16} />
        case "workspace":
            return <UsersThree size={16} />
        case "organizationGeneral":
            return <Buildings size={16} />
        case "organization":
            return <ShieldCheck size={16} />
        case "auditLog":
            return <ClockCounterClockwise size={16} />
        case "license":
            return <Certificate size={16} />
        case "billing":
            return isBillingEnabled() ? <CreditCard size={16} /> : <Receipt size={16} />
        case "credits":
            return <Coins size={16} />
        case "account":
            return <UserIcon size={16} />
        case "preferences":
            return <SlidersHorizontal size={16} />
        case "projects":
            return <FolderSimpleIcon size={16} />
        default: {
            const exhaustiveCheck: never = key
            return exhaustiveCheck
        }
    }
}
