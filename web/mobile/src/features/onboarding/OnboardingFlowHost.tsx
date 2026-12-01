import {useEffect, useMemo, useRef, useState} from "react"

import {stagedFilesToParts, useComposerAttachments} from "@agenta/chat/hooks"
import {useToolConnectionsQuery} from "@agenta/entities/gatewayTool"
import {
    agentIconAtomFamily,
    agentTemplateByKey,
    agentTemplatesAtom,
    agentTemplatesStatusAtom,
    refetchAgentTemplatesAtom,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {classifyAgentIntent} from "@agenta/shared/analytics"
import {isBillingEnabled, isToolsEnabled, isWalletsEnabled} from "@agenta/shared/api/env"
import {loadAgentIconCatalog} from "@agenta/ui/agent-icon"
import {useAtomValue, useSetAtom, useStore} from "jotai"
import {useRouter} from "next/router"

import {capture, captureIntent, isCloudTelemetry} from "@/features/analytics/client"
import {useInstanceTelemetry} from "@/features/analytics/useInstanceTelemetry"
import {newId} from "@/lib/ids"

import {useNewAgentAction} from "../agents/useNewAgentAction"
import {type RegistrationSurvey} from "../settings/licenseApi"
import {useDismissRegistrationOffer, useInstanceLicense} from "../settings/useInstanceLicense"

import {connectedApps} from "./onboardingApps"
import type {OnboardingCatalog} from "./onboardingChoices"
import {draftConfigurationAtom, onboardingConfiguration} from "./onboardingConfig"
import {
    onboardingDraftKey,
    type FirstAgentInput,
    type OnboardingDraft,
    type OnboardingIconPick,
} from "./onboardingDraft"
import {OnboardingFlow} from "./OnboardingFlow"
import {endOnboarding, isOnboardingInvited, isOnboardingPending} from "./onboardingPending"
import {storeOnboardingPersona} from "./onboardingPersona"
import {personProperties, signupSurveyProperties} from "./onboardingQuestions"
import {
    isFixedStep,
    onboardingSteps,
    REGISTRATION_HEADING_ID,
    stepIndex,
    type OnboardingStep,
} from "./onboardingRoute"
import {RegistrationOffer} from "./RegistrationOffer"
import {isLargeCompany, shouldOfferRegistration} from "./registrationOfferRules"
import {registrationSurvey} from "./registrationSurvey"
import {useOnboardingModel} from "./useOnboardingModel"
import {useSeedToolConnections} from "./useSeedToolConnections"

/** Wires the flow to the draft agent, the catalog, analytics, and the shared create path. */
export const OnboardingFlowHost = ({
    base,
    projectId,
    entityId,
    userId,
    userEmail,
    homeUrl,
}: {
    base: string
    projectId: string
    /** The local draft agent a template loads over; `null` while it is still being minted. */
    entityId: string | null
    userId: string | null
    /** Answers the signup survey's email question on cloud. */
    userEmail: string | null
    /** Where Skip leads. */
    homeUrl: string
}) => {
    // Without a pending mark the page is a preview: no analytics and no tool seeding.
    const [preview] = useState(() => !userId || !isOnboardingPending(userId))
    // An account that joined through an invite answers the questions and goes to the project.
    const [invited] = useState(() => !preview && !!userId && isOnboardingInvited(userId))
    const router = useRouter()
    const templates = useAtomValue(agentTemplatesAtom)
    const templatesStatus = useAtomValue(agentTemplatesStatusAtom)
    const refetchTemplates = useSetAtom(refetchAgentTemplatesAtom)
    const catalog = useMemo<OnboardingCatalog>(
        () => ({templates, status: templatesStatus, retry: () => refetchTemplates()}),
        [templates, templatesStatus, refetchTemplates],
    )
    const autoModel = useOnboardingModel(entityId, projectId)
    // The wallet is behind its own flag; without it the credits step offers only a plan or a key.
    const walletsEnabled = useMemo(() => isWalletsEnabled(), [])
    const model = useMemo(
        () => (walletsEnabled ? autoModel : {...autoModel, credits: null}),
        [walletsEnabled, autoModel],
    )
    const steps = useMemo(
        () =>
            invited ? onboardingSteps().filter((step) => !isFixedStep(step)) : onboardingSteps(),
        [invited],
    )
    const configuration = useAtomValue(useMemo(() => draftConfigurationAtom(entityId), [entityId]))
    const updateConfiguration = useSetAtom(workflowMolecule.actions.updateConfiguration)
    const toolsEnabled = useMemo(() => isToolsEnabled(), [])
    const connectionsQuery = useToolConnectionsQuery()
    const {connections} = connectionsQuery
    const apps = useMemo(() => connectedApps(connections), [connections])
    useSeedToolConnections({
        enabled: toolsEnabled && !preview && !invited,
        connections,
        loaded: !connectionsQuery.isLoading && !connectionsQuery.error,
    })
    const newAgent = useNewAgentAction(base)
    // Files stage against a session id before the agent exists, as on Home.
    const [sessionId] = useState(newId)
    const attachments = useComposerAttachments({sessionId})
    const store = useStore()
    const draftKey = onboardingDraftKey(userId ?? "anonymous")
    const license = useInstanceLicense(projectId)
    // Set when the survey ends; the offer opens once the license answer allows it, even late.
    const [survey, setSurvey] = useState<{
        largeCompany: boolean
        answers: RegistrationSurvey
    } | null>(null)
    // The instance flag is the one state: Skip or Continue sets it, so the offer closes here
    // and the offer after an upgrade never asks again, in any browser.
    const offersRegistration =
        !preview &&
        !invited &&
        Boolean(license.data) &&
        !license.data?.registration_offer_dismissed &&
        shouldOfferRegistration({
            selfHosted: !isBillingEnabled(),
            isInstanceAdmin: license.isInstanceAdmin,
            hasKey: Boolean(license.data?.license),
        })
    const offerOpen = survey !== null && offersRegistration
    const closeOffer = useDismissRegistrationOffer(projectId)
    const telemetry = useInstanceTelemetry(userId)
    // Self-hosted surveys go out without the email answer.
    const surveyEmail = telemetry && isCloudTelemetry(telemetry) ? userEmail : null
    const track = (event: string, properties?: Record<string, unknown>) => {
        if (!preview) capture(event, properties)
    }

    const startedRef = useRef(false)
    useEffect(() => {
        if (preview || startedRef.current) return
        startedRef.current = true
        capture("onboarding_started")
    }, [preview])

    const applyIcon = async (appId: string, pick: OnboardingIconPick) => {
        const glyph = (await loadAgentIconCatalog()).find((item) => item.name === pick.icon)
        if (glyph) {
            await store.set(agentIconAtomFamily(appId), {
                icon: glyph.name,
                color: pick.color,
                path: glyph.path,
            })
        }
    }

    const onStepCompleted = (step: OnboardingStep, draft: OnboardingDraft) => {
        track("onboarding_step_completed", {
            step: stepIndex(step) + 1,
            step_key: step,
            $set: personProperties(draft.answers),
        })
        if (step === steps.findLast((shown) => !isFixedStep(shown))) {
            track("survey sent", signupSurveyProperties(draft.answers, surveyEmail))
            if (!preview && !invited) {
                setSurvey({
                    largeCompany: isLargeCompany(draft.answers),
                    answers: registrationSurvey(draft.answers),
                })
            }
        }
    }

    const trackIntent = (templateKey: string | null, firstMessage: string) => {
        if (preview) return
        const template = templateKey ? agentTemplateByKey(templates, templateKey) : undefined
        if (template) {
            captureIntent({
                source: "template",
                properties: {
                    template: template.name,
                    templateId: template.key,
                    templateCategory: template.category,
                    surface: "onboarding",
                },
                intentValue: template.category || template.name,
            })
        } else {
            captureIntent({source: "composer", intentValue: classifyAgentIntent(firstMessage)})
        }
    }

    const onCreate = async ({
        name,
        firstMessage,
        icon,
        apps: chosenApps,
        templateKey,
    }: FirstAgentInput) => {
        // Only a template loads over the configured draft; a typed request creates no agent.
        if (templateKey) {
            if (!entityId) return false
            updateConfiguration(
                entityId,
                onboardingConfiguration(configuration ?? {}, {apps: chosenApps, connections}),
            )
        }
        track("onboarding_create_clicked")
        trackIntent(templateKey ?? null, firstMessage)
        const staged = attachments.files
        const parts = staged.length > 0 ? stagedFilesToParts(staged, sessionId) : undefined
        // Cleared before the hand-off: the builder page seeds its tray from this session's store.
        attachments.clearAttachments(staged.map((file) => file.uid))
        // A template's package sets its own name, instructions, tools, trigger and model. A typed
        // request creates no agent: the builder does, so only a template reports a created agent.
        const handedOff = await newAgent.createFromPrompt({
            text: firstMessage,
            name: name || undefined,
            entityId: entityId ?? undefined,
            templateKey: templateKey ?? undefined,
            sessionId,
            parts,
            onCreated: (agent) => {
                track("onboarding_agent_created", {revision_id: agent.revisionId})
                void applyIcon(agent.appId, icon).catch(() => undefined)
            },
        })
        // Onboarding ends once the builder page has opened; a failed hand-off keeps it.
        if (handedOff && userId) endOnboarding(userId)
        if (!handedOff) attachments.restoreAttachments(staged)
        return handedOff
    }

    const onQuestionsDone = () => {
        if (userId) endOnboarding(userId)
        void router.replace(homeUrl)
    }

    const onSkip = () => {
        track("onboarding_skipped", {step: stepIndex("templates") + 1, step_key: "templates"})
        if (!preview) captureIntent({source: "skipped"})
        if (userId) endOnboarding(userId)
        void router.replace(homeUrl)
    }

    return (
        <OnboardingFlow
            onboardingPath={`${base}/onboarding`}
            draftKey={draftKey}
            steps={steps}
            catalog={catalog}
            model={model}
            connectedApps={apps}
            creating={newAgent.creating}
            error={newAgent.error}
            attachments={attachments}
            onStepCompleted={onStepCompleted}
            onAnswer={(question, value) => {
                if (userId && question === "persona") storeOnboardingPersona(userId, value)
            }}
            onQuestionsDone={invited ? onQuestionsDone : undefined}
            onCreate={onCreate}
            onSkip={onSkip}
            registrationStep={offersRegistration}
            interstitial={
                offerOpen ? (
                    <RegistrationOffer
                        projectId={projectId}
                        email={userEmail}
                        survey={survey?.answers}
                        largeCompany={survey?.largeCompany ?? false}
                        headingId={REGISTRATION_HEADING_ID}
                        onSkip={closeOffer}
                        onDone={closeOffer}
                    />
                ) : undefined
            }
        />
    )
}
