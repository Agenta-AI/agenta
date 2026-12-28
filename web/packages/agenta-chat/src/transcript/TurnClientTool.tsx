import {useMemo} from "react"

import {buildRenderMap} from "@agenta/playground/agent-chat"
import {hasPriorElicitationDegradation} from "@agenta/shared/utils"

import {ClientToolPart} from "../clientTools"

import type {TranscriptParts} from "./host"

/** The row of a call the reader fulfils: a connection, a secret or a question. */
export const TurnClientTool: NonNullable<TranscriptParts["ClientTool"]> = ({
    part,
    parts,
    onOutput,
}) => {
    const renderMap = useMemo(() => buildRenderMap([...parts]), [parts])
    const degraded = hasPriorElicitationDegradation(
        parts.flatMap((each) => ("state" in each ? [each] : [])),
    )
    return (
        <ClientToolPart
            part={part}
            onOutput={onOutput}
            renderMap={renderMap}
            degradedEarlierInTurn={degraded}
        />
    )
}
