import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {LoadingButton} from "@agenta/ui/composed"

/** A page's Ask Builder action: a ghost button left of the primary one; it toggles the pane. */
export const AskBuilderButton = ({
    pressed,
    onClick,
    iconOnly = false,
}: {
    pressed: boolean
    onClick: () => void
    iconOnly?: boolean
}) => {
    const t = useT(builderAskCatalog)
    const label = t("builder.ask.button")
    return (
        <LoadingButton
            variant="ghost"
            size={iconOnly ? "icon" : undefined}
            aria-label={iconOnly ? label : undefined}
            tooltip={iconOnly ? label : undefined}
            aria-pressed={pressed}
            // Open shows as the session header's pane toggles do (CONS-02, MICRO-05).
            className={pressed ? "bg-selected text-foreground" : undefined}
            onClick={onClick}
            data-testid="ask-builder-button"
        >
            <BuilderIcon data-icon={iconOnly ? undefined : "inline-start"} />
            {iconOnly ? null : label}
        </LoadingButton>
    )
}
