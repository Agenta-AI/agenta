// @vitest-environment jsdom
import {act, type ComponentProps} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const state = vi.hoisted(() => ({
    capture: vi.fn(),
    captureIntent: vi.fn(),
    pending: true,
    invited: false,
    telemetry: null as {enabled: boolean; groups: {instance: string} | null} | null,
    replace: vi.fn(),
    endOnboarding: vi.fn(),
    flow: null as Record<string, (...args: never[]) => unknown> | null,
    createInput: null as null | {
        onCreated?: (agent: {appId: string; revisionId: string}) => void
    },
    handedOff: true,
    billing: false,
    dismissOffer: vi.fn(),
    license: {
        isInstanceAdmin: true,
        data: {license: null} as {license: unknown; registration_offer_dismissed?: boolean},
    },
    templates: [
        {key: "lead-qualifier", name: "Lead qualifier", category: "Sales"},
    ] as readonly unknown[],
}))

vi.mock("@/features/analytics/client", () => ({
    capture: state.capture,
    captureIntent: state.captureIntent,
    isCloudTelemetry: (telemetry: {enabled: boolean; groups: unknown}) =>
        telemetry.enabled && telemetry.groups === null,
}))
vi.mock("@/features/analytics/useInstanceTelemetry", () => ({
    useInstanceTelemetry: () => state.telemetry,
}))
vi.mock("@/features/onboarding/OnboardingFlow", () => ({
    OnboardingFlow: (props: Record<string, (...args: never[]) => unknown>) => {
        state.flow = props
        return null
    },
}))
vi.mock("@/features/onboarding/RegistrationOffer", () => ({RegistrationOffer: () => null}))
vi.mock("@/features/settings/useInstanceLicense", () => ({
    useInstanceLicense: () => state.license,
    // Like the real hook: the cached license says dismissed, and the instance is told.
    useDismissRegistrationOffer: (projectId: string) => () => {
        state.license = {
            ...state.license,
            data: {...state.license.data, registration_offer_dismissed: true},
        }
        void state.dismissOffer(projectId)
    },
}))
vi.mock("@/features/onboarding/onboardingPending", () => ({
    endOnboarding: state.endOnboarding,
    isOnboardingPending: () => state.pending,
    isOnboardingInvited: () => state.invited,
}))
vi.mock("@/features/onboarding/useOnboardingModel", () => ({
    useOnboardingModel: () => ({}),
}))
vi.mock("@/features/onboarding/useSeedToolConnections", () => ({
    useSeedToolConnections: vi.fn(),
}))
vi.mock("@/features/onboarding/onboardingDraft", () => ({onboardingDraftKey: () => "draft"}))
vi.mock("@/features/onboarding/onboardingApps", () => ({connectedApps: () => new Set()}))
vi.mock("@/features/onboarding/onboardingConfig", async () => {
    const {atom} = await import("jotai")
    return {draftConfigurationAtom: () => atom(null), onboardingConfiguration: () => ({})}
})
vi.mock("@/features/agents/useNewAgentAction", () => ({
    useNewAgentAction: () => ({
        creating: false,
        error: null,
        createFromPrompt: (input: typeof state.createInput) => {
            state.createInput = input
            return Promise.resolve(state.handedOff)
        },
    }),
}))
vi.mock("@agenta/chat/hooks", () => ({
    stagedFilesToParts: vi.fn(),
    useComposerAttachments: () => ({
        files: [],
        clearAttachments: vi.fn(),
        restoreAttachments: vi.fn(),
    }),
}))
vi.mock("@agenta/entities/gatewayTool", () => ({
    useToolConnectionsQuery: () => ({connections: [], isLoading: false, error: null}),
}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        agentIconAtomFamily: () => atom(null),
        agentTemplateByKey: (templates: readonly {key: string}[], key: string) =>
            templates.find((template) => template.key === key),
        agentTemplatesAtom: atom(state.templates),
        agentTemplatesStatusAtom: atom("ready"),
        refetchAgentTemplatesAtom: atom(null, () => undefined),
        workflowMolecule: {actions: {updateConfiguration: atom(null, () => undefined)}},
    }
})
vi.mock("@agenta/shared/api/env", () => ({
    isBillingEnabled: () => state.billing,
    isToolsEnabled: () => false,
    isWalletsEnabled: () => false,
}))
vi.mock("@agenta/shared/analytics", () => ({
    classifyAgentIntent: () => "research",
}))
vi.mock("@agenta/ui/agent-icon", () => ({
    loadAgentIconCatalog: () => Promise.resolve([]),
}))
vi.mock("next/router", () => ({useRouter: () => ({replace: state.replace})}))
vi.mock("@/lib/ids", () => ({newId: () => "session-1"}))

const {OnboardingFlowHost} = await import("@/features/onboarding/OnboardingFlowHost")

;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const draft = {
    answers: {persona: "Marketing", size: "51-200", source: "GitHub"},
    category: "recommended",
    agent: {name: "", icon: {icon: "a", color: "b"}, firstMessage: ""},
    completed: [],
}

