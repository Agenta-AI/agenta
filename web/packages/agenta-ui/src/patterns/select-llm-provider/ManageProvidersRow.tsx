import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import uiLlmProviderCatalog from "@agenta/i18n/catalogs/ui.llmProvider"
import {Cpu} from "@phosphor-icons/react"
import clsx from "clsx"

import {LIFT} from "../../foundation/utils/lift"
import {MENU_ITEM} from "../../primitives/menu-item"

/**
 * The model picker's one footer row.
 *
 * "Manage model providers" rather than "Add provider": the drawer it opens also edits which models
 * an existing connection offers, so naming it after adding would undersell it. One row, under a
 * hairline, in both playgrounds — the footer is not where a picker grows options.
 */
export interface ManageProvidersRowProps {
    onClick: () => void
    disabled?: boolean
}

/** The row alone, for a footer that draws the line (`PaneFooter`). */
export const ManageProvidersButton = ({onClick, disabled}: ManageProvidersRowProps) => {
    const t = useT(uiLlmProviderCatalog, commonCatalog)
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className={clsx(
                MENU_ITEM,
                "focus-ring-inset border-0 bg-transparent text-left font-[inherit] text-foreground in-data-[phone-scale]:text-detail in-data-[phone-scale]:[--lift-label:var(--lift-detail)] hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60",
            )}
        >
            <Cpu aria-hidden className="text-muted-foreground" />
            <span className={LIFT.label}>{t("ui.llmProvider.manageProviders")}</span>
        </button>
    )
}

const ManageProvidersRow = (props: ManageProvidersRowProps) => (
    <div className="shrink-0 border-0 border-t border-solid border-border-muted p-1">
        <ManageProvidersButton {...props} />
    </div>
)

export default ManageProvidersRow
