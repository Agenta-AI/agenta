import {answerLabels, recommendedCategory, type OnboardingAnswer} from "./onboardingQuestions"

/**
 * The answer to "What best describes you?", kept per user in this browser's local storage, so a
 * new builder chat can suggest ideas for it on a later visit. The onboarding draft itself lives in
 * session storage and ends with the tab.
 */
export const onboardingPersonaKey = (userId: string) => `agenta:onboarding:persona:${userId}`

export const storeOnboardingPersona = (userId: string, answer: OnboardingAnswer) => {
    const label = answerLabels(answer)[0]
    try {
        if (label) window.localStorage.setItem(onboardingPersonaKey(userId), label)
        else window.localStorage.removeItem(onboardingPersonaKey(userId))
    } catch {
        // Storage restrictions only cost the tailored ideas.
    }
}

/** The catalog category of the stored answer ("Engineering", ...), or null without one. */
export const storedPersonaCategory = (userId: string): string | null => {
    try {
        const label = window.localStorage.getItem(onboardingPersonaKey(userId))
        return label ? (recommendedCategory({persona: label}) ?? null) : null
    } catch {
        return null
    }
}
