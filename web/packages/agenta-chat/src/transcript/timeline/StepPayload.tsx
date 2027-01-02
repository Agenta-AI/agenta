import {formatToolValue} from "../../assets/toolFormat"

/** One labelled payload of an open step. It scrolls inside its own 160px. */
export const StepPayload = ({label, value}: {label: string; value: unknown}) => (
    <div className="flex min-w-0 flex-col gap-1">
        <span className="text-meta text-muted-foreground">{label}</span>
        <pre
            tabIndex={0}
            className="focus-ring-inset m-0 max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 font-mono text-code-sm text-muted-foreground in-data-[phone-scale]:text-code"
        >
            {formatToolValue(value)}
        </pre>
    </div>
)
