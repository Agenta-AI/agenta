/** The sandbox root every path in a session sits under. Machine-generated and identical on every
 * row, so it is pure noise; id-looking segments (8+ chars with a digit) go with it, and so does the
 * agent's own folder at the end of a path.
 *
 * Three parents, because the runner builds three roots: `/var/lib` is the local durable one,
 * `/home/sandbox` the Daytona one, and `/tmp` both the local ephemeral cwd and the durable root
 * used before the 2026-09 move. Sessions recorded then keep those paths forever. */
const SANDBOX_ROOT =
    /(?:\/var\/lib|\/home\/sandbox|\/tmp)\/agenta[\w-]*\/(?:mounts\/)?(?:(?=[\w-]*\d)[\w-]{8,}\/)*(?:[0-9a-f]{8}-[0-9a-f-]{20,}[\w-]*(?=[\s;|&"')]|$))?/g

/** Drop the `/bin/bash -lc "…"` wrapper Codex adds, and only then its quotes: an unwrapped
 * command may legitimately end in one (`-name '*.md'`). */
const unwrapShell = (command: string): string => {
    const body = command.replace(/^\/bin\/[a-z]*sh\s+-\w+\s+/, "")
    if (body === command) return body
    const quote = body[0]
    if (quote !== '"' && quote !== "'") return body
    return body.slice(1, body.endsWith(quote) ? -1 : undefined)
}

/** A leading `cd <somewhere>` only positions the real command. */
const LEADING_CD = /^\s*cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)[^\S\n]*(?:&&|;|\n)\s*/

const withoutLeadingCd = (command: string): string => {
    const rest = command.replace(LEADING_CD, "")
    return rest === command ? command : withoutLeadingCd(rest)
}

/** A text without the path to the agent's files. */
export const withoutAgentRoot = (text: string): string => text.replace(SANDBOX_ROOT, "")

/** A command as a row names it: no login shell, no leading `cd`, no path to the agent's files. */
export const readableCommand = (command: string): string => {
    const short = withoutAgentRoot(withoutLeadingCd(unwrapShell(command))).trim()
    return short || command.trim()
}

/** A command that does nothing (`true`, `:`). */
export const isEmptyCommand = (command: string): boolean =>
    /^(?:true|:)?$/.test(withoutLeadingCd(unwrapShell(command)).trim())

const READERS = new Set(["cat", "echo", "find", "grep", "head", "ls", "sed", "tail", "true", "wc"])
/** The flags that make a reader write, or run something else. */
const WRITING_FLAGS: Partial<Record<string, RegExp>> = {
    find: /^-(?:exec|delete|ok|fprint|fls)/,
    sed: /^(?:-[a-zA-Z]*i|--in-place)/,
}

/** A redirect that writes no file, a separator, or one word with its quotes. */
const TOKEN =
    /[^\S\n]*(?:(?<quiet>\d?>{1,2}\s*(?:\/dev\/null|&\d))|(?<next>&&|\|\||[;|\n])|(?<word>(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s;&|<>"'\\])+))/y

interface Stage {
    words: string[]
    piped: boolean
}

/** The commands of a plain line; null when it writes a file or runs something inside. */
const stagesOf = (command: string): Stage[] | null => {
    const text = unwrapShell(command).trim()
    if (/`|\$\(/.test(text)) return null
    const stages: Stage[] = [{words: [], piped: false}]
    TOKEN.lastIndex = 0
    while (TOKEN.lastIndex < text.length) {
        const token = TOKEN.exec(text)?.groups
        if (!token) return null
        if (token.next) stages.push({words: [], piped: token.next === "|"})
        else if (token.word) stages.at(-1)?.words.push(token.word.replace(/^(["'])(.*)\1$/s, "$2"))
    }
    return stages.filter((stage) => stage.words.length)
}

/** Whether a command only reads files that `isOwn` names. One other path, and it does not. */
export const onlyReads = (command: string, isOwn: (path: string) => boolean): boolean => {
    const stages = stagesOf(command)
    if (!stages) return false
    let inside = false
    let seen = false
    for (const {words, piped} of stages) {
        const [name, ...args] = words
        if (name === "cd") {
            inside = isOwn(args[0] ?? "")
            continue
        }
        if (!READERS.has(name) || args.some((arg) => WRITING_FLAGS[name]?.test(arg))) return false
        if (piped || name === "echo" || name === "true") continue
        const paths = args.filter((arg) => arg.includes("/") && !arg.startsWith("-"))
        const owns = (path: string) => isOwn(path) || (inside && !/^(?:\/|\.\.)/.test(path))
        if (paths.length ? !paths.every(owns) : !inside) return false
        seen = true
    }
    return seen
}
