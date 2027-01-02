import {createT, useT} from "@agenta/i18n"
import dockCatalog from "@agenta/i18n/catalogs/ui.dock"

import {FolderSimpleIcon, UserIcon} from "../../icons"

import type {DockMenuItem} from "./DockMoreMenu"
import {IconSegment} from "./IconSegment"

const tNow = createT(dockCatalog)

/** Who can use a new secret or connection: the person alone, or everyone in the project. */
export type DockScope = "user" | "project"

/** The default follows the agent: a private agent gets Only you, a shared one gets Project. */
export const defaultDockScope = (agentShared: boolean): DockScope =>
    agentShared ? "project" : "user"

/** The Only you | Project segment of a secret or connection dock header. */
export const ScopeSegment = ({
    value,
    onChange,
    disabled,
}: {
    value: DockScope
    onChange: (scope: DockScope) => void
    disabled?: boolean
}) => {
    const t = useT(dockCatalog)
    return (
        <IconSegment<DockScope>
            label={t("ui.dock.scopeLabel")}
            value={value}
            onChange={onChange}
            disabled={disabled}
            options={[
                {
                    value: "user",
                    icon: <UserIcon />,
                    label: t("ui.dock.scopeUser"),
                    tooltip: t("ui.dock.scopeUserTip"),
                },
                {
                    value: "project",
                    icon: <FolderSimpleIcon />,
                    label: t("ui.dock.scopeProject"),
                    tooltip: t("ui.dock.scopeProjectTip"),
                },
            ]}
        />
    )
}

/** Who the second line of a sheet row speaks about: a secret's key or a connection's account. */
export type DockScopeOwner = "secret" | "connection"

const SCOPE_LINES = {
    secret: {user: "ui.dock.scopeUserSecret", project: "ui.dock.scopeProjectSecret"},
    connection: {user: "ui.dock.scopeUserConnection", project: "ui.dock.scopeProjectConnection"},
} as const

/** The Only you and Project items of a ··· menu; call it in a render that uses `useT`. */
export const scopeSheetItems = (
    value: DockScope,
    onChange: (scope: DockScope) => void,
    owner?: DockScopeOwner,
): DockMenuItem[] =>
    (["user", "project"] as const).map((scope, index) => ({
        label: scope === "user" ? tNow("ui.dock.scopeUser") : tNow("ui.dock.scopeProject"),
        icon: scope === "user" ? <UserIcon /> : <FolderSimpleIcon />,
        description: owner ? tNow(SCOPE_LINES[owner][scope]) : undefined,
        checked: value === scope,
        divider: index === 0,
        onSelect: () => onChange(scope),
    }))
