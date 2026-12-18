import {pushToTalkLabel} from "@agenta/shared/utils"
import {Button, Kbd, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from "@agenta/ui/ui"
import {Microphone} from "@phosphor-icons/react"

/** Starts dictation. */
export function MicButton({
    keyTip,
    disabled,
    label,
    onStart,
    small = false,
}: {
    keyTip: boolean
    disabled?: boolean
    label: string
    onStart: () => void
    /** The 24px size of a small box. */
    small?: boolean
}) {
    const button = (
        <Button
            variant="ghost"
            size={small ? "icon-xs" : "icon-sm"}
            disabled={disabled}
            onClick={onStart}
            aria-label={label}
            aria-keyshortcuts="Control+Alt"
            className="rounded-md text-muted-foreground"
        >
            <Microphone className={small ? "size-3.5" : "size-4"} />
        </Button>
    )
    if (!keyTip) return button
    return (
        <TooltipProvider delayDuration={400}>
            <Tooltip>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent>
                    <span className="flex items-center gap-1.5">
                        {label}
                        <Kbd>{pushToTalkLabel()}</Kbd>
                    </span>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    )
}
