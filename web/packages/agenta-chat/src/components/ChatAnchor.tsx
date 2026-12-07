// The markdown's link gate, shared with links outside the markdown (result pills).
import {createContext, useContext, type ReactNode} from "react"

import {
    BlockedChatLink,
    decodeDriveHref,
    isExternalHref,
    isProtocolRelativeHref,
} from "@agenta/entity-ui/drive"

/** Host-supplied renderer for a code span / relative href that may name an agent file. */
export interface ChatMarkdownLinkResolver {
    /** Render `value` as a file link when it resolves, else `fallback`; may resolve asynchronously. */
    renderCode: (value: string, fallback: ReactNode) => ReactNode
    /** Content under a block for the values it names; each value renders at its first mention. */
    renderFollowUps?: (values: string[]) => ReactNode
    /** Whether a value can have a follow-up at all; the rest never join the claims. */
    claimsFollowUp?: (value: string) => boolean
}

/** Hook the host passes in to publish its resolver; returns null when no drive is mounted. */
export type UseChatMarkdownLinkResolver = () => ChatMarkdownLinkResolver | null

// Context (not a prop) so the markdown's components map can stay module-scope and identity-stable.
export const LinkResolverContext = createContext<UseChatMarkdownLinkResolver | null>(null)

// Split out so the host hook is called unconditionally, and only where a resolver can apply.
export const ResolvedSpan = ({
    useResolver,
    value,
    fallback,
}: {
    useResolver: UseChatMarkdownLinkResolver
    value: string
    fallback: ReactNode
}) => {
    const link = useResolver()
    return <>{link ? link.renderCode(value, fallback) : fallback}</>
}

/** Only real anchor attributes — Streamdown also passes renderer internals we must not spread. */
export interface AnchorProps {
    href?: string
    title?: string
    className?: string
    children?: ReactNode
}

/** Plain link, opened in a new tab; also the fallback when a relative href isn't a known file. */
const ExternalLink = ({href, title, className, children}: AnchorProps) => (
    <a href={href} title={title} className={className} target="_blank" rel="noopener noreferrer">
        {children}
    </a>
)

/** A relative href may NAME a file — resolve it through the same resolver inline code uses. */
const DriveLink = ({href, ...rest}: AnchorProps) => {
    const useResolver = useContext(LinkResolverContext)
    // A slash-prefixed href is a sandbox path, not a web URL: keep it inert rather than navigating.
    const fallback = href?.startsWith("/") ? (
        <>{rest.children}</>
    ) : (
        <ExternalLink href={href} {...rest} />
    )
    if (!useResolver || !href) return fallback
    // Harden percent-encodes the href through `new URL()`; drive paths are raw.
    return (
        <ResolvedSpan useResolver={useResolver} value={decodeDriveHref(href)} fallback={fallback} />
    )
}

/** Split so an ordinary URL costs nothing: only a relative href subscribes to the resolver.
 *
 * The host check runs FIRST, on the raw href, before anything here can normalise or decode it. A
 * target that names a host is refused outright and rendered the way harden renders the targets it
 * refuses (#6666); nothing downstream ever sees it. */
export const ChatAnchor = ({href, title, className, children}: AnchorProps) =>
    isProtocolRelativeHref(href) ? (
        <BlockedChatLink href={href} className={className}>
            {children}
        </BlockedChatLink>
    ) : isExternalHref(href) ? (
        <ExternalLink href={href} title={title} className={className}>
            {children}
        </ExternalLink>
    ) : (
        <DriveLink href={href} title={title} className={className}>
            {children}
        </DriveLink>
    )
