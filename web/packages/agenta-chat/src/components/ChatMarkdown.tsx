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
    type ReactNode,
} from "react"

import {
    decodeDriveHref,
    isExternalHref,
    isProtocolRelativeHref,
    withExplicitRelativeLinks,
} from "@agenta/entity-ui/drive"
import {WebImage} from "@agenta/entity-ui/drive"
import {createT, textVersionAtom} from "@agenta/i18n"
import chatChatMarkdownCatalog from "@agenta/i18n/catalogs/chat.chatMarkdown"
import chatTurnFooterCatalog from "@agenta/i18n/catalogs/chat.turnFooter"
import {useSettledValue} from "@agenta/shared/hooks"
import {cn} from "@agenta/ui/ui"
import type {CodeHighlighterPlugin} from "@streamdown/code"
import type {MathPlugin} from "@streamdown/math"
import {useAtomValue} from "jotai"
import {
    defaultRehypePlugins,
    defaultRemarkPlugins,
    Streamdown,
    type Components,
    type IconMap,
    type ThemeInput,
} from "streamdown"

import {toMentionLinks} from "../assets/userMentions"
import {
    MENTION_TAG,
    MentionElement,
    rehypeResultMentions,
    useResultMentions,
} from "../transcript/changes/resultMentions"

import {
    ChatAnchor,
    LinkResolverContext,
    ResolvedSpan,
    type UseChatMarkdownLinkResolver,
} from "./ChatAnchor"
import {
    detectMarkdownPlugins,
    lazyMarkdownPlugin,
    useLazyMarkdownPlugin,
} from "./chatMarkdownPlugins"
import {ChatTable, ChatTableCell} from "./ChatTable"
import type {HastNode as TableHastNode} from "./chatTableModel"
import {DIFF_RENDERERS} from "./DiffFence"
import {remarkAsTyped} from "./remarkAsTyped"

export type {ChatMarkdownLinkResolver, UseChatMarkdownLinkResolver} from "./ChatAnchor"

const tNow = createT(chatChatMarkdownCatalog)
const tCopy = createT(chatTurnFooterCatalog)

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

/** Inline code chip; a resolver may turn a file-naming span into a compact inline file reference. */
const InlineCode = ({className, children}: {className?: string; children?: ReactNode}) => {
    const useResolver = useContext(LinkResolverContext)
    const text = childrenToText(children).trim()
    const fallback = <code className={className}>{children}</code>
    if (!useResolver || !text) return fallback
    return <ResolvedSpan useResolver={useResolver} value={text} fallback={fallback} />
}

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

type BlockProps<T extends "p" | "li" | "ol"> = ComponentProps<T> & {node?: unknown}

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

const isImage = (child: unknown): boolean =>
    isValidElement(child) && (child.props as {node?: HastNode} | null)?.node?.tagName === "img"

/** Streamdown's paragraph (a lone code block unwrapped, pictures in a row) plus its follow-ups. */
const Paragraph = memo(({node, children, ...rest}: BlockProps<"p">) => {
    const kids = (Array.isArray(children) ? children : [children]).filter(
        (child) => child != null && child !== "",
    )
    if (kids.length === 1 && isValidElement(kids[0])) {
        const props = kids[0].props as {node?: HastNode}
        const tag = props.node?.tagName
        if (tag === "code" && "data-block" in props) return <>{children}</>
    }
    const images = kids.filter(isImage)
    if (images.length) {
        const words = kids.some((kid) => !isImage(kid) && (typeof kid !== "string" || kid.trim()))
        return words ? (
            // A picture card is a block: no paragraph can hold it.
            <div className={rest.className}>{children}</div>
        ) : (
            <div className={cn("grid gap-2", images.length > 1 && "@[608px]:grid-cols-2")}>
                {images}
            </div>
        )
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
            className={["[&>p]:inline", className].filter(Boolean).join(" ")}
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

/** Streamdown's ordered list (same classes). `data-digits` is how many its last number has, for the indent. */
const OrderedList = memo(({node, children, className, ...rest}: BlockProps<"ol">) => {
    const items = (node as HastNode | undefined)?.children?.filter(({tagName}) => tagName === "li")
    const last = Number(rest.start ?? 1) + (items?.length ?? 1) - 1
    return (
        <ol
            {...rest}
            className={cn("list-inside list-decimal whitespace-normal [li_&]:pl-6", className)}
            data-digits={Math.min(String(last).length, 3)}
            data-streamdown="ordered-list"
        >
            {children}
        </ol>
    )
}, sameBlock)
OrderedList.displayName = "ChatMarkdownOrderedList"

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
 * back with `authoredHrefOf`, and `rehypeResultMentions` (after harden) carries it onto a mention;
 * it never reaches the DOM.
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
        <ChatAnchor
            href={href}
            authoredHref={authoredHrefOf(node)}
            title={title}
            className={className}
        >
            {children}
        </ChatAnchor>
    ),
    p: Paragraph,
    img: ({src, alt}) => <WebImage src={typeof src === "string" ? src : undefined} alt={alt} />,
    li: ListItem,
    ol: OrderedList,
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
    // The rehype plugin's wrapper around a result the answer names (R2).
    ...({[MENTION_TAG]: MentionElement} as Components),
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
                title: tNow("chat.chatMarkdown.blockedUrl", {url: String(target ?? "")}),
                className: ["text-muted-foreground"],
            }
            node.children = [
                ...label,
                {type: "text", value: " "},
                {type: "text", value: tNow("chat.chatMarkdown.blocked")},
            ]
            // A blocked link keeps its children, and one of them may be an image.
        }
        for (const child of node.children ?? []) walk(child)
    }
    walk(tree)
    return tree
}

