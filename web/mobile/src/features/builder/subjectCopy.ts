import type {CatalogKey} from "@agenta/i18n"
import type builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"

import type {BuilderItemKind, BuilderListKind, BuilderSubject} from "./pageContext"

type AskKey = CatalogKey<typeof builderAskCatalog>

/** A ready request of a new chat: its title, the line under it and the text it puts in the composer. */
export interface AskRequest {
    title: AskKey
    line: AskKey
    request: AskKey
}

interface SubjectCopy {
    question: AskKey
    intro: AskKey
    requests: readonly AskRequest[]
}

const request = (title: AskKey): AskRequest => ({
    title,
    line: `${title}Line` as AskKey,
    request: `${title}Request` as AskKey,
})

/** The new-chat text of every subject but an agent (the agent keeps the builder panel's own). */
export const SUBJECT_COPY: Record<Exclude<BuilderSubject["kind"], "agent">, SubjectCopy> = {
    skill: {
        question: "builder.ask.itemQuestion",
        intro: "builder.ask.skillIntro",
        requests: [
            request("builder.ask.skillImprove"),
            request("builder.ask.skillUsage"),
            request("builder.ask.skillExplain"),
        ],
    },
    automation: {
        question: "builder.ask.itemQuestion",
        intro: "builder.ask.automationIntro",
        requests: [
            request("builder.ask.automationSchedule"),
            request("builder.ask.automationRuns"),
            request("builder.ask.automationExplain"),
        ],
    },
    skills: {
        question: "builder.ask.skillsQuestion",
        intro: "builder.ask.skillsIntro",
        requests: [
            request("builder.ask.skillsCreate"),
            request("builder.ask.skillsOverlap"),
            request("builder.ask.skillsUnused"),
        ],
    },
    automations: {
        question: "builder.ask.automationsQuestion",
        intro: "builder.ask.automationsIntro",
        requests: [
            request("builder.ask.automationsCreate"),
            request("builder.ask.automationsFailed"),
            request("builder.ask.automationsReview"),
        ],
    },
    agents: {
        question: "builder.ask.agentsQuestion",
        intro: "builder.ask.agentsIntro",
        requests: [
            request("builder.ask.agentsCreate"),
            request("builder.ask.agentsReview"),
            request("builder.ask.agentsExplain"),
        ],
    },
    sessions: {
        question: "builder.ask.sessionsQuestion",
        intro: "builder.ask.sessionsIntro",
        requests: [
            request("builder.ask.sessionsFailed"),
            request("builder.ask.sessionsSummary"),
            request("builder.ask.sessionsImprove"),
        ],
    },
    connections: {
        question: "builder.ask.connectionsQuestion",
        intro: "builder.ask.connectionsIntro",
        requests: [
            request("builder.ask.connectionsCheck"),
            request("builder.ask.connectionsUsage"),
            request("builder.ask.connectionsSuggest"),
        ],
    },
}

/** A list's chip label and, where the list offers one, the picker of one of its items. */
export const LIST_COPY: Record<
    BuilderListKind,
    {
        all: AskKey
        pick?: {
            item: BuilderItemKind
            heading: AskKey
            search: AskKey
            none: AskKey
            noMatch: AskKey
            failed: AskKey
        }
    }
> = {
    skills: {
        all: "builder.ask.allSkills",
        pick: {
            item: "skill",
            heading: "builder.ask.pickSkill",
            search: "builder.ask.searchSkills",
            none: "builder.ask.noSkills",
            noMatch: "builder.ask.noSkillMatches",
            failed: "builder.ask.skillsFailedToLoad",
        },
    },
    automations: {
        all: "builder.ask.allAutomations",
        pick: {
            item: "automation",
            heading: "builder.ask.pickAutomation",
            search: "builder.ask.searchAutomations",
            none: "builder.ask.noAutomations",
            noMatch: "builder.ask.noAutomationMatches",
            failed: "builder.ask.automationsFailedToLoad",
        },
    },
    agents: {
        all: "builder.ask.allAgents",
        pick: {
            item: "agent",
            heading: "builder.ask.pickAgent",
            search: "builder.ask.searchAgents",
            none: "builder.ask.noAgents",
            noMatch: "builder.ask.noAgentMatches",
            failed: "builder.ask.agentsFailedToLoad",
        },
    },
    sessions: {
        all: "builder.ask.allSessions",
        pick: {
            item: "session",
            heading: "builder.ask.pickSession",
            search: "builder.ask.searchSessions",
            none: "builder.ask.noSessions",
            noMatch: "builder.ask.noSessionMatches",
            failed: "builder.ask.sessionsFailedToLoad",
        },
    },
    connections: {all: "builder.ask.allConnections"},
}

export const isListSubject = (
    subject: BuilderSubject,
): subject is Extract<BuilderSubject, {kind: BuilderListKind}> => !("id" in subject)