let root: Root | undefined
let rendered: ComponentProps<typeof OnboardingFlowHost> | undefined

const rerender = () => act(() => root!.render(<OnboardingFlowHost {...rendered!} />))

const mount = () => {
    root = createRoot(document.createElement("div"))
    const props: ComponentProps<typeof OnboardingFlowHost> = {
        base: "/w/w/p/p",
        projectId: "p",
        entityId: "entity-1",
        userId: "user-1",
        userEmail: "person@example.com",
        homeUrl: "/home",
    }
    rendered = props
    rerender()
}

/** The registration step's props while the flow shows it in place of the next step. */
const offer = () =>
    (state.flow?.interstitial as unknown as {props: Record<string, unknown>} | undefined)?.props

const flow = () =>
    state.flow as unknown as ComponentProps<
        typeof import("@/features/onboarding/OnboardingFlow").OnboardingFlow
    >

const surveyEvents = () => state.capture.mock.calls.filter(([event]) => event === "survey sent")

beforeEach(() => {
    state.pending = true
    state.invited = false
    state.telemetry = {enabled: true, groups: null}
    state.replace.mockClear()
    state.endOnboarding.mockClear()
    state.capture.mockClear()
    state.captureIntent.mockClear()
    state.billing = false
    state.dismissOffer.mockReset().mockResolvedValue(undefined)
    state.license = {isInstanceAdmin: true, data: {license: null}}
    state.createInput = null
    state.handedOff = true
    window.localStorage.clear()
})

afterEach(() => {
    if (root) act(() => root!.unmount())
    root = undefined
})

describe("the onboarding's PostHog events", () => {
    it("sends the signup survey on the last question, and on no other step", () => {
        mount()
        for (const step of ["persona", "size"] as const) flow().onStepCompleted(step, draft)
        expect(surveyEvents()).toEqual([])

        flow().onStepCompleted("source", draft)
        expect(surveyEvents()).toHaveLength(1)
        expect(surveyEvents()[0][1]).toMatchObject({
            $survey_id: "019f3812-8ce3-0000-1123-8c254a48750d",
        })

        flow().onStepCompleted("credits", draft)
        expect(surveyEvents()).toHaveLength(1)
    })

    it("sends the self-hosted survey without the email answer", () => {
        state.telemetry = {enabled: true, groups: {instance: "instance-1"}}
        mount()
        flow().onStepCompleted("source", draft)
        expect(surveyEvents()).toHaveLength(1)
        expect(JSON.stringify(surveyEvents())).not.toContain("person@example.com")
        expect(surveyEvents()[0][1]).not.toHaveProperty(
            "$survey_response_d6c2d8aa-d624-4736-a71b-25fe0b74d0e9",
        )
    })

    it("sends a self-hosted write-in with the typed line", () => {
        state.telemetry = {enabled: true, groups: {instance: "instance-1"}}
        mount()
        const typed = {...draft, answers: {...draft.answers, persona: "Other: Ada at Example Corp"}}
        flow().onStepCompleted("source", typed)
        expect(surveyEvents()[0][1]).toMatchObject({
            "$survey_response_d71aec24-7e9b-4d89-9cd7-c8f366693367": "Ada at Example Corp",
        })
        expect(JSON.stringify(surveyEvents())).not.toContain("person@example.com")
    })

    it("asks an invited person the questions only, then opens the project", () => {
        state.invited = true
        mount()
        expect(flow().steps).toEqual(["persona", "size", "source"])
        flow().onStepCompleted("source", draft)
        expect(surveyEvents()).toHaveLength(1)
        flow().onQuestionsDone?.()
        expect(state.endOnboarding).toHaveBeenCalledWith("user-1")
        expect(state.replace).toHaveBeenCalledWith("/home")
    })

    it("keeps the full flow for a new account with no invite", () => {
        mount()
        expect(flow().steps).toEqual(["persona", "size", "source", "credits", "templates"])
        expect(flow().onQuestionsDone).toBeUndefined()
    })

    it("sends nothing from a preview", () => {
        state.pending = false
        mount()
        flow().onStepCompleted("source", draft)
        flow().onSkip()
        expect(state.capture).not.toHaveBeenCalledWith("survey sent", expect.anything())
        expect(state.captureIntent).not.toHaveBeenCalled()
    })

    it("reports a template pick as the first agent's intent", async () => {
        mount()
        await act(() =>
            flow().onCreate({
                name: "Lead qualifier",
                firstMessage: "",
                templateKey: "lead-qualifier",
                icon: {icon: "a", color: "b"},
                apps: [],
            }),
        )
        expect(state.captureIntent).toHaveBeenCalledWith(
            expect.objectContaining({source: "template", intentValue: "Sales"}),
        )
    })

    it("reports a typed first message by its keyword group, never its text", async () => {
        mount()
        await act(() =>
            flow().onCreate({
                name: "",
                firstMessage: "summarize my inbox",
                templateKey: null,
                icon: {icon: "a", color: "b"},
                apps: [],
            }),
        )
        expect(state.captureIntent).toHaveBeenCalledWith({
            source: "composer",
            intentValue: "research",
        })
    })

    const typed = {
        name: "",
        firstMessage: "Summarize my unread email every morning",
        templateKey: null,
        icon: {icon: "a", color: "b"},
        apps: [],
    }

    it("keeps onboarding when the hand-off to the builder fails", async () => {
        state.handedOff = false
        mount()
        await act(() => flow().onCreate(typed))
        expect(state.endOnboarding).not.toHaveBeenCalled()
    })

    it("hands a typed request off with no draft agent yet", async () => {
        mount()
        rendered = {...rendered!, entityId: null}
        rerender()
        expect(await act(() => flow().onCreate(typed))).toBe(true)
    })

    it("ends onboarding at the hand-off and reports a created agent only for a template", async () => {
        mount()
        await act(() => flow().onCreate(typed))
        expect(state.capture).toHaveBeenCalledWith("onboarding_create_clicked", undefined)
        expect(state.endOnboarding).toHaveBeenCalledWith("user-1")
        // A typed request creates no agent; the event fires only when a template created one.
        expect(state.capture).not.toHaveBeenCalledWith(
            "onboarding_agent_created",
            expect.anything(),
        )
        state.createInput?.onCreated?.({appId: "agent-1", revisionId: "rev-1"})
        expect(state.capture).toHaveBeenCalledWith("onboarding_agent_created", {
            revision_id: "rev-1",
        })
    })

    it("stores the persona answer for this user in local storage", () => {
        mount()
        act(() => flow().onAnswer?.("persona", "Engineer (AI, SWE, ML)"))
        act(() => flow().onAnswer?.("size", "Solo"))
        expect(window.localStorage.getItem("agenta:onboarding:persona:user-1")).toBe(
            "Engineer (AI, SWE, ML)",
        )
        expect(window.localStorage.length).toBe(1)
    })

    it("reports Skip for now as skipped", () => {
        mount()
        flow().onSkip()
        expect(state.captureIntent).toHaveBeenCalledWith({source: "skipped"})
    })
})

