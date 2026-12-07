import {
    createContext,
    isValidElement,
    memo,
    useCallback,
    useContext,
    useLayoutEffect,
    useMemo,
    useState,
    useSyncExternalStore,
    type ComponentProps,
    type MouseEvent,
    type ReactNode,
} from "react"

import {
    BlockedChatLink,
    decodeDriveHref,
    isExternalHref,
    isProtocolRelativeHref,
    withExplicitRelativeLinks,
} from "@agenta/entity-ui/drive"
import {useSettledValue} from "@agenta/shared/hooks"
import type {CodeHighlighterPlugin} from "@streamdown/code"
import {
    defaultRehypePlugins,
    Streamdown,
    type Components,
    type IconMap,
    type ThemeInput,
} from "streamdown"

import {
    detectMarkdownPlugins,
    lazyMarkdownPlugin,
    useLazyMarkdownPlugin,
} from "./chatMarkdownPlugins"
import {ChatTable, ChatTableCell} from "./ChatTable"
import type {HastNode as TableHastNode} from "./chatTableModel"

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
}

/** Hook the host passes in to publish its resolver; returns null when no drive is mounted. */
export type UseChatMarkdownLinkResolver = () => ChatMarkdownLinkResolver | null

// Context (not a prop) so the components map below can stay module-scope and identity-stable.
const LinkResolverContext = createContext<UseChatMarkdownLinkResolver | null>(null)

/** Publishes a resolver to {@link chatMarkdownComponents} outside a full `ChatMarkdown` render. */
export const ChatMarkdownLinkResolverProvider = LinkResolverContext.Provider

/**
 * Token-free structural rules every surface needs. Streamdown emits one <span> per Shiki line but
 * only classes it (with `display:block`) when `lineNumbers` is on, so with numbers off every line
 * ran together ("a = 1b = 2c = 3"); make the line spans blocks ourselves.
 */
export const CHAT_MARKDOWN_STRUCTURAL_CLASS =
    "[&_[data-streamdown=code-block]_pre_code>span]:!block"

/** Flatten a code element's children (string / text nodes) to the raw source. */
const childrenToText = (children: ReactNode): string => {
    if (typeof children === "string") return children
    if (typeof children === "number") return String(children)
    if (Array.isArray(children)) return children.map(childrenToText).join("")
    if (children && typeof children === "object" && "props" in children) {
        return childrenToText((children as {props?: {children?: ReactNode}}).props?.children)
    }
    return ""
}

