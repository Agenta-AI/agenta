import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"

import {formatStepTime} from "../../hooks/useTurnClock"
import type {StepFigure} from "../../model"

/** The figure at the right of a step, in words. */
export const useFigureText = () => {
    const t = useT(chatActivityCatalog)
    return (figure: StepFigure): string => {
        switch (figure.kind) {
            case "lines":
                return [figure.added && `+${figure.added}`, figure.removed && `−${figure.removed}`]
                    .filter(Boolean)
                    .join(" ")
            case "results":
                return t("chat.activity.resultCount", {count: figure.count})
            case "time":
                return formatStepTime(figure.ms)
            default: {
                const unreachable: never = figure
                return unreachable
            }
        }
    }
}
