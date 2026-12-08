import {useMemo, type ReactNode} from "react"

import type {ChatMarkdownLinkResolver} from "@agenta/chat/components"
import {projectIdAtom} from "@agenta/shared/state"
import {useAtomValue} from "jotai"
import Router from "next/router"

import {entityOfLink} from "./entityLink"
import {EntityMentionChip} from "./EntityMentionChip"

/**
 * A link to an agent, skill, automation or session page of this project draws as a chip. A click
 * opens it: through the host's `openLink` when it shows the page itself, else on its page.
 */
export const useEntityMentionLinks = <T extends ChatMarkdownLinkResolver>(resolver: T): T => {
    const projectId = useAtomValue(projectIdAtom)
    return useMemo(() => {
        if (!projectId) return resolver
        return {
            ...resolver,
            renderLink: (href: string, children: ReactNode) => {
                if (typeof window === "undefined") return null
                const entity = entityOfLink(href, projectId, window.location.origin)
                if (!entity) return null
                const open = resolver.openLink?.(href) ?? (() => void Router.push(entity.path))
                return (
                    <EntityMentionChip
                        entity={entity}
                        href={href}
                        projectId={projectId}
                        onOpen={open}
                    >
                        {children}
                    </EntityMentionChip>
                )
            },
        }
    }, [projectId, resolver])
}
