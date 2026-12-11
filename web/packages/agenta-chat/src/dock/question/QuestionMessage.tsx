import {useLayoutEffect, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatElicitationCatalog from "@agenta/i18n/catalogs/chat.elicitation"
import {cn} from "@agenta/ui/styles"

/** The agent's message: three lines, then "Show all". */
export const QuestionMessage = ({text}: {text: string}) => {
    const t = useT(chatElicitationCatalog)
    const ref = useRef<HTMLParagraphElement>(null)
    const [open, setOpen] = useState(false)
    const [clamped, setClamped] = useState(false)

    useLayoutEffect(() => {
        const element = ref.current
        if (element && !open) setClamped(element.scrollHeight > element.clientHeight + 1)
    }, [text, open])

    if (!text.trim()) return null
    return (
        <div className="flex flex-col items-start gap-0.5">
            <p
                ref={ref}
                className={cn(
                    "m-0 whitespace-pre-wrap text-body text-foreground [text-wrap:pretty]",
                    !open && "line-clamp-3",
                )}
            >
                {text}
            </p>
            {clamped || open ? (
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen((value) => !value)}
                    className="cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-ring"
                >
                    {open ? t("chat.elicitation.showLess") : t("chat.elicitation.showAll")}
                </button>
            ) : null}
        </div>
    )
}
