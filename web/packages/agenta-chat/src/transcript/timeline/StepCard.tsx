import {useState, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import {ChatActionIconButton} from "@agenta/ui/components/presentational"
import {HeightCollapse} from "@agenta/ui/layout"
import {Code} from "@phosphor-icons/react"

import {formatToolValue} from "../../assets/toolFormat"
import {CopyAction} from "../CopyAction"

/** Code in the card: the JSON, or a command and its output. It scrolls inside its own 160px. */
export const StepCode = ({children}: {children: ReactNode}) => (
    <pre
        tabIndex={0}
        className="focus-ring-inset m-0 max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-lg py-2.5 pl-3 pr-14 font-mono text-code-sm leading-[18px] text-muted-foreground"
    >
        {children}
    </pre>
)

/** What an open step shows: one block, with its actions over the room its first line leaves. */
export const StepCard = ({
    copy,
    json,
    children,
}: {
    copy: () => string
    /** Everything the rows leave out; absent where the card already shows all of it. */
    json?: () => unknown
    children: ReactNode
}) => {
    const t = useT(chatActivityCatalog)
    const [raw, setRaw] = useState(false)
    // The JSON is built on the first look.
    const [seen, setSeen] = useState(false)
    return (
        <div className="group/card relative min-w-0 rounded-lg bg-muted text-body-sm text-foreground">
            {json ? (
                <>
                    <HeightCollapse open={!raw} fade>
                        {children}
                    </HeightCollapse>
                    <HeightCollapse open={raw} fade>
                        {seen ? <StepCode>{formatToolValue(json())}</StepCode> : null}
                    </HeightCollapse>
                </>
            ) : (
                children
            )}
            <span className="absolute right-2 top-2 flex gap-0.5 opacity-0 transition-opacity duration-fast ease-out group-hover/card:opacity-100 group-focus-within/card:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100">
                <CopyAction text={copy} />
                {json ? (
                    <ChatActionIconButton
                        label={t("chat.activity.showJson")}
                        icon={<Code size={14} />}
                        pressed={raw}
                        onClick={() => {
                            setSeen(true)
                            setRaw(!raw)
                        }}
                    />
                ) : null}
            </span>
        </div>
    )
}
