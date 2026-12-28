import {useEffect} from "react"

import {loadWithText} from "@agenta/i18n"
import {useAtom} from "jotai"
import dynamic from "next/dynamic"

import {SIDEBAR_FEATURES} from "../sidebar/sidebarFeatures"

import {openSearchAtom} from "./searchWindow"

const SearchResultsWindow = dynamic(
    () => loadWithText(() => import("./SearchResultsWindow")).then((m) => m.SearchResultsWindow),
    {ssr: false},
)

/** The search window, once per screen. ⌘K opens the search for everything, or closes it. */
export const SearchHost = ({projectURL}: {projectURL: string}) => {
    const [search, setSearch] = useAtom(openSearchAtom)
    useEffect(() => {
        if (!SIDEBAR_FEATURES.searchEverything) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return
            event.preventDefault()
            // From the builder's sessions the word comes along.
            setSearch((now) =>
                now?.scope === "everything" ? null : {scope: "everything", text: now?.text ?? ""},
            )
        }
        document.addEventListener("keydown", onKey)
        return () => document.removeEventListener("keydown", onKey)
    }, [setSearch])
    if (!search) return null
    return <SearchResultsWindow projectURL={projectURL} search={search} onChange={setSearch} />
}
