import {useT} from "@agenta/i18n"
import dockCatalog from "@agenta/i18n/catalogs/ui.dock"
import {FolderSimple, User} from "@phosphor-icons/react"

import {IconSegment} from "./IconSegment"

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
                    icon: <User />,
                    label: t("ui.dock.scopeUser"),
                    tooltip: t("ui.dock.scopeUserTip"),
                },
                {
                    value: "project",
                    icon: <FolderSimple />,
                    label: t("ui.dock.scopeProject"),
                    tooltip: t("ui.dock.scopeProjectTip"),
                },
            ]}
        />
    )
}
