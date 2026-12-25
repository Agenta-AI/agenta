/**
 * Changes to the drive list of an agent configuration (`parameters.agent`): attach a drive, change
 * its access, remove it. Each takes the agent configuration and returns the next one; the caller
 * writes it to the draft, and the agent's Save commits it.
 */
import {agentDriveConfig, type DriveAccess, type DriveEntry} from "./drives"

/** An agent lists at most this many drives (SDK `MAX_AGENT_DRIVES`); a save with more fails. */
export const MAX_AGENT_DRIVES = 8

type AgentConfig = Record<string, unknown>

const configOf = (agent: AgentConfig) => agentDriveConfig({agent})

/**
 * Add `entry` to the agent's drives. A configuration without a `drives` list has only its legacy
 * home drive: the first attach writes the list with that drive kept first, read and write, and
 * names it `home_drive`, also when `entry` is that drive. An entry whose slug is already listed
 * changes nothing.
 */
export const attachAgentDrive = (
    agent: AgentConfig,
    entry: DriveEntry,
    legacyHomeSlug: string | null,
): AgentConfig => {
    const config = configOf(agent)
    if (config) {
        if (config.entries.some((e) => e.slug === entry.slug)) return agent
        return {...agent, drives: [...config.entries, entry]}
    }
    if (!legacyHomeSlug) return {...agent, drives: [entry]}
    if (legacyHomeSlug === entry.slug)
        return {
            ...agent,
            drives: [{slug: legacyHomeSlug, access: "read-write"}],
            home_drive: legacyHomeSlug,
        }
    return {
        ...agent,
        drives: [{slug: legacyHomeSlug, access: "read-write"}, entry],
        home_drive: legacyHomeSlug,
    }
}

/** Set the access of the listed drive `slug`. The home drive stays read and write. */
export const setAgentDriveAccess = (
    agent: AgentConfig,
    slug: string,
    access: DriveAccess,
): AgentConfig => {
    const config = configOf(agent)
    if (!config || slug === config.homeSlug) return agent
    return {
        ...agent,
        drives: config.entries.map((e) => (e.slug === slug ? {...e, access} : e)),
    }
}

/** Remove the listed drive `slug`. The home drive is never removed here. */
export const removeAgentDrive = (agent: AgentConfig, slug: string): AgentConfig => {
    const config = configOf(agent)
    if (!config || slug === config.homeSlug) return agent
    return {...agent, drives: config.entries.filter((e) => e.slug !== slug)}
}