describe("the registration step after the survey", () => {
    it("shows in place of the next step for the instance admin with no key", () => {
        mount()
        act(() => flow().onStepCompleted("size", draft))
        expect(offer()).toBeUndefined()

        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toMatchObject({
            largeCompany: true,
            email: "person@example.com",
            survey: {role: "Marketing", team_size: "51-200", heard_from: "GitHub"},
        })
        // Shown is not answered: the instance flag is set only by Skip or Continue.
        expect(state.dismissOffer).not.toHaveBeenCalled()
    })

    it("stays away when the instance already has a key", () => {
        state.license = {isInstanceAdmin: true, data: {license: {key_id: "k"}}}
        mount()
        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toBeUndefined()
    })

    it("shows when the license answer arrives after the survey", () => {
        state.license = {isInstanceAdmin: false, data: {license: null}}
        mount()
        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toBeUndefined()

        state.license = {isInstanceAdmin: true, data: {license: null}}
        rerender()
        expect(offer()).toBeDefined()
    })

    it("stays away when a late license answer says it was dismissed", () => {
        state.license = {isInstanceAdmin: false, data: {license: null}}
        mount()
        act(() => flow().onStepCompleted("source", draft))
        state.license = {
            isInstanceAdmin: true,
            data: {license: null, registration_offer_dismissed: true},
        }
        rerender()
        expect(offer()).toBeUndefined()
    })

    it("does not show again once the instance has it dismissed", () => {
        mount()
        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toBeDefined()
        act(() => (offer()!.onSkip as () => void)())
        expect(state.dismissOffer).toHaveBeenCalledWith("p")
        // The real hook updates the cached license, which renders the host again.
        rerender()
        expect(offer()).toBeUndefined()

        act(() => root!.unmount())
        mount()
        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toBeUndefined()
    })

    // The credits dot says Register only where the offer takes that step (#8242 named it
    // Register on every self-hosted instance, also where a paid key leaves the agent setup).
    it.each([
        ["self-hosted admin with no key", false, true, null, true],
        ["self-hosted admin with a key", false, true, {key_id: "k"}, false],
        ["self-hosted member who is not the admin", false, false, null, false],
        ["cloud", true, true, null, false],
    ])("marks the credits step as registration for a %s", (_, billing, admin, key, expected) => {
        state.billing = billing
        state.license = {isInstanceAdmin: admin, data: {license: key}}
        mount()
        expect(flow().registrationStep).toBe(expected)
    })

    it("stops marking the credits step as registration once the offer is dismissed", () => {
        state.license = {
            isInstanceAdmin: true,
            data: {license: null, registration_offer_dismissed: true},
        }
        mount()
        expect(flow().registrationStep).toBe(false)
    })

    it("stays away for a user who is not the instance admin", () => {
        state.license = {isInstanceAdmin: false, data: {license: null}}
        mount()
        act(() => flow().onStepCompleted("source", draft))
        expect(offer()).toBeUndefined()
    })
})
