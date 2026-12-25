import path from "path"

import type {NextConfig} from "next"

/**
 * The hostnames this app's dev server accepts hot-reload connections from.
 *
 * A Next 16 dev server refuses a hot-reload upgrade whose Origin is not allow-listed, and the
 * client then falls back to reloading the whole page. A dev stack reached through a hostname
 * rather than localhost therefore needs that hostname listed, so the deployment's own web URL
 * is read for it. `allowedDevOrigins` is read by `next dev` and has no effect on a build.
 */
const allowedDevOrigins = (): string[] => {
    const origins = new Set(["localhost", "127.0.0.1", "[::1]"])
    const configured = process.env.AGENTA_WEB_URL
    if (configured) {
        try {
            origins.add(new URL(configured).hostname)
        } catch {
            // An unparseable value leaves the local origins in place rather than failing the run.
        }
    }
    return [...origins]
}

const nextConfig: NextConfig = {
    // Path mount: Traefik routes PathPrefix(`/m`) here with NO stripprefix —
    // the app itself owns the prefix (assets, links, and routes all under /m).
    basePath: "/m",
    output: "standalone",
    // Workspace packages ship TS source (main: ./src/index.ts) — Next must
    // transpile the full dependency closure (chat → entities/playground/shared;
    // entities → sdk/api-client/shared/ui).
    transpilePackages: [
        "@agenta/annotation",
        "@agenta/auth",
        "@agenta/auth-ui",
        "@agenta/sdk",
        "@agentaai/api-client",
        "@agenta/shared",
        "@agenta/ui",
        "@agenta/editor",
        "@agenta/entities",
        "@agenta/entity-ui",
        "@agenta/automation-ui",
        "@agenta/navigation",
        "@agenta/navigation-ui",
        "@agenta/sessions",
        "@agenta/sessions-ui",
        "@agenta/skills",
        "@agenta/skills-ui",
        "@agenta/settings",
        "@agenta/settings-ui",
        "@agenta/home-ui",
        "@agenta/i18n",
        "@agenta/observability",
        "@agenta/playground",
        "@agenta/playground-ui",
        "@agenta/chat",
    ],
    allowedDevOrigins: allowedDevOrigins(),
    reactStrictMode: true,
    pageExtensions: ["ts", "tsx"],
    productionBrowserSourceMaps: true,
    // Workspace root, so standalone output nests as .next/standalone/mobile/.
    outputFileTracingRoot: path.resolve(__dirname, ".."),
    // Next 16.3.1 loads the ESM SWC helpers at runtime, but its standalone tracer
    // currently keeps only the CommonJS helper files. Include the ESM helpers so
    // the production image can start.
    outputFileTracingIncludes: {
        "/*": ["../node_modules/.pnpm/@swc+helpers@*/node_modules/@swc/helpers/esm/**/*"],
    },
    // The type gate runs as a dedicated turbo task, not inside
    // `next build`. (Next 16 removed the `eslint` option; `next build` no longer lints.)
    typescript: {
        ignoreBuildErrors: true,
    },
    // Every `<Image>` in the app already sets `unoptimized`, so nothing uses the image
    // optimizer. This turns the `/m/_next/image` route off: it answers 404.
    images: {
        unoptimized: true,
    },
    // Desktop root URLs. Always 307: a cached 308 would loop if /m later moves to basePath "/".
    async redirects() {
        const legacy = (source: string, destination: string) => ({
            source,
            destination,
            basePath: false as const,
            permanent: false,
        })
        return [
            legacy("/", "/m"),
            // The providers' registered redirect URI. Provider ids can contain colons.
            legacy("/auth/callback/:rest*", "/m/auth/callback/:rest*"),
            legacy("/auth/reset-password", "/m/auth/reset-password"),
            legacy("/favicon.ico", "/m/assets/favicon.ico"),
            legacy("/apple-touch-icon.png", "/m/assets/apple-touch-icon.png"),
            legacy("/manifest.webmanifest", "/m/manifest.webmanifest"),
            legacy("/assets/:path*", "/m/assets/:path*"),
            legacy("/robots.txt", "/m/robots.txt"),
            // Any other root path goes to `proxy.ts`, which owns the desktop-to-`/m` mapping.
            legacy(
                "/:head((?!(?:m|api|services|_next)(?:/|$))[^/]+)/:rest*",
                "/m/legacy/:head/:rest*",
            ),
        ]
    },
    async headers() {
        return [
            {
                // `__env.js` is per-deployment RUNTIME config (regenerated on each
                // container start by web/entrypoint.sh), not an immutable build
                // asset — force it uncacheable. `source` is basePath-relative,
                // so this matches /m/__env.js.
                source: "/__env.js",
                headers: [{key: "Cache-Control", value: "no-store, must-revalidate"}],
            },
            {
                // Service worker updates must always revalidate against the server.
                source: "/sw.js",
                headers: [
                    {key: "Cache-Control", value: "no-cache, no-store, must-revalidate"},
                    {key: "Content-Type", value: "application/javascript; charset=utf-8"},
                    {key: "Service-Worker-Allowed", value: "/"},
                ],
            },
            {
                source: "/manifest.webmanifest",
                headers: [
                    {key: "Content-Type", value: "application/manifest+json; charset=utf-8"},
                    {key: "Cache-Control", value: "public, max-age=3600"},
                ],
            },
        ]
    },
    // Turbopack drives both `next dev` and `next build` in Next 16, so this is no longer
    // dev-only: the build needs the same workspace root to resolve the monorepo.
    turbopack: {
        root: path.resolve(__dirname, ".."),
        // Optional zod-alternative peers the AI SDK guards with try/catch. Resolving them
        // to an empty module keeps the unused adapters out of the graph.
        resolveAlias: {
            effect: "./src/lib/emptyModule.ts",
            arktype: "./src/lib/emptyModule.ts",
            "@valibot/to-json-schema": "./src/lib/emptyModule.ts",
            // The trace drawer's default add-to-queue picker is antd. /m registers its own in the
            // drawer slot, so the antd popover is kept out of the build instead of left unused.
            "@agenta/annotation-ui/add-to-queue": "./src/lib/emptyModule.ts",
        },
    },
}

export default nextConfig
