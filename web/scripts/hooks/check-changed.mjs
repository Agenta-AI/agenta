#!/usr/bin/env node
// Lints or type-checks only the web packages that the given repo-relative files belong to.
// Usage: node web/scripts/hooks/check-changed.mjs <lint|types> <file>...
import {spawn} from "node:child_process"
import {existsSync, readFileSync} from "node:fs"
import {availableParallelism} from "node:os"
import {dirname, join, relative, resolve} from "node:path"
import {fileURLToPath} from "node:url"

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const REPO = resolve(WEB, "..")
const BIN = join(WEB, "node_modules/.bin")
const TOP_LEVEL_PACKAGES = new Set(["oss", "ee", "mobile", "tests", "storybook", "website"])

// Steps of @agenta/mobile's lint script that read files outside web/mobile.
const WORKSPACE_CHECKS = [
    {
        name: "design ratchet",
        reads: (rel) => /^(mobile|packages\/[^/]+)\/src\//.test(rel),
        cwd: "packages/agenta-ui",
        cmd: [join(BIN, "tsx"), "scripts/design-ratchet.ts", "--check"],
    },
    {
        name: "theme check",
        reads: (rel) =>
            rel === "DESIGN.md" ||
            rel.startsWith("packages/agenta-ui/src/design/") ||
            rel === "packages/agenta-ui/scripts/generate-theme.ts",
        cwd: "packages/agenta-ui",
        cmd: [join(BIN, "tsx"), "scripts/generate-theme.ts", "--check"],
    },
]

const [mode, ...files] = process.argv.slice(2)
if (mode !== "lint" && mode !== "types") {
    console.error("usage: check-changed.mjs <lint|types> <file>...")
    process.exit(2)
}

// Paths relative to web/, for files that still exist.
const webFiles = files
    .map((file) => relative(WEB, resolve(REPO, file)))
    .filter((rel) => !rel.startsWith("..") && existsSync(join(WEB, rel)))

function packageDirOf(rel) {
    const [first, second] = rel.split("/")
    if (first === "packages" && second) return `packages/${second}`
    return TOP_LEVEL_PACKAGES.has(first) ? first : null
}

const byPackage = new Map()
for (const rel of webFiles) {
    const dir = packageDirOf(rel)
    if (!dir) continue
    if (!byPackage.has(dir)) byPackage.set(dir, [])
    byPackage.get(dir).push(relative(dir, rel))
}

function scriptOf(dir, name) {
    const manifest = join(WEB, dir, "package.json")
    if (!existsSync(manifest)) return null
    return JSON.parse(readFileSync(manifest, "utf8")).scripts?.[name] ?? null
}

const FLAGS_WITH_VALUE = new Set(["--config", "-c", "--max-warnings", "--ext"])

// Reuses the package's `eslint <flags> <dirs>` lint script on only the changed files in those dirs.
function eslintTask(dir, pkgFiles) {
    const script = scriptOf(dir, "lint")
    if (!script) return null
    const tokens = script.split("&&")[0].trim().split(/\s+/)
    if (tokens[0] !== "eslint") return null
    const flags = []
    const scopes = []
    for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i]
        if (token.startsWith("-")) {
            flags.push(token)
            if (FLAGS_WITH_VALUE.has(token)) flags.push(tokens[++i])
        } else {
            scopes.push(token.replace(/\/$/, ""))
        }
    }
    const inScope = pkgFiles.filter((file) =>
        scopes.some((scope) => scope === "." || file === scope || file.startsWith(`${scope}/`)),
    )
    if (inScope.length === 0) return null
    return {
        name: `eslint ${dir} (${inScope.length} file${inScope.length === 1 ? "" : "s"})`,
        cwd: dir,
        cmd: [join(BIN, "eslint"), ...flags, "--no-warn-ignored", ...inScope],
    }
}

function typesTask(dir) {
    if (!scriptOf(dir, "types:check")) return null
    return {name: `types:check ${dir}`, cwd: dir, cmd: ["pnpm", "run", "--silent", "types:check"]}
}

let tasks
let concurrency
if (mode === "lint") {
    tasks = [...byPackage].map(([dir, pkgFiles]) => eslintTask(dir, pkgFiles))
    for (const check of WORKSPACE_CHECKS) {
        if (webFiles.some(check.reads)) tasks.push(check)
    }
    concurrency = Math.max(2, Math.floor(availableParallelism() / 2))
} else {
    tasks = [...byPackage.keys()].map(typesTask)
    // tsc is memory heavy, so two at a time.
    concurrency = 2
}
tasks = tasks.filter(Boolean)

function run(task) {
    return new Promise((done) => {
        const started = Date.now()
        const [bin, ...args] = task.cmd
        const child = spawn(bin, args, {cwd: join(WEB, task.cwd), env: process.env})
        let output = ""
        child.stdout.on("data", (chunk) => (output += chunk))
        child.stderr.on("data", (chunk) => (output += chunk))
        child.on("error", (error) => (output += String(error)))
        child.on("close", (code) => {
            const seconds = ((Date.now() - started) / 1000).toFixed(1)
            const status = code === 0 ? "ok" : "FAILED"
            console.log(`${status.padEnd(6)} ${seconds.padStart(5)}s  ${task.name}`)
            if (code !== 0) console.log(output.trimEnd())
            done(code === 0)
        })
    })
}

const results = []
const queue = [...tasks]
await Promise.all(
    Array.from({length: Math.min(concurrency, queue.length)}, async () => {
        while (queue.length) results.push(await run(queue.shift()))
    }),
)
process.exit(results.every(Boolean) ? 0 : 1)
