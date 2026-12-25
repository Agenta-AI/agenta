import {Button} from "@agenta/ui/ui"

import type {ScenarioInvocationState} from "./useScenarioInvocation"

/**
 * Where the form will be: the scenario has no app output yet, and Run asks the app for it. As a
 * `banner` it sits above the form of a failed app call: the error line and Run again.
 */
export const RunInvocationPanel = ({
    invocation,
    banner = false,
}: {
    invocation: ScenarioInvocationState
    banner?: boolean
}) => {
    const {running, failed, run} = invocation
    return (
        <div
            className={
                banner
                    ? "flex flex-col items-start gap-2 px-4 py-3"
                    : "flex h-full min-h-40 flex-col items-center justify-center gap-3 px-4 py-10 text-center"
            }
        >
            {failed && !running ? (
                <p role="alert" className="m-0 text-body text-destructive">
                    Couldn't run this scenario. Fix the error, then run it again.
                </p>
            ) : (
                <span className="text-body text-muted-foreground">
                    {running ? "Generating output..." : "Generate output to annotate"}
                </span>
            )}
            <Button size="sm" onClick={run} disabled={running}>
                {running ? "Running..." : failed ? "Run again" : "Run"}
            </Button>
        </div>
    )
}
