import {useCallback, useState} from "react"

import {commandPaletteOpenAtom} from "@agenta/navigation/sidebar"
import {CommandPalette} from "@agenta/navigation-ui"
import {useAtom} from "jotai"
import {useRouter} from "next/router"

import {useCommandPaletteGroups} from "./useCommandPaletteGroups"

/** The palette, once per screen: ⌘K opens it, and the drawer closes itself for it. */
export const MobileCommandPalette = ({projectURL}: {projectURL: string}) => {
    const router = useRouter()
    const [open, setOpen] = useAtom(commandPaletteOpenAtom)
    const [query, setQuery] = useState("")
    const {groups, loading} = useCommandPaletteGroups(projectURL, query)

    const onOpenChange = useCallback(
        (next: boolean) => {
            setOpen(next)
            // Cleared on close, so a reopen starts empty rather than on the last search.
            if (!next) setQuery("")
        },
        [setOpen],
    )
    const onNavigate = useCallback((href: string) => void router.push(href), [router])

    return (
        <CommandPalette
            open={open}
            onOpenChange={onOpenChange}
            query={query}
            onQueryChange={setQuery}
            groups={groups}
            loading={loading}
            onNavigate={onNavigate}
            shortcut
        />
    )
}
