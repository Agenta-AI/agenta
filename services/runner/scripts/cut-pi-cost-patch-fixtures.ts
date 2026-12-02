/**
 * Cut the two byte-exact fixtures of `tests/unit/pi-provider-cost-patch.test.ts` from the
 * installed Pi, so a Pi update refreshes them by command instead of by hand.
 *
 *   cd services/runner && npx tsx scripts/cut-pi-cost-patch-fixtures.ts
 *
 * - `package-section.js.txt`: `@earendil-works/pi-ai`'s `openai-completions.js` (the copy the
 *   installed pi-coding-agent resolves), from four lines above `function parseChunkUsage(` to two
 *   lines below the `function mapStopReason` header.
 * - `cli-section.js.txt`: the pi CLI's bundled chunk (`cli.bundlePath` in
 *   `src/tools/pi-provider-cost-patch.json`), from 60 characters before `function parseChunkUsage(`
 *   to the end of the `function mapStopReason(reason){` header.
 *
 * `tests/unit/pi-provider-cost-patch-fixtures.test.ts` fails when a fixture is no longer part of
 * the installed bundle.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import patchSpec from "../src/tools/pi-provider-cost-patch.json" with { type: "json" };
import { piAiBundlePaths, piCliBundlePaths } from "./pi-ai-bundles.ts";

export const FIXTURE_DIR = join("tests", "unit", "fixtures", "pi-provider-cost-patch");
export const PACKAGE_FIXTURE = join(FIXTURE_DIR, "package-section.js.txt");
export const CLI_FIXTURE = join(FIXTURE_DIR, "cli-section.js.txt");
const CLI_PREFIX_CHARS = 60;

export function installedPackageBundle(): string {
  const [path] = piAiBundlePaths(patchSpec.bundlePath);
  if (!path) throw new Error(`pi-ai ${patchSpec.bundlePath} is not installed; run pnpm install`);
  return readFileSync(path, "utf8");
}

export function installedCliBundle(): string {
  const [path] = piCliBundlePaths(patchSpec.cli.bundlePath);
  if (!path) {
    throw new Error(
      `${patchSpec.cli.bundlePath} is not installed. Set cli.bundlePath to the chunk that ` +
        "`ls node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/openai-completions-*` shows.",
    );
  }
  return readFileSync(path, "utf8");
}

export function cutPackageSection(bundle: string): string {
  const lines = bundle.split("\n");
  const start = lines.findIndex((line) => line.startsWith("function parseChunkUsage("));
  const next = lines.findIndex((line, i) => i > start && line.startsWith("function mapStopReason"));
  if (start < 4 || next < 0) throw new Error("parseChunkUsage or mapStopReason not found");
  return lines.slice(start - 4, next + 3).join("\n") + "\n";
}

export function cutCliSection(bundle: string): string {
  const start = bundle.indexOf("function parseChunkUsage(");
  const header = "function mapStopReason(reason){";
  const end = bundle.indexOf(header, start);
  if (start < CLI_PREFIX_CHARS || end < 0) throw new Error("parseChunkUsage or mapStopReason not found");
  return bundle.slice(start - CLI_PREFIX_CHARS, end + header.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(PACKAGE_FIXTURE, cutPackageSection(installedPackageBundle()));
  writeFileSync(CLI_FIXTURE, cutCliSection(installedCliBundle()));
  console.log(`wrote ${PACKAGE_FIXTURE} and ${CLI_FIXTURE}`);
}
