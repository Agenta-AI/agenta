import type {ConfigTab} from "../agent-layout/agentPanelState"

/**
 * The tabs of the agent's Configuration page (`?view=configuration&tab=<tab>`): the right panel's
 * Configuration tabs without Channels and Automations, which are pages of their own.
 */
export type ConfigurationTab = Exclude<ConfigTab, "channels" | "automations">
export const CONFIGURATION_TABS: readonly ConfigurationTab[] = ["agent", "access"]

export const isConfigurationTab = (value: unknown): value is ConfigurationTab =>
    CONFIGURATION_TABS.includes(value as ConfigurationTab)
