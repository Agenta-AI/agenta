import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The wrangler configs use only whole-line comments and trailing commas.
function readConfig(name: string) {
  const text = readFileSync(new URL(`../${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((line: string) => !line.trim().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(text);
}

describe("wrangler configs", () => {
  it("gives the preview Worker no bucket and no rate limits", () => {
    const config = readConfig("wrangler.jsonc");

    expect(config).not.toHaveProperty("r2_buckets");
    expect(config).not.toHaveProperty("ratelimits");
    expect(config.vars.MEDIA_ORIGIN).toBe("https://agenta.ai");
  });

  it("keeps the R2 media binding in production", () => {
    const config = readConfig("wrangler.production.jsonc");

    expect(config.r2_buckets).toContainEqual(
      expect.objectContaining({ binding: "MEDIA" }),
    );
    expect(config.vars).not.toHaveProperty("MEDIA_ORIGIN");
  });
});
