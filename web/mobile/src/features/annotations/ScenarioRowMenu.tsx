import {DotsVerticalIcon} from "@agenta/ui/icons"
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@agenta/ui/ui"
import {NotePencil, Target} from "@phosphor-icons/react"

/** An item's actions: annotate it here, or open it in the focus view. */
export const ScenarioRowMenu = ({
    onAnnotate,
    onOpenInFocus,
}: {
    onAnnotate: () => void
    onOpenInFocus: () => void
}) => (
    <DropdownMenu>
        <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Item actions">
                <DotsVerticalIcon aria-hidden />
            </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuItem onSelect={onAnnotate}>
                <NotePencil aria-hidden size={14} />
                Annotate
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onOpenInFocus}>
                <Target aria-hidden size={14} />
                Open in Focus View
            </DropdownMenuItem>
        </DropdownMenuContent>
    </DropdownMenu>
)
