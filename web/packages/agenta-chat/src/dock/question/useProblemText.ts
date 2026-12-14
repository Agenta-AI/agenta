import {useCallback} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import type {ElicitationStepProblem} from "@agenta/shared/utils"

/** The words for a problem code from `validateStep`. */
export const useProblemText = () => {
    const t = useT(chatElicitationCatalog)
    return useCallback((problem: ElicitationStepProblem) => textOf(t, problem), [t])
}

const textOf = (
    t: ReturnType<typeof useT<[typeof chatElicitationCatalog]>>,
    problem: ElicitationStepProblem,
): string => {
    switch (problem.code) {
        case "pick-one":
            return t("chat.elicitation.problemPickOne")
        case "pick-some":
            return t("chat.elicitation.problemPickSome")
        case "required":
            return t("chat.elicitation.problemRequired")
        case "whole-number":
            return t("chat.elicitation.problemWholeNumber")
        case "min":
            return t("chat.elicitation.problemMin", {limit: problem.limit})
        case "max":
            return t("chat.elicitation.problemMax", {limit: problem.limit})
        case "date":
            return t("chat.elicitation.problemDate")
        case "email":
            return t("chat.elicitation.problemEmail")
        case "min-length":
            return t("chat.elicitation.problemMinLength", {limit: problem.limit})
        case "max-length":
            return t("chat.elicitation.problemMaxLength", {limit: problem.limit})
        case "pattern":
            return t("chat.elicitation.problemPattern")
    }
}
