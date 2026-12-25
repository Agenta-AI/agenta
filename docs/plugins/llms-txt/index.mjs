// Builds the files that AI agents read, after `docusaurus build`:
//
// - <page>.md for every current docs page and changelog entry, plus a
//   <link rel="alternate" type="text/markdown"> in that page's HTML
// - llms.txt: a short index grouped by section, linking the .md files
// - llms-full.txt (core docs), llms-self-host.txt, llms-administration.txt,
//   llms-changelog.txt: whole sections in one file each
// - llms-api.txt: one line for each REST endpoint
// - openapi.json: the spec the API reference is generated from
//
// It replaces docusaurus-plugin-llms-txt, which built URLs with path.join
// ("https:/agenta.ai/..."), copied raw MDX into llms-full.txt and listed every
// page in one alphabetical list.

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { apiPageToMarkdown, mdxToMarkdown } from "./markdown.mjs";

// The index must fit in one fetch of a typical agent tool (about 100K chars).
const INDEX_LIMIT = 100_000;

// Order of the sections in llms.txt. `bundle` names the full-text file.
const SECTIONS = [
  { prefix: "/", title: "Start here", bundle: "full" },
  { prefix: "/getting-started", title: "Getting started", bundle: "full" },
  { prefix: "/concepts", title: "Concepts", bundle: "full" },
  { prefix: "/guides", title: "Guides", bundle: "full" },
  { prefix: "/tutorials", title: "Tutorials", bundle: "full" },
  { prefix: "/learn", title: "Learn", bundle: "full" },
  { prefix: "/reference/agents", title: "Agents reference", bundle: "full" },
  { prefix: "/reference/api-guide", title: "REST API guide", bundle: "full" },
  { prefix: "/reference/api", title: "REST API reference", bundle: "api" },
  { prefix: "/self-host", title: "Self-hosting", bundle: "self-host" },
  { prefix: "/administration", title: "Administration", bundle: "administration" },
  { prefix: "/faq", title: "FAQ", bundle: "full" },
  { prefix: "/misc", title: "Troubleshooting", bundle: "full" },
  { prefix: "/contributing", title: "Contributing", bundle: "full" },
  { prefix: "", title: "Other pages", bundle: "full" },
];

const BUNDLES = {
  full: {
    file: "llms-full.txt",
    title: "Core documentation",
    about: "Getting started, concepts, guides, tutorials, the agents reference and the REST API guide",
  },
  "self-host": { file: "llms-self-host.txt", title: "Self-hosting", about: "Installing, configuring and running Agenta on your own infrastructure" },
  administration: { file: "llms-administration.txt", title: "Administration", about: "Security, access control and billing" },
  changelog: { file: "llms-changelog.txt", title: "Changelog", about: "Every release note, newest first" },
};

const API_INTRO =
  "Base URL: `https://us.cloud.agenta.ai/api` (US cloud), `https://eu.cloud.agenta.ai/api` (EU cloud) or `$AGENTA_HOST/api` (self-hosted). " +
  "Authentication: `Authorization: ApiKey YOUR_API_KEY`.";

function sectionFor(route) {
  return SECTIONS.find((s) => s.prefix === "" || route === s.prefix || route.startsWith(`${s.prefix}/`));
}

