import {useState} from "react"

import {builderAgentWorkflowIdAtom} from "@agenta/entities/workflow"
import {formatDate, useT} from "@agenta/i18n"
import sidebarCatalog from "@agenta/i18n/catalogs/sidebar"
import {sessionMark, useSessionSearch, type SidebarSession} from "@agenta/navigation/sidebar"
import {
    MenuFailure,
    MenuHost,
    MenuItem,
    MenuLoading,
    MenuNote,
    MenuPanel,
    MenuSearch,
    SessionMarkIcon,
} from "@agenta/navigation-ui/sidebar"
import {Dialog, DialogContent, DialogTitle} from "@agenta/ui/ui"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {sessionPath} from "./sessionPath"

const DAY_MS = 86_400_000

const useDayText = () => {
    const t = useT(sidebarCatalog)
    return ({activityAt}: SidebarSession) => {
        const at = Date.parse(activityAt ?? "")
        if (Number.isNaN(at)) return ""
        const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0)
        const days = Math.round((midnight(Date.now()) - midnight(at)) / DAY_MS)
        if (days <= 0) return t("sidebar.heading.today")
        if (days === 1) return t("sidebar.heading.yesterday")
        return formatDate(at, {month: "short", day: "numeric"})
    }
}

/** The builder's sessions by name: the latest ones before anything is typed. */
export const SearchWindow = ({projectURL, onClose}: {projectURL: string; onClose: () => void}) => {
    const t = useT(sidebarCatalog)
    const router = useRouter()
    const agentId = useAtomValue(builderAgentWorkflowIdAtom)
    const [text, setText] = useState("")
    const search = useSessionSearch(text, {agentId, enabled: agentId !== null})
    const dayText = useDayText()
    const title = t("sidebar.searchSessions")

    const body = () => {
        switch (search.kind) {
            case "loading":
                return <MenuLoading rows={4} inset={false} />
            case "failed":
                return (
                    <MenuFailure
                        text={t("sidebar.searchFailed")}
                        onRetry={search.onRetry}
                        retrying={search.retrying}
                    />
                )
            case "ready":
                if (!search.sessions.length)
                    return (
                        <MenuNote>
                            {text.trim()
                                ? t("sidebar.noSessionMatch", {search: text.trim()})
                                : t("sidebar.noSessions")}
                        </MenuNote>
                    )
                return search.sessions.map((session) => {
                    const mark = sessionMark(session)
                    return (
                        <MenuItem
                            key={session.sessionId}
                            label={session.name ?? t("sidebar.untitled")}
                            link={sessionPath(projectURL, session)}
                            className="font-normal"
                            end={
                                <span className="flex items-center gap-2 text-muted-foreground">
                                    {mark ? <SessionMarkIcon mark={mark} /> : null}
                                    {dayText(session)}
                                </span>
                            }
                        />
                    )
                })
            default: {
                const unknown: never = search
                return unknown
            }
        }
    }
    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent
                showCloseButton={false}
                aria-describedby={undefined}
                className="ag-sb-menu gap-0 p-1"
            >
                <DialogTitle className="sr-only">{title}</DialogTitle>
                <MenuHost close={onClose}>
                    <MenuPanel label={title}>
                        <MenuSearch
                            label={title}
                            value={text}
                            onChange={setText}
                            onEnter={() => {
                                const first =
                                    search.kind === "ready" ? search.sessions.at(0) : undefined
                                if (!first) return
                                onClose()
                                void router.push(sessionPath(projectURL, first))
                            }}
                        />
                        <div className="ag-sb-list">{body()}</div>
                    </MenuPanel>
                </MenuHost>
            </DialogContent>
        </Dialog>
    )
}