const MD_REHYPE_PLUGINS_HTTPS_ONLY = [...MD_REHYPE_PLUGINS, rehypeHttpsOnly]

/** One Shiki theme whose colors are theme variables (code-* in theme.config.ts), so it follows
 * light and dark. It colors only keywords, names and comments; the rest is the text color. */
const codeTheme = (type: "light" | "dark"): ThemeInput => ({
    name: `agenta-${type}`,
    type,
    colors: {"editor.foreground": "var(--foreground)", "editor.background": "var(--muted)"},
    tokenColors: [
        {
            scope: ["comment", "punctuation.definition.comment"],
            settings: {foreground: "var(--muted-foreground)"},
        },
        {
            scope: ["keyword", "storage", "storage.type", "storage.modifier"],
            settings: {foreground: "var(--code-keyword)"},
        },
        {
            scope: [
                "entity.name.function",
                "support.function",
                "entity.name.type",
                "entity.name.class",
                "entity.name.tag",
                "support.class",
                "support.type.property-name",
            ],
            settings: {foreground: "var(--code-function)"},
        },
    ],
})
const SHIKI_THEMES: [ThemeInput, ThemeInput] = [codeTheme("light"), codeTheme("dark")]

/**
 * Fence languages the model writes that Shiki knows under another id. `bundledLanguagesInfo`
 * carries Shiki's own aliases, but not these. A command has no syntax colors: every shell
 * language draws as plain text.
 */
