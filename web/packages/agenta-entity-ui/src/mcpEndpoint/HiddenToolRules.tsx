import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import mcpPermissionsCatalog from "@agenta/i18n/catalogs/entityUi.mcpPermissions"
import {Banner, ListGroup, ListRow} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"

import {TOOL_PERMISSION_OPTIONS} from "../DrillInView/SchemaControls/integrationPolicy"

import type {HiddenToolRule} from "./useMcpPermissionSource"

/** Rules for tools that the filter hides. The agent cannot run until they are gone. */
export function HiddenToolRules({rules, disabled}: {rules: HiddenToolRule[]; disabled: boolean}) {
    const t = useT(mcpPermissionsCatalog, commonCatalog)
    if (rules.length === 0) return null
    const text = t("entityUi.mcpPermissions.strandedRules")
    return (
        <>
            <Banner tone="destructive">{text}</Banner>
            <ListGroup aria-label={text}>
                {rules.map(({tool, permission, remove}) => (
                    <ListRow
                        key={tool}
                        title={tool}
                        mono
                        end={{
                            kind: "control",
                            node: (
                                <span className="flex items-center gap-2 text-label text-muted-foreground">
                                    {TOOL_PERMISSION_OPTIONS.find((o) => o.value === permission)
                                        ?.title ?? permission}
                                    {disabled ? null : (
                                        <Button
                                            variant="destructive-ghost"
                                            size="xs"
                                            aria-label={`${t("common.remove")} ${tool}`}
                                            onClick={remove}
                                        >
                                            {t("common.remove")}
                                        </Button>
                                    )}
                                </span>
                            ),
                        }}
                    />
                ))}
            </ListGroup>
        </>
    )
}
