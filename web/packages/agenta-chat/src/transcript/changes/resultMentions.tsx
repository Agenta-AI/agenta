/**
 * Result mentions: the answer names what the turn saved, and that name becomes a pill that opens
 * the receipt (R2). A result registers its name and its pill; the answer's markdown wraps the first
 * place it finds the name; a result the answer never names shows its pill under the answer.
 */
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactNode,
} from "react"

import {ChatAnchor} from "../../components/ChatAnchor"

export interface ResultMention {
    id: string
    /** The words the answer is searched for ("Design Audit Greeter"). */
    text: string
    /**
     * The pill, given the words as the answer wrote them and the link they carried, if any: the
     * href after harden, and the href as the markdown wrote it, for the same gate a plain link gets.
     */
    render: (text: ReactNode, href?: string, authoredHref?: string) => ReactNode
}

/** Which rendered element owns each mention: only the first place it shows becomes a pill. */
class MentionClaims {
    private owners = new Map<string, string>()
    private listeners = new Set<() => void>()
    private version = 0
    claim(id: string, token: string): boolean {
        const owner = this.owners.get(id)
        if (owner === undefined) {
            this.owners.set(id, token)
            return true
        }
        return owner === token
    }
    release(id: string, token: string) {
        if (this.owners.get(id) !== token) return
        this.owners.delete(id)
        this.notify()
    }
    has = (id: string) => this.owners.has(id)
    notify() {
        this.version++
        this.listeners.forEach((listener) => listener())
    }
    subscribe = (listener: () => void) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }
    snapshot = () => this.version
}

/** Ticks when a result redraws, so a pill inside the memoized answer redraws with it. */
class MentionRenders {
    private listeners = new Set<() => void>()
    private version = 0
    bump() {
        this.version++
        this.listeners.forEach((listener) => listener())
    }
    subscribe = (listener: () => void) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }
    snapshot = () => this.version
}

interface ResultMentionsValue {
    mentions: readonly ResultMention[]
    register: (mention: ResultMention) => () => void
    claims: MentionClaims
    renders: MentionRenders
    /** The answer holds these words, so it may show the pill itself. */
    named: (text: string) => boolean
}

const ResultMentionsContext = createContext<ResultMentionsValue | null>(null)

/** Scopes one turn: its results and its answer share the mentions. */
export const ResultMentionsProvider = ({
    answer,
    children,
}: {
    /** The turn's words. A result they do not name shows at once, so nothing moves. */
    answer: string
    children: ReactNode
}) => {
    const [mentions, setMentions] = useState<readonly ResultMention[]>([])
    const [claims] = useState(() => new MentionClaims())
    const [renders] = useState(() => new MentionRenders())
    const register = useCallback((mention: ResultMention) => {
        setMentions((list) => [...list.filter((item) => item.id !== mention.id), mention])
        return () => setMentions((list) => list.filter((item) => item.id !== mention.id))
    }, [])
    const words = answer.toLowerCase()
    const named = useCallback((text: string) => words.includes(text.toLowerCase()), [words])
    const value = useMemo(
        () => ({mentions, register, claims, renders, named}),
        [mentions, register, claims, renders, named],
    )
    return <ResultMentionsContext.Provider value={value}>{children}</ResultMentionsContext.Provider>
}

/** The mentions the markdown should look for, with no provider an empty list. */
export const useResultMentions = () => useContext(ResultMentionsContext)?.mentions ?? EMPTY

const EMPTY: readonly ResultMention[] = []

/**
 * Registers a result's pill. `shown` is true while the answer shows it, so the caller can leave it
 * out of the line under the answer; `ready` turns true once the answer has had a frame to claim it.
 */
export const useRegisterResultMention = (
    mention: ResultMention | null,
): {shown: boolean; ready: boolean} => {
    const ctx = useContext(ResultMentionsContext)
    // With no answer to claim it, the line under the answer can show the pill at once.
    const [ready, setReady] = useState(!ctx)
    const register = ctx?.register
    const id = mention?.id
    const text = mention?.text
    // The latest pill, read when the answer draws it: registering again on every render would loop.
    const renderRef = useRef(mention?.render)
    renderRef.current = mention?.render
    useEffect(() => {
        if (!register || !id || !text) return
        return register({
            id,
            text,
            render: (words, href, authoredHref) =>
                renderRef.current?.(words, href, authoredHref) ?? words,
        })
    }, [register, id, text])
    // Ready a frame after the turn lists the mention: the answer drew with it and took its claim.
    const listed = Boolean(id && ctx?.mentions.some((item) => item.id === id))
    useEffect(() => {
        if (ready || !register || (id && text && !listed)) return
        const frame = requestAnimationFrame(() => setReady(true))
        return () => cancelAnimationFrame(frame)
    }, [ready, register, id, text, listed])
    // The result's pill may have changed (a session that finished): the answer's copy redraws too.
    const renders = ctx?.renders
    useEffect(() => {
        renders?.bump()
    })
    const claims = ctx?.claims
    useSyncExternalStore(
        claims?.subscribe ?? noopSubscribe,
        claims?.snapshot ?? zero,
        claims?.snapshot ?? zero,
    )
    return {
        shown: Boolean(id && claims?.has(id)),
        ready: ready || !text || !ctx?.named(text),
    }
}

