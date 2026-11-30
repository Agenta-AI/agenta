import {createRequire} from "module"
import path from "path"

import bundleAnalyzer from "@next/bundle-analyzer"
import type {NextConfig} from "next"

const require = createRequire(import.meta.url)
const reduxToolkitCjsEntry = path.join(
    path.dirname(require.resolve("@reduxjs/toolkit/package.json")),
    "dist/cjs/index.js",
)
const isDevelopment = process.env.NODE_ENV === "development"

const COMMON_CONFIG: NextConfig = {
    output: "standalone",
    reactStrictMode: true,
    pageExtensions: ["ts", "tsx", "js", "jsx"],
    // No browser source maps: with them the client compile does not fit in the memory of
    // the image build runner.
    productionBrowserSourceMaps: false,
    outputFileTracingRoot: path.resolve(__dirname, ".."),
    images: {
        remotePatterns: [{hostname: "fps.cdnpk.net"}],
    },
    eslint: {
        ignoreDuringBuilds: true,
    },
    // Type errors fail the build (tsc reached 0 on ts-chore/fix-tsc-issues; keep it there)
    typescript: {
        ignoreBuildErrors: false,
    },
    async redirects() {
        return [
            {
                source: "/apps",
                destination: "/w",
                permanent: true,
            },
            {
                source: "/apps/:app_id",
                destination: "/w",
                permanent: true,
            },
            {
                source: "/apps/:app_id/:path*",
                destination: "/w",
                permanent: true,
            },
            {
                source: "/",
                destination: "/w",
                permanent: true,
            },
            {
                source: "/:workspace_id/apps/:app_id",
                destination: "/:workspace_id/apps/:app_id/overview/",
                permanent: true,
            },
        ]
    },
    async headers() {
        return [
            {
                // `__env.js` is per-deployment RUNTIME config (regenerated on each container
                // start by the web entrypoint), not an immutable build asset. Next serves
                // `public/` files as `Cache-Control: public, max-age=0`, which CDNs cache by
                // extension and pin to their own browser-cache TTL (Cloudflare's default is 4h)
                // — so env/flag changes silently take hours to reach the browser. Force it
                // uncacheable so every load reads the current runtime config.
                source: "/__env.js",
                headers: [{key: "Cache-Control", value: "no-store, must-revalidate"}],
            },
        ]
    },
    // Enable package import optimization for workspace packages and icon libraries
    experimental: {
        // Next.js turns the build worker off when a custom `webpack` function is set. Turn it
        // on so the server and client compiles run in their own processes and do not add up.
        webpackBuildWorker: true,
        optimizePackageImports: [
            "@agenta/oss",
            "@agenta/shared",
            "@agenta/ui",
            "@agenta/editor",
            "@agenta/entities",
            "@agenta/entity-ui",
            "@agenta/automation-ui",
            "@agenta/playground",
            "@agenta/playground-ui",
            "@agenta/annotation",
            "@agenta/annotation-ui",
            // Icon libraries - ensure tree-shaking works for individual icon imports
            "@phosphor-icons/react",
            "lucide-react",
        ],
    },
    // Always transpile workspace packages to ensure proper module resolution
    transpilePackages: [
        "@agenta/sdk",
        "@agentaai/api-client",
        "@agenta/shared",
        "@agenta/ui",
        "@agenta/editor",
        "@agenta/chat",
        "@agenta/auth",
        "@agenta/auth-ui",
        "@agenta/navigation",
        "@agenta/navigation-ui",
        "@agenta/observability",
        "@agenta/home-ui",
        "@agenta/i18n",
        "@agenta/sessions",
        "@agenta/sessions-ui",
        "@agenta/settings",
        "@agenta/settings-ui",
        "@agenta/entities",
        "@agenta/entity-ui",
        "@agenta/automation-ui",
        "@agenta/playground",
        "@agenta/playground-ui",
        "@agenta/annotation",
        "@agenta/annotation-ui",
        "@agenta/skills",
        "@agenta/skills-ui",
        ...(!isDevelopment
            ? [
                  "rc-util",
                  "antd",
                  "rc-pagination",
                  "rc-picker",
                  "rc-tree",
                  "rc-input",
                  "rc-table",
                  "@ant-design/icons",
                  "@ant-design/icons-svg",
              ]
            : []),
    ],
    ...(!isDevelopment
        ? {
              webpack: (config, {webpack, isServer}) => {
                  config.resolve ??= {}
                  config.resolve.alias = {
                      ...(config.resolve.alias ?? {}),
                      "@reduxjs/toolkit": reduxToolkitCjsEntry,
                  }

                  const envs: Record<string, string | undefined> = {}
                  config.cache = false

                  Object.keys(process.env).forEach((env) => {
                      if (env.startsWith("NEXT_PUBLIC_")) {
                          envs[env] = process.env[env]
                      }
                  })

                  config.module.rules.push({
                      test: /\.d\.ts$/,
                      loader: "swc-loader",
                  })

                  // Ignore the mermaid import from @ant-design/x — we don't use that surface.
                  // NOTE: do not ignore `refractor/*` here. react-syntax-highlighter's PrismAsync
                  // dynamically imports `refractor/all` at runtime; stubbing it out throws
                  // "Cannot find module 'refractor/all'" when a chat code block renders, which trips
                  // the app error boundary and remounts the playground. refractor@5 resolves every
                  // subpath rsh imports, so the import must be left intact.
                  config.plugins.push(
                      new webpack.IgnorePlugin({
                          resourceRegExp: /^mermaid$/,
                          contextRegExp: /@ant-design[\\/]x/,
                      }),
                  )

                  if (!isServer) {
                      config.plugins.push(
                          new webpack.DefinePlugin({
                              "process.env": JSON.stringify(envs),
                          }),
                      )
                  }

                  return config
              },
          }
        : {
              turbopack: {
                  root: path.resolve(__dirname, ".."),
              },
          }),
}

const withBundleAnalyzer = bundleAnalyzer({
    enabled: process.env.ANALYZE === "true",
})

export default withBundleAnalyzer(COMMON_CONFIG)