// Split out so the host hook is called unconditionally, and only where a resolver can apply.
const ResolvedSpan = ({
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

/** Inline code chip; a resolver may turn a file-naming span into a compact inline file reference. */
const InlineCode = ({className, children}: {className?: string; children?: ReactNode}) => {
    const useResolver = useContext(LinkResolverContext)
    const text = childrenToText(children).trim()
    const fallback = <code className={className}>{children}</code>
    if (!useResolver || !text) return fallback
    return <ResolvedSpan useResolver={useResolver} value={text} fallback={fallback} />
}

/** Only real anchor attributes — Streamdown also passes renderer internals we must not spread. */
interface AnchorProps {
    href?: string
    /** The href as the markdown wrote it, before harden rewrote it; see `rehypeAuthoredHrefs`. */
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
const Anchor = ({href, authoredHref = href, title, className, children}: AnchorProps) =>
    isProtocolRelativeHref(authoredHref) || isProtocolRelativeHref(href) ? (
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

/** The slice of a hast element the follow-up scan reads. */
interface HastNode {
    type: string
    tagName?: string
    value?: string
    properties?: {href?: unknown}
    children?: HastNode[]
}

/** Children that are blocks of their own: a nested paragraph or list scans itself. */
const BLOCK_TAGS = new Set(["p", "ul", "ol", "pre", "blockquote", "table", "div"])

const hastText = (node: HastNode): string =>
    node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(hastText).join("")

/** The code spans and relative hrefs a paragraph or list item names, in order, once each. */
const mentionsIn = (node: HastNode, out = new Set<string>()): Set<string> => {
    for (const child of node.children ?? []) {
        if (child.type !== "element" || BLOCK_TAGS.has(child.tagName ?? "")) continue
        if (child.tagName === "code") {
            const text = hastText(child).trim()
            if (text) out.add(text)
            continue
        }
        if (child.tagName === "a") {
            // The href is the anchor's mention; its label (often the same name as code) is not.
            const href = child.properties?.href
            if (typeof href === "string" && !isProtocolRelativeHref(href) && !isExternalHref(href))
                out.add(decodeDriveHref(href))
            continue
        }
        mentionsIn(child, out)
    }
    return out
}

/** `./chart.png`, `/chart.png` and `chart.png` claim as one name. */
const claimKey = (value: string) => value.replace(/^(?:\.\/|\/)+/, "")

/** Which follow-up block owns each key: the first in DOM order (blocks parse separately). */
class FollowUpClaims {
    private blocks = new Map<Element, string[]>()
    private owned = new Map<Element, string>()
    private listeners = new Set<() => void>()
    private pending = false
    subscribe = (listener: () => void) => {
        this.listeners.add(listener)
        return () => void this.listeners.delete(listener)
    }
    /** The keys `block` owns, joined: a string, so an unchanged block bails out of re-rendering. */
    ownedBy = (block: Element | null): string => (block ? (this.owned.get(block) ?? "") : "")
    set(block: Element, keys: string[] | null) {
        if (keys) this.blocks.set(block, keys)
        else this.blocks.delete(block)
        // Batched: a cleanup and the re-register after it settle as one change.
        if (this.pending) return
        this.pending = true
        queueMicrotask(() => {
            this.pending = false
            this.settle()
        })
    }
    private settle() {
        const ordered = [...this.blocks.keys()].sort((a, b) =>
            a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        )
        const taken = new Set<string>()
        const next = new Map<Element, string>()
        for (const block of ordered) {
            const mine = (this.blocks.get(block) ?? []).filter((key) => !taken.has(key))
            mine.forEach((key) => taken.add(key))
            next.set(block, mine.join("\n"))
        }
        const changed =
            next.size !== this.owned.size ||
            [...next].some(([block, keys]) => this.owned.get(block) !== keys)
        this.owned = next
        if (changed) this.listeners.forEach((listener) => listener())
    }
}

const FollowUpClaimsContext = createContext<FollowUpClaims | null>(null)

/** The values this block owns, rendered by the host; `display: contents` adds no spacing. */
const ClaimedFollowUps = ({
    values,
    render,
}: {
    values: string[]
    render: (values: string[]) => ReactNode
}) => {
    const claims = useContext(FollowUpClaimsContext)
    const [block, setBlock] = useState<HTMLDivElement | null>(null)
    const keysJson = JSON.stringify(values.map(claimKey))
    useLayoutEffect(() => {
        if (!block || !claims) return
        claims.set(block, JSON.parse(keysJson) as string[])
        return () => claims.set(block, null)
    }, [block, claims, keysJson])
    const getOwned = useCallback(() => claims?.ownedBy(block) ?? "", [claims, block])
    const ownedKeys = useSyncExternalStore(claims?.subscribe ?? noopSubscribe, getOwned, getOwned)
    const valuesJson = JSON.stringify(values)
    const owned = useMemo(() => {
        const keys = new Set(ownedKeys ? ownedKeys.split("\n") : [])
        return (JSON.parse(valuesJson) as string[]).filter((value) => keys.has(claimKey(value)))
    }, [ownedKeys, valuesJson])
    return (
        <div ref={setBlock} className="contents">
            {owned.length ? render(owned) : null}
        </div>
    )
}

const noopSubscribe = () => () => undefined

// Split out so the host hook is called unconditionally, and only claimable values subscribe.
const ResolvedFollowUps = ({
    useResolver,
    values,
}: {
    useResolver: UseChatMarkdownLinkResolver
    values: string[]
}) => {
    const link = useResolver()
    const render = link?.renderFollowUps
    const claimable = link?.claimsFollowUp
    const wantedJson = JSON.stringify(claimable ? values.filter(claimable) : values)
    // Names still being streamed claim nothing until they stop changing.
    const settledJson = useSettledValue(wantedJson)
    const wanted = useMemo(() => JSON.parse(settledJson) as string[], [settledJson])
    return render && wanted.length ? <ClaimedFollowUps values={wanted} render={render} /> : null
}

/** Follow-ups for one block, only where the host's resolver renders them. */
const FollowUps = ({node}: {node?: unknown}) => {
    const useResolver = useContext(LinkResolverContext)
    if (!useResolver || !node) return null
    const values = [...mentionsIn(node as HastNode)]
    if (!values.length) return null
    return <ResolvedFollowUps useResolver={useResolver} values={values} />
}

type BlockProps<T extends "p" | "li"> = ComponentProps<T> & {node?: unknown}

interface Position {
    start?: {line?: number; column?: number}
    end?: {line?: number; column?: number}
}

/** Streamdown's block memo (class + source span), so a streamed token re-renders only its block. */
const sameBlock = (
    a: {className?: string; node?: unknown},
    b: {className?: string; node?: unknown},
) => {
    if (a.className !== b.className) return false
    const pa = (a.node as {position?: Position} | undefined)?.position
    const pb = (b.node as {position?: Position} | undefined)?.position
    if (!pa || !pb) return !pa && !pb
    return (
        pa.start?.line === pb.start?.line &&
        pa.start?.column === pb.start?.column &&
        pa.end?.line === pb.end?.line &&
        pa.end?.column === pb.end?.column
    )
}

/** Streamdown's paragraph (a lone image or code block unwrapped) plus its follow-ups. */
const Paragraph = memo(({node, children, ...rest}: BlockProps<"p">) => {
    const kids = (Array.isArray(children) ? children : [children]).filter(
        (child) => child != null && child !== "",
    )
    if (kids.length === 1 && isValidElement(kids[0])) {
        const props = kids[0].props as {node?: HastNode}
        const tag = props.node?.tagName
        if (tag === "img" || (tag === "code" && "data-block" in props)) return <>{children}</>
    }
    return (
        <>
            <p {...rest}>{children}</p>
            <FollowUps node={node} />
        </>
    )
}, sameBlock)
Paragraph.displayName = "ChatMarkdownParagraph"

/** Streamdown's list item (same classes), with the follow-ups for its own inline text. */
const ListItem = memo(
    ({node, children, className, ...rest}: BlockProps<"li">) => (
        <li
            className={["py-1 [&>p]:inline", className].filter(Boolean).join(" ")}
            data-streamdown="list-item"
            {...rest}
        >
            {children}
            <FollowUps node={node} />
        </li>
    ),
    sameBlock,
)
ListItem.displayName = "ChatMarkdownListItem"

/** The hast property that keeps an anchor's href as the markdown wrote it. */
const AUTHORED_HREF = "dataAuthoredHref"

interface AuthoredHrefNode {
    type: string
    tagName?: string
    properties?: Record<string, unknown> | null
    children?: AuthoredHrefNode[] | null
}

/**
 * Keeps each anchor's href as written: after sanitize, before the relative-link respelling and
 * harden. Harden rewrites `//host/path`, `./path` and `path` all to `/path`, so without this the
 * anchor could not tell a path of this app from one that named another host. The anchor reads it
 * back with `authoredHrefOf`; it never reaches the DOM.
 */
const rehypeAuthoredHrefs = () => (tree: AuthoredHrefNode) => {
    const walk = (node: AuthoredHrefNode) => {
        if (node.type === "element" && node.tagName === "a" && node.properties) {
            const href = node.properties.href
            if (typeof href === "string") node.properties[AUTHORED_HREF] = href
        }
        for (const child of node.children ?? []) if (child) walk(child)
    }
    walk(tree)
    return tree
}

const authoredHrefOf = (node: unknown): string | undefined => {
    const value = (node as AuthoredHrefNode | undefined)?.properties?.[AUTHORED_HREF]
    return typeof value === "string" ? value : undefined
}

/** Module-scope: fresh literals would churn Streamdown's prop identity on every streamed token.
 * Exported so the link gates can be asserted without driving a full Streamdown render. */
export const chatMarkdownComponents: Components = {
    inlineCode: ({className, children}) => (
        <InlineCode className={className}>{children}</InlineCode>
    ),
    a: ({href, title, className, children, node}) => (
        <Anchor href={href} authoredHref={authoredHrefOf(node)} title={title} className={className}>
            {children}
        </Anchor>
    ),
    p: Paragraph,
    li: ListItem,
    table: ({node, children}) => (
        <ChatTable node={node as TableHastNode | undefined}>{children}</ChatTable>
    ),
    th: ({node, style, children}) => (
        <ChatTableCell as="th" node={node as TableHastNode | undefined} style={style}>
            {children}
        </ChatTableCell>
    ),
    td: ({node, style, children}) => (
        <ChatTableCell as="td" node={node as TableHastNode | undefined} style={style}>
            {children}
        </ChatTableCell>
    ),
}

/** Streamdown's own list, with the authored-href record and the link gates BEFORE its harden
 * gate; the prop replaces the defaults. */
const {harden, ...beforeHarden} = defaultRehypePlugins
export const MD_REHYPE_PLUGINS = withExplicitRelativeLinks({
    ...beforeHarden,
    authoredHrefs: rehypeAuthoredHrefs,
    harden,
})

const isHttpsUrl = (value: unknown): boolean => {
    if (typeof value !== "string") return false
    try {
        return new URL(value).protocol === "https:"
    } catch {
        return false
    }
}

interface HttpsOnlyNode {
    type: string
    tagName?: string
    value?: string
    properties?: Record<string, unknown> | null
    children?: HttpsOnlyNode[] | null
}

/** Refuse every link and image that is not an absolute https URL, in the shape harden leaves.
 * Runs AFTER harden, on the targets the browser will get, so no spelling in the source matters. */
const rehypeHttpsOnly = () => (tree: HttpsOnlyNode) => {
    const walk = (node: HttpsOnlyNode) => {
        const target =
            node.tagName === "a"
                ? node.properties?.href
                : node.tagName === "img"
                  ? node.properties?.src
                  : null
        if (node.type === "element" && target !== null && !isHttpsUrl(target)) {
            const label =
                node.tagName === "img"
                    ? [{type: "text", value: String(node.properties?.alt || "image")}]
                    : (node.children ?? [])
            node.tagName = "span"
            node.properties = {
                title: `Blocked URL: ${String(target ?? "")}`,
                className: ["text-gray-500"],
            }
            node.children = [...label, {type: "text", value: " [blocked]"}]
            // A blocked link keeps its children, and one of them may be an image.
        }
        for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
    return tree
}

const MD_REHYPE_PLUGINS_HTTPS_ONLY = [...MD_REHYPE_PLUGINS, rehypeHttpsOnly]

/** One Shiki theme whose colors are theme variables (code-* in theme.config.ts), so it follows light and dark. */
const codeTheme = (type: "light" | "dark"): ThemeInput => ({
    name: `agenta-${type}`,
    type,
    colors: {"editor.foreground": "var(--foreground)", "editor.background": "var(--background)"},
    tokenColors: [
        {
            scope: ["comment", "punctuation.definition.comment", "punctuation", "meta.brace"],
            settings: {foreground: "var(--muted-foreground)"},
        },
        {
            scope: ["keyword", "storage", "storage.type", "storage.modifier", "keyword.operator"],
            settings: {foreground: "var(--code-keyword)"},
        },
        {
            scope: ["string", "string.quoted", "markup.inline.raw", "markup.fenced_code"],
            settings: {foreground: "var(--code-string)"},
        },
        {
            scope: ["constant", "constant.numeric", "constant.language", "variable.other.constant"],
            settings: {foreground: "var(--code-number)"},
        },
        {
            scope: [
                "entity.name.function",
                "support.function",
                "entity.name.type",
                "entity.name.class",
                "entity.name.tag",
                "support.class",
            ],
            settings: {foreground: "var(--code-function)"},
        },
        {
            scope: [
                "variable.parameter",
                "meta.object-literal.key",
                "support.type.property-name",
                "entity.other.attribute-name",
                "variable.other.property",
            ],
            settings: {foreground: "var(--code-property)"},
        },
    ],
})
const SHIKI_THEMES: [ThemeInput, ThemeInput] = [codeTheme("light"), codeTheme("dark")]

/**
 * Fence languages the model writes that Shiki knows under another id. `bundledLanguagesInfo`
 * carries Shiki's own aliases (`sh` → `bash`), but not these, and an unknown id highlights as
 * plain text — an `env` fence rendered every line in one colour.
 */
const LANGUAGE_ALIASES: Record<string, string> = {
    env: "dotenv",
    ".env": "dotenv",
    shell: "bash",
    zsh: "bash",
    console: "bash",
    yml: "yaml",
    jsonc: "json",
}
const aliasLanguage = <T extends string>(language: T): T =>
    (LANGUAGE_ALIASES[language.trim().toLowerCase()] ?? language) as T

/**
 * Shiki fences, themed here rather than through Streamdown's `shikiTheme`: the plugin's own
 * themes win over that prop, so the pre-built `code` export silently kept GitHub's palette.
 * Wrapped so our aliases apply before the plugin decides whether it can highlight at all.
 */
const codePlugin = lazyMarkdownPlugin(async (): Promise<CodeHighlighterPlugin> => {
    const {createCodePlugin} = await import("@streamdown/code")
    const shiki = createCodePlugin({themes: SHIKI_THEMES})
    return {
        ...shiki,
        supportsLanguage: (language) => shiki.supportsLanguage(aliasLanguage(language)),
        highlight: (options, callback) =>
            shiki.highlight({...options, language: aliasLanguage(options.language)}, callback),
    }
})

/** KaTeX math ($$…$$), loaded like Shiki on the first message that needs it. */
const mathPlugin = lazyMarkdownPlugin(() => import("@streamdown/math").then((m) => m.math))

/** Copy button on fences; tables draw their own chrome (`ChatTable`), mermaid none. */
const MD_CONTROLS = {code: {copy: true, download: false}, mermaid: false, table: false} as const

export interface ChatMarkdownProps {
    content: string
    /** Typography + token layer owned by the host surface (antd on desktop, shadcn on mobile). */
    baseClassName: string
    /** Per-call-site tweak appended after `baseClassName`. */
    className?: string
    /** Text is still growing or still being revealed: keep incomplete-markdown healing on. */
    streaming?: boolean
    /** Without it, code spans and relative links render plain. */
    useLinkResolver?: UseChatMarkdownLinkResolver
    /** Streamdown's control glyphs (the fence's copy / copied pair); keep at module scope on the host. */
    icons?: Partial<IconMap>
    /** For remote content: a link or image that is not an absolute https URL renders blocked. */
    httpsOnly?: boolean
}

/**
 * Shared agent-chat markdown renderer for desktop and mobile. Presentational only — the typing
 * reveal (`useTypewriter`) stays with each host so it is never applied twice.
 *
 * Sanitization is Streamdown's default rehype pipeline (`rehype-raw → rehype-sanitize (GitHub
 * schema) → rehype-harden`): document-affecting tags, handlers, and javascript: URLs are stripped.
 * `Anchor` adds the one gate harden does not apply, on a target that resolves to a host (#6666).
 *
 * Memoized on props so settled parts of a streaming message skip re-parsing on every token.
 */
const ChatMarkdown = ({
    content,
    baseClassName,
    className,
    streaming = false,
    useLinkResolver,
    icons,
    httpsOnly = false,
}: ChatMarkdownProps) => {
    const [claims] = useState(() => new FollowUpClaims())
    const needs = detectMarkdownPlugins(content)
    const math = useLazyMarkdownPlugin(mathPlugin, needs.math)
    const code = useLazyMarkdownPlugin(codePlugin, needs.code)
    const plugins = useMemo(() => ({math, code}), [math, code])
    return (
        <LinkResolverContext.Provider value={useLinkResolver ?? null}>
            <FollowUpClaimsContext.Provider value={claims}>
                <Streamdown
                    className={[CHAT_MARKDOWN_STRUCTURAL_CLASS, baseClassName, className]
                        .filter(Boolean)
                        .join(" ")}
                    components={chatMarkdownComponents}
                    rehypePlugins={httpsOnly ? MD_REHYPE_PLUGINS_HTTPS_ONLY : MD_REHYPE_PLUGINS}
                    plugins={plugins}
                    // Finished blocks are memoized on their text, so a plugin that lands after
                    // them only takes effect on a new tree.
                    key={`${Boolean(math)}:${Boolean(code)}`}
                    controls={MD_CONTROLS}
                    icons={icons}
                    shikiTheme={SHIKI_THEMES}
                    lineNumbers={false}
                    mode={streaming ? "streaming" : "static"}
                    parseIncompleteMarkdown={streaming}
                    animated={false}
                >
                    {content}
                </Streamdown>
            </FollowUpClaimsContext.Provider>
        </LinkResolverContext.Provider>
    )
}

export default memo(ChatMarkdown)
