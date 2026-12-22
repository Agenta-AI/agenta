import {useState} from "react"

import {useT} from "@agenta/i18n"
import navigationCatalog from "@agenta/i18n/catalogs/navigation"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {MagnifyingGlassIcon} from "@phosphor-icons/react"

import {BuilderChatSearchWindow} from "./BuilderChatSearchWindow"

/** The search button at the right of the "Chats" heading, and the window it opens. */
export const BuilderChatSearch = ({
    workspaceId,
    projectId,
}: {
    workspaceId: string
    projectId: string
}) => {
    const t = useT(navigationCatalog)
    const [open, setOpen] = useState(false)
    return (
        <>
            <SimpleTooltip title={t("navigation.items.searchChats")}>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("navigation.items.searchChats")}
                    data-testid="builder-chats-search"
                    onClick={() => setOpen(true)}
                >
                    <MagnifyingGlassIcon aria-hidden />
                </Button>
            </SimpleTooltip>
            {open ? (
                <BuilderChatSearchWindow
                    workspaceId={workspaceId}
                    projectId={projectId}
                    onOpenChange={setOpen}
                />
            ) : null}
        </>
    )
}