function mdFileFor(route) {
  return route === "/" ? "index.md" : `${route.slice(1)}.md`;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

function oneLine(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export default function llmsTxtPlugin(context, options) {
  const { siteDir, siteConfig } = context;
  const baseUrl = siteConfig.baseUrl; // "/docs/"
  const siteUrl = new URL(baseUrl, siteConfig.url).href.replace(/\/$/, ""); // https://agenta.ai/docs
  let pages = [];
  // Doc id of a sidebar category's page -> doc ids of the items in that category.
  let categoryItems = new Map();

  const toRoute = (permalink) => {
    const route = permalink.startsWith(baseUrl) ? `/${permalink.slice(baseUrl.length)}` : permalink;
    return route.length > 1 ? route.replace(/\/$/, "") : "/";
  };
  const fromAlias = (file) => path.resolve(siteDir, file.replace(/^@site\//, ""));

  return {
    name: "agenta-llms-txt",

    async allContentLoaded({ allContent }) {
      const docs = allContent["docusaurus-plugin-content-docs"]?.default;
      const blog = allContent["docusaurus-plugin-content-blog"]?.default;
      const current = docs?.loadedVersions.find((v) => v.isLast) ?? docs?.loadedVersions[0];
      pages = [];
      categoryItems = new Map();
      const walkSidebar = (items) => {
        for (const item of items) {
          if (item.type !== "category") continue;
          if (item.link?.type === "doc") {
            const ids = item.items.map((child) => (child.type === "doc" ? child.id : child.link?.type === "doc" ? child.link.id : null));
            categoryItems.set(item.link.id, ids.filter(Boolean));
          }
          walkSidebar(item.items);
        }
      };
      for (const sidebar of Object.values(current?.sidebars ?? {})) walkSidebar(sidebar);
      for (const doc of current?.docs ?? []) {
        if (doc.unlisted || doc.draft) continue;
        const route = toRoute(doc.permalink);
        const source = fromAlias(doc.source);
        pages.push({
          kind: source.endsWith(".api.mdx") ? "api" : "doc",
          id: doc.id,
          title: doc.title,
          description: doc.description,
          route,
          source,
          section: sectionFor(route),
        });
      }
      for (const post of blog?.blogPosts ?? []) {
        const { metadata } = post;
        if (metadata.unlisted) continue;
        pages.push({
          kind: "blog",
          title: metadata.title,
          description: metadata.description,
          route: toRoute(metadata.permalink),
          source: fromAlias(metadata.source),
          date: metadata.date,
        });
      }
    },

    async postBuild({ outDir }) {
      const pageUrl = (route) => `${siteUrl}/${mdFileFor(route)}`;
      const byRoute = new Map(pages.map((p) => [p.route, p]));
      const bySource = new Map(pages.map((p) => [p.source, p]));
      const docsDir = path.join(siteDir, "docs");

      const resolveUrl = (url, fromSource) => {
        if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return url;
        const [, rawPath, suffix = ""] = url.match(/^([^?#]*)(.*)$/);
        const hash = suffix.includes("#") ? suffix.slice(suffix.indexOf("#")) : "";
        let target = rawPath;
        if (/\.mdx?$/.test(target)) {
          const file = target.startsWith("/") ? path.join(docsDir, target) : path.resolve(path.dirname(fromSource ?? docsDir), target);
          const page = bySource.get(file);
          if (page) return pageUrl(page.route) + hash;
        }
        if (!target.startsWith("/")) {
          if (!fromSource) return url;
          const page = byRoute.get(toRoute(path.posix.join(path.posix.dirname(bySource.get(fromSource)?.route ?? "/"), target)));
          return page ? pageUrl(page.route) + hash : url;
        }
        if (target.startsWith(baseUrl)) target = `/${target.slice(baseUrl.length)}`;
        if (target.startsWith("/static/")) target = target.slice("/static".length);
        const page = byRoute.get(toRoute(target));
        if (page) return pageUrl(page.route) + hash;
        return `${siteUrl}${target}${suffix}`;
      };

      // <DocCardList /> shows the items of the page's sidebar category. Pages
      // outside a sidebar category fall back to the pages in the same folder.
      const byId = new Map(pages.filter((p) => p.id).map((p) => [p.id, p]));
      const childList = (page) => {
        const dir = path.dirname(page.source);
        const children = categoryItems.has(page.id)
          ? categoryItems.get(page.id).map((id) => byId.get(id)).filter(Boolean)
          : pages
              .filter((p) => p !== page && p.kind === "doc" && (path.dirname(p.source) === dir || path.dirname(path.dirname(p.source)) === dir))
              .sort((a, b) => a.source.localeCompare(b.source));
        return children.map((p) => `- [${p.title}](${pageUrl(p.route)})`).join("\n");
      };

      // 1. One .md file for each page.
      for (const page of pages) {
        const raw = await readFile(page.source, "utf8");
        const ctx = { resolveUrl, source: page.source, apiIntro: API_INTRO };
        let body;
        if (page.kind === "api") {
          const stem = page.source.replace(/\.api\.mdx$/, "");
          const result = apiPageToMarkdown(
            raw,
            {
              params: await readJson(`${stem}.ParamsDetails.json`),
              request: await readJson(`${stem}.RequestSchema.json`),
              statusCodes: await readJson(`${stem}.StatusCodes.json`),
            },
            ctx,
          );
          page.method = result.method;
          page.path = result.path;
          body = result.markdown;
        } else {
          if (/<DocCardList/.test(raw)) ctx.childList = childList(page);
          body = mdxToMarkdown(raw, ctx);
        }
        // The title is written once, above the source line.
        body = body.replace(new RegExp(`^#\\s+${page.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\n`), "").trim();
        const meta = [`Source: ${siteUrl}${page.route === "/" ? "/" : page.route}`];
        if (page.date) meta.push(`Date: ${new Date(page.date).toISOString().slice(0, 10)}`);
        page.markdown = `# ${page.title}\n\n${meta.join("\n")}\n\n${body}\n`;
        const file = path.join(outDir, mdFileFor(page.route));
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, page.markdown);
      }

      // 2. Point each HTML page at its Markdown version.
      for (const page of pages) {
        const candidates = page.route === "/" ? ["index.html"] : [`${page.route.slice(1)}.html`, `${page.route.slice(1)}/index.html`];
        const html = candidates.map((c) => path.join(outDir, c)).find((c) => existsSync(c));
        if (!html) continue;
        const content = await readFile(html, "utf8");
        if (content.includes('type="text/markdown"')) continue;
        const link = `<link rel="alternate" type="text/markdown" href="${pageUrl(page.route)}">`;
        await writeFile(html, content.replace("</head>", `${link}</head>`));
      }

      // 3. The OpenAPI spec, next to the pages generated from it.
      const spec = path.join(docsDir, "reference", "openapi.json");
      if (existsSync(spec)) await copyFile(spec, path.join(outDir, "openapi.json"));

      // 4. Full-text bundles.
      const docPages = pages.filter((p) => p.kind === "doc");
      const posts = pages.filter((p) => p.kind === "blog").sort((a, b) => new Date(b.date) - new Date(a.date));
      const sizes = {};
      for (const [key, bundle] of Object.entries(BUNDLES)) {
        const members =
          key === "changelog"
            ? posts
            : SECTIONS.filter((s) => s.bundle === key).flatMap((s) =>
                docPages.filter((p) => p.section === s).sort((a, b) => a.source.localeCompare(b.source)),
              );
        const text = [
          `# Agenta documentation: ${bundle.title}`,
          `> ${bundle.about}. Index of all files: ${siteUrl}/llms.txt`,
          ...members.map((p) => p.markdown),
        ].join("\n\n---\n\n");
        await writeFile(path.join(outDir, bundle.file), text);
        sizes[bundle.file] = text.length;
      }

      // 5. One line for each REST endpoint, grouped by OpenAPI tag.
      const apiPages = pages.filter((p) => p.kind === "api" && p.method);
      const openapi = await readJson(spec);
      const tagOf = (p) => openapi?.paths?.[p.path]?.[p.method]?.tags?.[0] ?? "Other";
      const groups = new Map();
      for (const p of apiPages.sort((a, b) => a.path.localeCompare(b.path))) {
        const tag = tagOf(p);
        if (!groups.has(tag)) groups.set(tag, []);
        groups.get(tag).push(`- [${p.method.toUpperCase()} ${p.path}](${pageUrl(p.route)}): ${p.title}`);
      }
      const apiIndex = [
        "# Agenta REST API endpoints",
        `> One line for each endpoint. Each link opens the endpoint's page with its parameters, request body and responses. ${API_INTRO} The OpenAPI specification: ${siteUrl}/openapi.json`,
        ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([tag, lines]) => `## ${tag}\n\n${lines.join("\n")}`),
      ].join("\n\n");
      await writeFile(path.join(outDir, "llms-api.txt"), apiIndex);
      sizes["llms-api.txt"] = apiIndex.length;

      // 6. The index.
      const entry = (p) => `- [${p.title}](${pageUrl(p.route)})${p.description && p.description !== p.title ? `: ${oneLine(p.description)}` : ""}`;
      const kb = (file) => `${Math.round(sizes[file] / 1000)}K characters`;
      const index = [
        `# ${options.title}`,
        `> ${options.description}`,
        "Every page has a Markdown version: add `.md` to its URL. The links below point to those files.",
        [
          "## Files for AI agents",
          "",
          ...Object.values(BUNDLES).map((b) => `- [${b.file}](${siteUrl}/${b.file}): ${b.about} (${kb(b.file)}).`),
          `- [llms-api.txt](${siteUrl}/llms-api.txt): Every REST endpoint, one line each, with a link to its page (${kb("llms-api.txt")}).`,
          `- [openapi.json](${siteUrl}/openapi.json): The OpenAPI specification, with every request and response field.`,
        ].join("\n"),
        ...SECTIONS.filter((s) => s.bundle !== "api").flatMap((s) => {
          const members = docPages.filter((p) => p.section === s).sort((a, b) => a.source.localeCompare(b.source));
          return members.length ? [`## ${s.title}\n\n${members.map(entry).join("\n")}`] : [];
        }),
        `## REST API reference\n\n${API_INTRO}\n\n- [All endpoints](${siteUrl}/llms-api.txt): ${apiPages.length} endpoints, one line each.\n- [OpenAPI specification](${siteUrl}/openapi.json)`,
        `## Latest changes\n\n${posts.slice(0, 10).map((p) => `- [${p.title}](${pageUrl(p.route)}) (${new Date(p.date).toISOString().slice(0, 10)})`).join("\n")}\n- [All release notes](${siteUrl}/llms-changelog.txt)`,
      ].join("\n\n");
      if (index.length > INDEX_LIMIT) {
        throw new Error(`llms.txt is ${index.length} characters, over the ${INDEX_LIMIT} limit. Agents cannot read it in one fetch.`);
      }
      await writeFile(path.join(outDir, "llms.txt"), `${index}\n`);
      sizes["llms.txt"] = index.length;

      console.log(
        `[agenta-llms-txt] ${pages.length} Markdown pages; ` +
          Object.entries(sizes)
            .map(([file, size]) => `${file} ${Math.round(size / 1000)}K`)
            .join(", "),
      );
    },
  };
}
