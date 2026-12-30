import type {ScopeChipProps} from "../../composed/controls/scope-chip"
import type {RowBadge} from "../../composed/feedback/row-badge"

import {usePaneFeatures} from "./features"

/** A row's scope as its badge; none while the `scopeChip` feature is off. */
export const useScopeBadge = (): ((scope: ScopeChipProps) => RowBadge | undefined) => {
    const {scopeChip} = usePaneFeatures()
    return (scope) => (scopeChip ? {kind: "scope", scope} : undefined)
}
