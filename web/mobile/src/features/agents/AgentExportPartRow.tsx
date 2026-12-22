import type {ReactNode} from "react"

import type {AgentTemplateExportPossibleSecret} from "@agenta/entities/workflow"
import {Checkbox} from "@agenta/ui/ui"

import {AgentExportSecretHint} from "./AgentExportSecretHint"

/** One checkable part of the package: a skill, a connection, an MCP server or an automation. */
export const AgentExportPartRow = ({
    title,
    meta,
    checked,
    onCheckedChange,
    disabledReason,
    secrets,
}: {
    title: string
    meta?: ReactNode
    checked: boolean
    onCheckedChange: (checked: boolean) => void
    /** Why the part cannot be checked now; the row is disabled while it is set. */
    disabledReason?: string | null
    secrets?: readonly AgentTemplateExportPossibleSecret[]
}) => {
    const disabled = Boolean(disabledReason)
    return (
        <li className="flex min-w-0 flex-col gap-1 py-1.5">
            <label
                className={
                    disabled
                        ? "flex min-w-0 cursor-not-allowed items-start gap-2"
                        : "flex min-w-0 cursor-pointer items-start gap-2"
                }
            >
                <Checkbox
                    checked={checked && !disabled}
                    disabled={disabled}
                    onCheckedChange={(next) => onCheckedChange(next === true)}
                    className="mt-0.5"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span
                        className={
                            disabled
                                ? "truncate text-body text-muted-foreground"
                                : "truncate text-body text-foreground"
                        }
                    >
                        {title}
                    </span>
                    {meta ? <span className="text-meta text-muted-foreground">{meta}</span> : null}
                    {disabledReason ? (
                        <span className="text-meta text-muted-foreground">{disabledReason}</span>
                    ) : null}
                </span>
            </label>
            <div className="pl-6">
                <AgentExportSecretHint secrets={secrets} />
            </div>
        </li>
    )
}
