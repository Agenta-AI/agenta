import {useT} from "@agenta/i18n"
import chatDockCatalog from "@agenta/i18n/catalogs/chat.dock"
import {cn, LIFT} from "@agenta/ui/styles"
import {Spinner} from "@agenta/ui/ui"

import type {DockAction, DockShellProps} from "./DockShell"
import type {DockAccess} from "./types"

/** The footer for the viewer's access: the actions, off while access loads, or the lock line. */
export const useAccessFooter = (
    access: DockAccess,
    actions: DockAction[],
): Pick<DockShellProps, "actions" | "footerStart" | "lock"> & {canAnswer: boolean} => {
    const t = useT(chatDockCatalog)
    switch (access.kind) {
        case "can-answer":
            return {actions, canAnswer: true}
        case "checking":
            return {
                actions: actions.map((action) => ({...action, disabled: true})),
                footerStart: (
                    <>
                        <Spinner size="small" />
                        {/* Two lines beside the two buttons of a phone. */}
                        <span
                            className={cn(
                                "[text-wrap:pretty] in-data-[phone-scale]:[translate:0_-0.25px]",
                                LIFT.meta,
                            )}
                        >
                            {t("chat.dock.accessChecking")}
                        </span>
                    </>
                ),
                canAnswer: false,
            }
        case "unknown":
            return {
                actions: [{label: t("chat.dock.tryAgain"), onPress: access.retry, role: "primary"}],
                footerStart: (
                    <span className={cn("[text-wrap:pretty]", LIFT.meta)}>
                        {t("chat.dock.accessUnknown")}
                    </span>
                ),
                canAnswer: false,
            }
        case "read-only":
            return {lock: {line: access.line}, canAnswer: false}
    }
}
