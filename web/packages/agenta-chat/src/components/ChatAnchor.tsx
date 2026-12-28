// The markdown's link gate, shared with links outside the markdown (result pills).
import {createContext, useContext, type MouseEvent, type ReactNode} from "react"

import {
    BlockedChatLink,
    decodeDriveHref,
    driveFileIcon,
    isExternalHref,
    isProtocolRelativeHref,
} from "@agenta/entity-ui/drive"
import {INLINE_REF, InlineRefLabel} from "@agenta/ui/composed"
import {SkillIcon} from "@agenta/ui/icons"
import {FolderSimple} from "@phosphor-icons/react"

import {parseMentionHref} from "../assets/userMentions"

/** Host-supplied renderer for a code span / relative href that may name an agent file. */
export interface ChatMarkdownLinkResolver {
    /** Render `value` as a file link when it resolves, else `fallback`; may resolve asynchronously. */
    renderCode: (value: string, fallback: ReactNode) => ReactNode
    /** Content under a block for the values it names; each value renders at its first mention. */
    renderFollowUps?: (values: string[]) => ReactNode
    /** Whether a value can have a follow-up at all; the rest never join the claims. */
    claimsFollowUp?: (value: string) => boolean
    /** What a plain click does on a link the host shows itself, instead of navigating; else null. */
    openLink?: (href: string) => (() => void) | null
    /** The host's own drawing of a link it knows (an entity chip); else null. */
    renderLink?: (href: string, children: ReactNode) => ReactNode | null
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
interface AnchorProps {
    href?: string
    /** The href as the markdown wrote it, before harden rewrote it (`rehypeAuthoredHrefs`). */
    authoredHref?: string
    title?: string
    className?: string
    children?: ReactNode
}

/** A click with a modifier key or another button stays the browser's (new tab, new window). */
const isPlainClick = (event: MouseEvent<HTMLAnchorElement>) =>
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** Plain link, opened in a new tab; also the fallback when a relative href isn't a known file.
 * With `onOpen`, a plain click calls it instead; the browser's own gestures keep the new tab. */
const ExternalLink = ({
    href,
    title,
    className,
    children,
    onOpen,
}: AnchorProps & {onOpen?: (() => void) | null}) => (
    <a
        href={href}
        title={title}
        className={className}
        target="_blank"
        rel="noopener noreferrer"
        onClick={
            onOpen
                ? (event) => {
                      if (!isPlainClick(event)) return
                      event.preventDefault()
                      onOpen()
                  }
                : undefined
        }
    >
        {children}
    </a>
)

// Split out so the host hook is called unconditionally, and only where a resolver is mounted.
const ResolvedWebLink = ({
    useResolver,
    ...props
}: AnchorProps & {useResolver: UseChatMarkdownLinkResolver}) => {
    const link = useResolver()
    const target = props.authoredHref ?? props.href
    const drawn = target ? link?.renderLink?.(target, props.children) : null
    if (drawn) return <>{drawn}</>
    return <ExternalLink {...props} onOpen={target ? link?.openLink?.(target) : null} />
}

/** A web link; the host may open it in place. */
const WebLink = (props: AnchorProps) => {
    const useResolver = useContext(LinkResolverContext)
    if (!useResolver || !props.href) return <ExternalLink {...props} />
    return <ResolvedWebLink useResolver={useResolver} {...props} />
}

// The host's own link comes first: a path the host opens is not a sandbox path.
const ResolvedDriveLink = ({
    useResolver,
    href,
    fallback,
    ...rest
}: AnchorProps & {href: string; useResolver: UseChatMarkdownLinkResolver; fallback: ReactNode}) => {
    const link = useResolver()
    // Harden turns `./m/...`, `m/...` and `//host/m/...` into the same `/m/...`: the host decides
    // on what the markdown wrote.
    const drawn = link?.renderLink?.(rest.authoredHref ?? href, rest.children)
    if (drawn) return <>{drawn}</>
    const open = link?.openLink?.(rest.authoredHref ?? href)
    if (open) return <ExternalLink href={href} {...rest} onOpen={open} />
    // Harden percent-encodes the href through `new URL()`; drive paths are raw.
    return <>{link ? link.renderCode(decodeDriveHref(href), fallback) : fallback}</>
}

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
    return <ResolvedDriveLink useResolver={useResolver} href={href} fallback={fallback} {...rest} />
}

/** Split so a link costs nothing where no host resolver is mounted.
 *
 * The host check runs FIRST, on the raw href, before anything here can normalise or decode it. It
 * runs on the authored href too, because harden drops the host of `//host/path` and hands back
 * `/path`. A target that names a host is refused outright and rendered the way harden renders the
 * targets it refuses (#6666); nothing downstream, the host's `openLink` included, ever sees it. */
export const ChatAnchor = ({
    href,
    authoredHref = href,
    title,
    className,
    children,
}: AnchorProps) => {
    const mention = parseMentionHref(authoredHref) ?? parseMentionHref(href)
    if (mention) {
        const {chip, value} = mention
        const icon =
            chip === "skill" ? (
                <SkillIcon size={14} aria-hidden />
            ) : chip === "folder" ? (
                <FolderSimple size={14} aria-hidden />
            ) : (
                driveFileIcon(value, 14, "text-current")
            )
        // A folder's name ends in "/", as it was sent.
        let bare = value
        while (bare.endsWith("/")) bare = bare.slice(0, -1)
        const name = chip === "folder" ? `${bare}/` : value
        return (
            <span title={value} data-mention={chip} className={INLINE_REF}>
                <InlineRefLabel icon={icon}>{name}</InlineRefLabel>
            </span>
        )
    }
    return isProtocolRelativeHref(authoredHref) || isProtocolRelativeHref(href) ? (
        <BlockedChatLink href={authoredHref} className={className}>
            {children}
        </BlockedChatLink>
    ) : isExternalHref(href) ? (
        <WebLink href={href} authoredHref={authoredHref} title={title} className={className}>
            {children}
        </WebLink>
    ) : (
        <DriveLink href={href} authoredHref={authoredHref} title={title} className={className}>
            {children}
        </DriveLink>
    )
}
