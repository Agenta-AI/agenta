import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import {BuilderIcon} from "@agenta/ui/agent-icon"
import {Button} from "@agenta/ui/ui"

/** A page's Ask Builder action: a ghost button left of the primary one; it toggles the pane. */
export const AskBuilderButton = ({pressed, onClick}: {pressed: boolean; onClick: () => void}) => {
    const t = useT(builderAskCatalog)
    return (
        <Button
            variant="ghost"
            aria-pressed={pressed}
            // Open shows as the session header's pane toggles do (CONS-02, MICRO-05).
            className={pressed ? "bg-selected text-foreground hover:bg-selected" : undefined}
            onClick={onClick}
            data-testid="ask-builder-button"
        >
            <BuilderIcon data-icon="inline-start" />
            {t("builder.ask.button")}
        </Button>
    )
}
