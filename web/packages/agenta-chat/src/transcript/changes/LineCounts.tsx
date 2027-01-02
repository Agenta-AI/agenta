import {formatNumber} from "@agenta/i18n"
import {cn} from "@agenta/ui/styles"

import {DIGIT_LIFT} from "../../assets/digitLift"

/** "+52 −4", the same on a file and on the line over several files. */
export const LineCounts = ({added, removed}: {added: number; removed: number}) =>
    added || removed ? (
        <span className={cn("flex shrink-0 gap-1.5 text-meta tabular-nums", DIGIT_LIFT.meta)}>
            {added ? <span className="text-success">+{formatNumber(added)}</span> : null}
            {removed ? <span className="text-destructive">−{formatNumber(removed)}</span> : null}
        </span>
    ) : null
