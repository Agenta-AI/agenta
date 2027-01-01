import type {ReactElement, ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {ShortcutKeys} from "@agenta/ui/shortcuts"
import {CaretLeftIcon, CaretRightIcon} from "@agenta/ui/icons"
import {cn, LIFT} from "@agenta/ui/styles"
import {Button, Tooltip, TooltipContent, TooltipTrigger} from "@agenta/ui/ui"

export interface QuestionPagerProps {
    /** 1-based. */
    position: number
    total: number
    canGoBack: boolean
    /** Only to a question already reached; the user answers or skips a new one. */
    canGoForward: boolean
    /** Off on a phone, which has no hover. */
    tips: boolean
    onBack: () => void
    onForward: () => void
}

/** The footer pager of a step form, "‹ 2 of 4 ›": the one place that counts and moves. */
export const QuestionPager = ({
    position,
    total,
    canGoBack,
    canGoForward,
    tips,
    onBack,
    onForward,
}: QuestionPagerProps) => {
    const t = useT(chatElicitationCatalog)

    // aria-disabled, not disabled, so the tip still says why › is off.
    const arrow = (
        label: string,
        enabled: boolean,
        onPress: () => void,
        icon: ReactElement,
        tip: ReactNode,
    ) => {
        const button = (
            <Button
                size="icon-sm"
                variant="ghost"
                aria-label={label}
                aria-disabled={!enabled}
                onClick={enabled ? onPress : undefined}
                className={cn(
                    "text-muted-foreground [&_svg]:size-3.5 in-data-[phone-scale]:size-8",
                    !enabled && "cursor-default opacity-50 hover:bg-transparent",
                )}
            >
                {icon}
            </Button>
        )
        if (!tips) return button
        return (
            <Tooltip delayDuration={400}>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent>{tip}</TooltipContent>
            </Tooltip>
        )
    }

    return (
        <div
            role="group"
            aria-label={t("chat.elicitation.pagerLabel")}
            className="-ml-1.5 inline-flex items-center gap-0.5"
        >
            {arrow(
                t("chat.elicitation.previousQuestion"),
                canGoBack,
                onBack,
                <CaretLeftIcon />,
                <>
                    {t("chat.elicitation.previousQuestion")}
                    <ShortcutKeys id="form.step" className="ml-1.5" />
                </>,
            )}
            <span
                aria-live="polite"
                className={cn(
                    "min-w-11 text-center text-label text-muted-foreground tabular-nums in-data-[phone-scale]:text-meta",
                    LIFT.detail,
                )}
            >
                {t("chat.elicitation.stepOf", {position, total})}
            </span>
            {arrow(
                t("chat.elicitation.pagerNext"),
                canGoForward,
                onForward,
                <CaretRightIcon />,
                canGoForward
                    ? t("chat.elicitation.nextQuestion")
                    : t("chat.elicitation.answerFirst"),
            )}
        </div>
    )
}
