import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { isBlockedHost } from "../../src/tools/ssrf-guard.ts";

const here = dirname(fileURLToPath(import.meta.url));
const VECTORS_PATH = join(
  here,
  "../../../../sdks/python/oss/tests/pytest/unit/golden/ssrf_guard_vectors.json",
);

interface Vector {
  host: string;
  blocked: boolean;
  blocked_opt_out: boolean;
  source: string;
}

const vectors: Vector[] = JSON.parse(readFileSync(VECTORS_PATH, "utf-8"));

describe("shared outbound guard vectors", () => {
  it("uses the SDK range table", () => {
    assert.deepEqual(
      readFileSync(join(here, "../../src/tools/outbound_blocked_ranges.json")),
      readFileSync(
        join(
          here,
          "../../../../sdks/python/agenta/sdk/utils/outbound_blocked_ranges.json",
        ),
      ),
    );
  });

  it("covers at least 150 cases", () => {
    assert.ok(vectors.length >= 150);
  });

  for (const { host, blocked, blocked_opt_out, source } of vectors) {
    it(`${source}: ${host}`, () => {
      assert.equal(isBlockedHost(host, false), blocked);
      assert.equal(isBlockedHost(host, true), blocked_opt_out);
    });
  }
});
