import {useCallback, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {activeSessionFiltersAtomFamily} from "@agenta/navigation/sidebar"
import {Button} from "@agenta/ui/ui"
import {FunnelIcon} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import {useChoiceLabels, type Choice} from "./filterChoices"
import {FilterPanel} from "./FilterPanel"
import {SidebarIconButton} from "./SidebarIconButton"
import {SidebarMenu} from "./SidebarMenu"
import type {SwitchState} from "./SwitchMenu"
import {useSidebarView} from "./view"

/** The filters of one session list: the button on the first heading's line, and its menu. */
export const FilterMenu = ({scope, agents}: {scope: string; agents: SwitchState}) => {
    const t = useT(sidebarCatalog)
    const {surface} = useSidebarView()
    const active = useAtomValue(activeSessionFiltersAtomFamily(scope)).length
    const labels = useChoiceLabels()
    const [open, setOpen] = useState(false)
    const [choice, setChoice] = useState<Choice | null>(null)
    const button = useRef<HTMLButtonElement>(null)
    const [toEdge, setToEdge] = useState(0)
    const onOpenChange = useCallback((next: boolean) => {
        setOpen(next)
        if (next) {
            setChoice(null)
            const line = button.current?.closest(".ag-sb-list-action")
            if (line && button.current)
                setToEdge(
                    line.getBoundingClientRect().right -
                        button.current.getBoundingClientRect().right,
                )
        }
    }, [])
    const name = t("sidebar.filterSessions")
    return (
        <SidebarMenu
            open={open}
            onOpenChange={onOpenChange}
            title={choice && surface === "phone" ? labels[choice] : name}
            onBack={choice ? () => setChoice(null) : undefined}
            // Beside the sidebar, not beside the button: the list stays in view.
            sideOffset={toEdge + 4}
            alignOffset={-12}
            trigger={
                active ? (
                    <Button
                        ref={button}
                        type="button"
                        variant="secondary"
                        size="xs"
                        aria-label={t("sidebar.filterSessionsOn", {count: active})}
                        className="ag-sb-tap gap-1 px-1.5 text-caption tabular-nums"
                    >
                        <FunnelIcon />
                        {active}
                    </Button>
                ) : (
                    <SidebarIconButton ref={button} label={name} side="bottom" align="end">
                        <FunnelIcon />
                    </SidebarIconButton>
                )
            }
        >
            <FilterPanel scope={scope} agents={agents} choice={choice} onChoice={setChoice} />
        </SidebarMenu>
    )
}
