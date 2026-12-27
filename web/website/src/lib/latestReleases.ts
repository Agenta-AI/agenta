// The newest releases from the docs changelog (docs/blog/entries at the repository root),
// read at build time with the parser that builds the in-app release feed.
//
// The website workflows check out the whole repository and build from web/website, so
// the entries are on disk. If they are not (another working directory, a sparse checkout)
// or a file does not parse, the list falls back to fixed rows.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// @ts-expect-error: a plain JavaScript module without type declarations.
import { parseEntry } from "../../../packages/agenta-navigation/scripts/parse-entry.mjs";

export interface ReleaseRow {
  version: string;
  date: string;
  title: string;
  summary: string;
}

export const CHANGELOG_URL = "https://agenta.ai/docs/changelog";

/** Shown when the entries cannot be read. */
export const RELEASES_FALLBACK: ReleaseRow[] = [
  {
    version: "v0.133.0",
    date: "Dec 2, 2026",
    title: "Shared volumes and builder setup",
    summary:
      "Test session cards inside chat, single-form builder questions, and instant swap between builder and agent views.",
  },
  {
    version: "v0.132.0",
    date: "Nov 30, 2026",
    title: "Redesigned evaluation and tracing views",
    summary:
      "Unified Evaluators column in traces, thumbs ratings in agent chats, and form-based test case editing.",
  },
  {
    version: "v0.131.1",
    date: "Nov 26, 2026",
    title: "Easier upgrades and a free plan for self-hosted Agenta",
    summary:
      "One public image for every edition, in-app release and security notices, and longer Helm migration windows.",
  },
  {
    version: "v0.131.0",
    date: "Nov 24, 2026",
    title: "Meet the builder agent",
    summary:
      "Build and update agents through chat, mobile-ready agent pages, and shared MCP sign-in controls.",
  },
  {
    version: "v0.130.0",
    date: "Nov 22, 2026",
    title: "New models for your agents",
    summary:
      "Localized model provider views and ask-before-edit tool policies for Codex agents.",
  },
  {
    version: "v0.129.0",
    date: "Nov 18, 2026",
    title: "Discord, Microsoft Teams and localization",
    summary:
      "Connect agents to Discord and Microsoft Teams, plus interface localization in seven languages.",
  },
];

const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * A short plain-text summary: the first sentence of the first paragraph, plus the
 * second one when both fit in 160 characters.
 */
export function shortSummary(markdown: string): string {
  const paragraph = markdown.trim().split(/\n\s*\n/)[0] ?? "";
  const text = paragraph
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/&lt;/g, "<")
    .replace(/\s+/g, " ")
    .trim();
  const sentences = text
    .match(/[^.!?]+[.!?]+(\s|$)/g)
    ?.map((s) => s.trim()) ?? [text];
  const two = sentences.slice(0, 2).join(" ");
  return sentences.length > 1 && two.length <= 160 ? two : sentences[0];
}

const semver = (v: string) => v.slice(1).split(".").map(Number);
const newerFirst = (a: string, b: string) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
};

/** The newest `count` versions, newest first. Never throws. */
export function getLatestReleases(count = 6): ReleaseRow[] {
  try {
    const dir = resolve(process.cwd(), "../../docs/blog/entries");
    if (!existsSync(dir)) return RELEASES_FALLBACK.slice(0, count);
    const byVersion = new Map<
      string,
      { date: string; title: string; body: string }
    >();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".mdx")) continue;
      let entry;
      try {
        entry = parseEntry(readFileSync(join(dir, name), "utf8"), name);
      } catch {
        continue;
      }
      if (!entry) continue;
      const seen = byVersion.get(entry.version);
      // A version with several entries shows its newest one.
      if (!seen || entry.date > seen.date)
        byVersion.set(entry.version, {
          date: entry.date,
          title: entry.feature.title,
          body: entry.feature.body,
        });
    }
    const rows = [...byVersion.entries()]
      .sort(
        ([va, a], [vb, b]) =>
          b.date.localeCompare(a.date) || newerFirst(va, vb),
      )
      .slice(0, count)
      .map(([version, e]) => ({
        version,
        date: formatDate(e.date),
        title: e.title,
        summary: shortSummary(e.body),
      }));
    return rows.length === count ? rows : RELEASES_FALLBACK.slice(0, count);
  } catch {
    return RELEASES_FALLBACK.slice(0, count);
  }
}
