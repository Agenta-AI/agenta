import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";

import {
  CLI_FIXTURE,
  cutCliSection,
  cutPackageSection,
  installedCliBundle,
  installedPackageBundle,
  PACKAGE_FIXTURE,
} from "../../scripts/cut-pi-cost-patch-fixtures.ts";

const REFRESH = "Run `npx tsx scripts/cut-pi-cost-patch-fixtures.ts` after a Pi update.";

describe("the Pi cost patch fixtures", () => {
  it("are part of the installed pi-ai bundle", () => {
    assert.ok(
      installedPackageBundle().includes(readFileSync(PACKAGE_FIXTURE, "utf8")),
      `${PACKAGE_FIXTURE} is not in the installed pi-ai. ${REFRESH}`,
    );
  });

  it("are part of the installed pi CLI chunk", () => {
    assert.ok(
      installedCliBundle().includes(readFileSync(CLI_FIXTURE, "utf8")),
      `${CLI_FIXTURE} is not in the installed pi CLI. ${REFRESH}`,
    );
  });

  it("are what the cutter writes from the installed Pi", () => {
    assert.equal(cutPackageSection(installedPackageBundle()), readFileSync(PACKAGE_FIXTURE, "utf8"));
    assert.equal(cutCliSection(installedCliBundle()), readFileSync(CLI_FIXTURE, "utf8"));
  });
});