const noopSubscribe = () => () => {}
const zero = () => 0

/** The element the rehype plugin puts around a mention; the first one becomes the pill. */
export const MentionElement = ({
    "data-mention": id,
    "data-href": href,
    "data-authored-href": authoredHref,
    children,
}: {
    "data-mention"?: string
    "data-href"?: string
    /** The link's href as the markdown wrote it, kept for the same gate a plain link gets. */
    "data-authored-href"?: string
    children?: ReactNode
}) => {
    const ctx = useContext(ResultMentionsContext)
    const token = useId()
    const mention = ctx?.mentions.find((item) => item.id === id)
    // Redraws when a claim moves: a remounted answer takes the claim only after the old one lets go.
    useSyncExternalStore(
        ctx?.claims.subscribe ?? noopSubscribe,
        ctx?.claims.snapshot ?? zero,
        ctx?.claims.snapshot ?? zero,
    )
    useSyncExternalStore(
        ctx?.renders.subscribe ?? noopSubscribe,
        ctx?.renders.snapshot ?? zero,
        ctx?.renders.snapshot ?? zero,
    )
    // Claimed in render, so the line under the answer never shows the pill for a frame.
    const owns = Boolean(ctx && id && mention && ctx.claims.claim(id, token))
    useEffect(() => {
        if (!ctx || !id || !mention) return
        if (ctx.claims.claim(id, token)) ctx.claims.notify()
        return () => ctx.claims.release(id, token)
    }, [ctx, id, mention, token])
    if (owns && mention) return <>{mention.render(children, href, authoredHref)}</>
    // Not the pill: a link the answer wrote stays a link.
    return href ? (
        <ChatAnchor href={href} authoredHref={authoredHref}>
            {children}
        </ChatAnchor>
    ) : (
        <>{children}</>
    )
}

export const MENTION_TAG = "ag-mention"

interface HastNode {
    type: string
    tagName?: string
    value?: string
    properties?: Record<string, unknown>
    children?: HastNode[]
}

const SKIP = new Set(["code", "pre", "a", MENTION_TAG])

const QUOTES: Record<string, string> = {'"': '"', "'": "'", "“": "”", "‘": "’", "«": "»"}

const textOf = (node: HastNode): string =>
    node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("")

/**
 * Wraps the first place each mention's words show in the text (not in code or a link). Runs after
 * the sanitizer, so the wrapper element survives.
 */
export const rehypeResultMentions =
    ({mentions}: {mentions: readonly {id: string; text: string}[]}) =>
    (tree: HastNode) => {
        const pending = new Map(
            mentions.filter((item) => item.text.trim()).map((item) => [item.id, item.text]),
        )
        const walk = (node: HastNode) => {
            if (!pending.size || !node.children) return
            const next: HastNode[] = []
            for (const child of node.children) {
                // A link whose words are the mention's (the agent's page) becomes the pill whole.
                if (child.type === "element" && child.tagName === "a") {
                    const words = textOf(child).trim().toLowerCase()
                    const hit = [...pending].find(([, text]) => text.toLowerCase() === words)
                    const href = child.properties?.href
                    const authored = child.properties?.dataAuthoredHref
                    if (hit) {
                        pending.delete(hit[0])
                        next.push({
                            type: "element",
                            tagName: MENTION_TAG,
                            properties: {
                                dataMention: hit[0],
                                ...(typeof href === "string" ? {dataHref: href} : {}),
                                ...(typeof authored === "string"
                                    ? {dataAuthoredHref: authored}
                                    : {}),
                            },
                            children: child.children,
                        })
                        continue
                    }
                }
                if (child.type === "element" && SKIP.has(child.tagName ?? "")) {
                    next.push(child)
                    continue
                }
                if (child.type !== "text" || !child.value) {
                    walk(child)
                    next.push(child)
                    continue
                }
                let rest = child.value
                let found = true
                while (found && pending.size) {
                    found = false
                    let best: {id: string; at: number; length: number} | null = null
                    const lower = rest.toLowerCase()
                    for (const [id, text] of pending) {
                        const at = lower.indexOf(text.toLowerCase())
                        if (at >= 0 && (!best || at < best.at)) best = {id, at, length: text.length}
                    }
                    if (best) {
                        found = true
                        pending.delete(best.id)
                        const end = best.at + best.length
                        // The pill replaces quotes around the name: "Greeting test" reads as the pill.
                        const quoted =
                            best.at > 0 && QUOTES[rest[best.at - 1]] === rest[end] && rest[end]
                        const from = quoted ? best.at - 1 : best.at
                        const to = quoted ? end + 1 : end
                        if (from) next.push({type: "text", value: rest.slice(0, from)})
                        next.push({
                            type: "element",
                            tagName: MENTION_TAG,
                            properties: {dataMention: best.id},
                            children: [{type: "text", value: rest.slice(best.at, end)}],
                        })
                        rest = rest.slice(to)
                    }
                }
                if (rest) next.push({type: "text", value: rest})
            }
            node.children = next
        }
        walk(tree)
    }
