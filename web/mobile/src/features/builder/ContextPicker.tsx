import {useState, type ReactElement, type RefObject} from "react"

import {AgentChip} from "@agenta/entity-ui/agent"
import {useT} from "@agenta/i18n"
import builderAskCatalog from "@agenta/i18n/catalogs/builder.ask"
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {IconTile} from "@agenta/ui/composed"
import {PaneSearchMenu, useIsPanePhone, type SearchMenuList} from "@agenta/ui/pane"
import {Asterisk} from "@phosphor-icons/react"
import {useAtomValue} from "jotai"

import type {BuilderItemKind, BuilderListKind} from "./pageContext"
import {pickOptionsAtom} from "./pickOptions"
import {LIST_COPY} from "./subjectCopy"
import {subjectIcon} from "./subjectIcon"

/** The search popover behind a list page's context chip (ROW-03). */
export const ContextPicker = ({
    list,
    pickedId,
    trigger,
    anchorRef,
    onPick,
}: {
    list: BuilderListKind
    /** The item the chip names now: its row wears the check. */
    pickedId: string | null
    trigger: ReactElement
    /** The composer: the popover sits on it, edge to edge. */
    anchorRef: RefObject<HTMLElement | null>
    onPick: (item: {kind: BuilderItemKind; id: string; name: string} | null) => void
}) => {
    const t = useT(builderAskCatalog, builderPanelCatalog)
    const phone = useIsPanePhone()
    const markSize = phone ? 24 : 16
    const [open, setOpen] = useState(false)
    const offered = useAtomValue(pickOptionsAtom)
    const copy = LIST_COPY[list].pick
    if (!copy) return trigger
    const Icon = subjectIcon(copy.item)
    const options = offered?.options ?? []

    let rows: SearchMenuList
    if (offered?.loading && options.length === 0) rows = {kind: "loading"}
    else if (offered?.failed && options.length === 0)
        rows = {
            kind: "error",
            text: t(copy.failed),
            onRetry: offered.retry,
            retrying: offered.retrying,
        }
    else
        rows = {
            kind: "ready",
            groups: [
                {
                    key: list,
                    rows: options.map((option) => ({
                        key: option.id,
                        label: option.name,
                        mark:
                            copy.item === "agent" ? (
                                <AgentChip workflowId={option.id} size={markSize} />
                            ) : (
                                <IconTile size={markSize}>
                                    <Icon aria-hidden />
                                </IconTile>
                            ),
                        checked: option.id === pickedId,
                        onSelect: () => onPick({kind: copy.item, ...option}),
                    })),
                },
            ],
        }
    return (
        <PaneSearchMenu
            open={open}
            onOpenChange={setOpen}
            trigger={trigger}
            anchorRef={anchorRef}
            title={t(copy.heading)}
            heading={t(copy.heading)}
            placeholder={t(copy.search)}
            emptyText={t(copy.none)}
            noMatchText={(query) => t(copy.noMatch, {query})}
            list={rows}
            lastAction={
                pickedId || phone
                    ? {
                          label: t("builder.ask.askAboutAll"),
                          icon: <Asterisk aria-hidden />,
                          onSelect: () => onPick(null),
                      }
                    : undefined
            }
        />
    )
}