const LANGUAGE_ALIASES: Record<string, string> = {
    env: "dotenv",
    ".env": "dotenv",
    yml: "yaml",
    jsonc: "json",
    ...Object.fromEntries(
        [
            "bash",
            "sh",
            "shell",
            "shellscript",
            "zsh",
            "fish",
            "console",
            "shellsession",
            "powershell",
            "ps1",
            "bat",
            "cmd",
        ].map((language) => [language, "text"]),
    ),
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

/** KaTeX math ($$…$$), loaded like Shiki. MathML only: the browser draws it with no stylesheet. */
const mathPlugin = lazyMarkdownPlugin(async (): Promise<MathPlugin> => {
    const {math} = await import("@streamdown/math")
    if (!Array.isArray(math.rehypePlugin)) return math
    const [plugin, options] = math.rehypePlugin
    return {...math, rehypePlugin: [plugin, {...options, output: "mathml"}]}
})

const REMARK_PLUGINS = Object.values(defaultRemarkPlugins)
const AS_TYPED_REMARK_PLUGINS = [...REMARK_PLUGINS, remarkAsTyped]

/** Copy button on fences; tables draw their own chrome (`ChatTable`), mermaid none. */
const MD_CONTROLS = {code: {copy: true, download: false}, mermaid: false, table: false} as const
/** Inside a card that has its own Copy, a fence has none. */
const NO_CONTROLS = {code: false, mermaid: false, table: false} as const

export interface ChatMarkdownProps {
    content: string
    /** Typography and token classes the host owns. */
    baseClassName: string
    /** Per-call-site tweak appended after `baseClassName`. */
    className?: string
    /** A fence's own Copy; off where the text sits in a card that copies it already. */
    codeControls?: boolean
    /** Text is still growing or still being revealed: keep incomplete-markdown healing on. */
    streaming?: boolean
    /** Without it, code spans and relative links render plain. */
    useLinkResolver?: UseChatMarkdownLinkResolver
    /** Streamdown's control glyphs (the fence's copy / copied pair); keep at module scope on the host. */
    icons?: Partial<IconMap>
    /** For remote content: a link or image that is not an absolute https URL renders blocked. */
    httpsOnly?: boolean
    /** A user turn: tags and line breaks stay as typed, and mentions draw as the composer's chips. */
    asTyped?: boolean
    /** With `asTyped`: the skills of the agent, the only `/name` words that draw as chips. */
    skills?: ReadonlySet<string>
}

/**
 * The agent chat's markdown renderer. Presentational only — the typing
 * reveal (`useTypewriter`) stays with each host so it is never applied twice.
 *
 * Sanitization is Streamdown's default rehype pipeline (`rehype-raw → rehype-sanitize (GitHub
 * schema) → rehype-harden`): document-affecting tags, handlers, and javascript: URLs are stripped.
 * `ChatAnchor` adds the one gate harden does not apply, on a target that resolves to a host (#6666).
 *
 * Memoized on props so settled parts of a streaming message skip re-parsing on every token.
 */
const ChatMarkdown = ({
    content,
    baseClassName,
    className,
    codeControls = true,
    streaming = false,
    useLinkResolver,
    icons,
    httpsOnly = false,
    asTyped = false,
    skills,
}: ChatMarkdownProps) => {
    const [claims] = useState(() => new FollowUpClaims())
    const needs = detectMarkdownPlugins(content)
    // A text that streamed here keeps its blocks: one tree at the end would drop a selection in it.
    const [streamed, setStreamed] = useState(streaming)
    if (streaming && !streamed) setStreamed(true)
    const math = useLazyMarkdownPlugin(mathPlugin, needs.math)
    const code = useLazyMarkdownPlugin(codePlugin, needs.code)
    // The blocked-link words are read when the tree is built: a new language builds it again.
    const textVersion = useAtomValue(textVersionAtom)
    // What this turn saved: the answer's first mention of each becomes its pill.
    const mentions = useResultMentions()
    const mentionKey = mentions.map((item) => `${item.id}=${item.text}`).join("|")
    const rehypePlugins = useMemo(() => {
        const base = httpsOnly ? MD_REHYPE_PLUGINS_HTTPS_ONLY : MD_REHYPE_PLUGINS
        const list = mentions.map(({id, text}) => ({id, text}))
        return list.length
            ? ([...base, [rehypeResultMentions, {mentions: list}]] as typeof base)
            : [...base]
    }, [httpsOnly, mentionKey, textVersion])
    const plugins = useMemo(() => ({math, code, renderers: DIFF_RENDERERS}), [math, code])
    // The fence's Copy names itself in the reader's language.
    const translations = useMemo(
        () => ({copyCode: tCopy("chat.turnFooter.copy"), copied: tCopy("chat.turnFooter.copied")}),
        [textVersion],
    )
    return (
        <LinkResolverContext.Provider value={useLinkResolver ?? null}>
            <FollowUpClaimsContext.Provider value={claims}>
                <Streamdown
                    className={[CHAT_MARKDOWN_STRUCTURAL_CLASS, baseClassName, className]
                        .filter(Boolean)
                        .join(" ")}
                    components={chatMarkdownComponents}
                    rehypePlugins={rehypePlugins}
                    remarkPlugins={asTyped ? AS_TYPED_REMARK_PLUGINS : REMARK_PLUGINS}
                    plugins={plugins}
                    // Finished blocks are memoized on their text, so maths or a mention that lands
                    // after them only takes effect on a new tree. A fence reads its colours itself.
                    key={`${Boolean(math)}:${mentionKey}`}
                    controls={codeControls ? MD_CONTROLS : NO_CONTROLS}
                    icons={icons}
                    translations={translations}
                    shikiTheme={SHIKI_THEMES}
                    lineNumbers={false}
                    mode={streamed ? "streaming" : "static"}
                    parseIncompleteMarkdown={streaming}
                    animated={false}
                >
                    {asTyped ? toMentionLinks(content, skills) : content}
                </Streamdown>
            </FollowUpClaimsContext.Provider>
        </LinkResolverContext.Provider>
    )
}

export default memo(ChatMarkdown)
