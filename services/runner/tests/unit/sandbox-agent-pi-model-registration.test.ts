/**
 * Unit tests for registering a model Pi's built-in registry does not carry.
 *
 * Pi enumerates a STATIC model table and refuses to select anything outside it, so a model id an
 * author typed by hand (an OpenRouter routing variant, a model newer than the pinned Pi) has to be
 * merged into that provider's block in the per-run `models.json`. These tests pin the three things
 * that make that safe: the right entry for an unknown id, NO entry for a catalog id (registering
 * one would replace Pi's own definition), and no write into the operator's mounted agent dir.
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/sandbox-agent-pi-model-registration.test.ts)
 */
import { afterEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { AgentRunRequest } from "../../src/protocol.ts";
import {
  PI_MODELS_AHEAD_OF_CATALOG,
  buildPiModelRegistrationPlan,
  describePiModelsJsonPlan,
  isPiModelRegistrationPlan,
  piModelsJsonProviderId,
  serializePiModelsJson,
  type PiModelEntry,
  type PiModelRegistrationPlan,
} from "../../src/engines/sandbox_agent/pi-model-config.ts";
import {
  loadPiBuiltinRegistry,
  type PiBuiltinModel,
  type PiBuiltinRegistry,
} from "../../src/engines/sandbox_agent/pi-builtin-registry.ts";
import { PKG_ROOT } from "../../src/engines/sandbox_agent/daemon.ts";
import { prepareLocalPiAssets } from "../../src/engines/sandbox_agent/pi-assets.ts";
import { pickModel } from "../../src/engines/sandbox_agent/model.ts";

/** A stand-in for Pi's static table: one gateway provider with one reasoning model. */
const OPENROUTER_BASE: PiBuiltinModel = {
  id: "deepseek/deepseek-v4-flash",
  name: "DeepSeek: DeepSeek V4 Flash",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
  reasoning: true,
  thinkingLevelMap: { low: null, high: "high" },
  input: ["text"],
  cost: { input: 0.09, output: 0.18 },
  contextWindow: 1048576,
  maxTokens: 65536,
};

const OPENROUTER_OTHER: PiBuiltinModel = {
  id: "z-ai/glm-5.2",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
  contextWindow: 200000,
};

const fakeRegistry: PiBuiltinRegistry = {
  hasProvider: (provider) => provider === "openrouter" || provider === "openai",
  models: (provider) =>
    provider === "openrouter" ? [OPENROUTER_BASE, OPENROUTER_OTHER] : [],
};

function piRequest(
  model: string | undefined,
  harness = "pi_core",
): AgentRunRequest {
  return { harness, model } as AgentRunRequest;
}

describe("buildPiModelRegistrationPlan (an id Pi does not carry)", () => {
  it("registers a hand-entered routing variant under its built-in provider", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("openrouter/deepseek/deepseek-v4-flash:nitro"),
      fakeRegistry,
    );

    assert.ok(plan, "an unregistered id must produce a plan");
    assert.equal(plan.builtinProvider, "openrouter");
    assert.equal(plan.models.length, 1);
    // The provider prefix is split off ONCE: the model id keeps its own embedded slash.
    assert.equal(plan.models[0].id, "deepseek/deepseek-v4-flash:nitro");
  });

  it("inherits the base model's metadata, because a variant routes the same model", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("openrouter/deepseek/deepseek-v4-flash:nitro"),
      fakeRegistry,
    );

    const entry = plan?.models[0];
    assert.deepEqual(entry?.compat, OPENROUTER_BASE.compat);
    assert.equal(entry?.reasoning, true);
    assert.deepEqual(entry?.thinkingLevelMap, OPENROUTER_BASE.thinkingLevelMap);
    assert.equal(entry?.contextWindow, 1048576);
    assert.equal(entry?.maxTokens, 65536);
    assert.deepEqual(entry?.cost, OPENROUTER_BASE.cost);
    // The variant is its own model id, never relabelled as the base's display name.
    assert.deepEqual(Object.keys(entry ?? {}).includes("name"), false);
  });

  it("falls back to the provider's request dialect when no base model matches", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("openrouter/some-vendor/model-released-last-week"),
      fakeRegistry,
    );

    const entry: PiModelEntry | undefined = plan?.models[0];
    // Exactly these two keys: nothing is guessed, so Pi defaults the context window, the output
    // limit, and reasoning support rather than being told something invented for them.
    assert.deepEqual(entry, {
      id: "some-vendor/model-released-last-week",
      compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
    });
  });

  it("registers a variant of a model whose base id has no slash", () => {
    const registry: PiBuiltinRegistry = {
      hasProvider: (provider) => provider === "openai",
      models: () => [{ id: "gpt-5.6-luna", contextWindow: 272000 }],
    };

    const plan = buildPiModelRegistrationPlan(
      piRequest("openai/gpt-5.6-luna:preview"),
      registry,
    );

    assert.equal(plan?.models[0].id, "gpt-5.6-luna:preview");
    assert.equal(plan?.models[0].contextWindow, 272000);
  });
});

/**
 * A stand-in for Pi's anthropic table, in Pi's own order: the first model carries a fallback list
 * and a thinking flag that belong to it alone.
 */
const FABLE: PiBuiltinModel = {
  id: "claude-fable-5",
  compat: {
    forceAdaptiveThinking: true,
    supportsStrictTools: true,
    allowedFallbackModels: [{ provider: "anthropic", model: "claude-opus-5" }],
  },
};
const HAIKU: PiBuiltinModel = {
  id: "claude-haiku-4-5",
  compat: { supportsStrictTools: true },
  reasoning: true,
  contextWindow: 200000,
};
const HAIKU_DATED: PiBuiltinModel = {
  id: "claude-haiku-4-5-20251001",
  compat: { supportsStrictTools: true },
};
const anthropicRegistry: PiBuiltinRegistry = {
  hasProvider: (provider) => provider === "anthropic",
  models: () => [FABLE, HAIKU, HAIKU_DATED],
};

describe("buildPiModelRegistrationPlan (compat borrowed from a sibling)", () => {
  it("never gives an unknown model another model's fallback list", () => {
    for (const model of ["anthropic/claude-haiku-9", "anthropic/claude-zeta-1"]) {
      const compat: Record<string, unknown> | undefined = buildPiModelRegistrationPlan(piRequest(model), anthropicRegistry)
        ?.models[0].compat;
      assert.equal(compat?.allowedFallbackModels, undefined, model);
      assert.equal(compat?.forceAdaptiveThinking, undefined, model);
    }
  });

  it("borrows from the same family when one exists", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("anthropic/claude-haiku-9"),
      anthropicRegistry,
    );
    assert.deepEqual(plan?.models[0], {
      id: "claude-haiku-9",
      compat: { supportsStrictTools: true },
    });
  });

  it("keeps only what every sibling shares when no family matches", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("anthropic/claude-zeta-1"),
      anthropicRegistry,
    );
    assert.deepEqual(plan?.models[0].compat, { supportsStrictTools: true });
  });

  it("drops a fallback list even when the only sibling has one", () => {
    const registry: PiBuiltinRegistry = {
      hasProvider: (provider) => provider === "anthropic",
      models: () => [FABLE],
    };
    const plan = buildPiModelRegistrationPlan(
      piRequest("anthropic/claude-new-1"),
      registry,
    );
    assert.deepEqual(plan?.models[0].compat, {
      forceAdaptiveThinking: true,
      supportsStrictTools: true,
    });
  });

  it("drops the base model's fallback list from a routing variant", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("anthropic/claude-fable-5:fast"),
      anthropicRegistry,
    );
    assert.equal(plan?.models[0].compat?.allowedFallbackModels, undefined);
    assert.equal(plan?.models[0].compat?.forceAdaptiveThinking, true);
  });
});

/**
 * Stand-ins for Pi's `google` and `together` tables. Agenta names these providers `gemini` and
 * `together_ai`, and that is the prefix a run's model id carries.
 */
const GEMINI_FLASH: PiBuiltinModel = {
  id: "gemini-3.5-flash",
  api: "google-generative-ai",
  provider: "google",
  compat: { supportsStrictTools: false },
};
const GEMINI_PRO: PiBuiltinModel = {
  id: "gemini-3.1-pro-preview",
  api: "google-generative-ai",
  provider: "google",
  compat: { supportsStrictTools: false },
};
const TOGETHER_KIMI: PiBuiltinModel = {
  id: "moonshotai/Kimi-K3",
  api: "openai-completions",
  provider: "together",
  compat: { supportsDeveloperRole: false },
};
const piNamedRegistry: PiBuiltinRegistry = {
  hasProvider: (provider) => provider === "google" || provider === "together",
  models: (provider) =>
    provider === "google"
      ? [GEMINI_FLASH, GEMINI_PRO]
      : provider === "together"
        ? [TOGETHER_KIMI]
        : [],
};

describe("buildPiModelRegistrationPlan (Agenta provider names that Pi names differently)", () => {
  it("registers a gemini/ model Pi lacks under Pi's google provider", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("gemini/gemini-4-neon"),
      piNamedRegistry,
    );

    assert.deepEqual(plan, {
      builtinProvider: "google",
      models: [{ id: "gemini-4-neon", compat: { supportsStrictTools: false } }],
    });
    assert.equal(
      JSON.parse(serializePiModelsJson(plan as PiModelRegistrationPlan)).providers
        .google.models[0].id,
      "gemini-4-neon",
    );
  });

  it("registers a together_ai/ model Pi lacks under Pi's together provider", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("together_ai/moonshotai/Kimi-K4"),
      piNamedRegistry,
    );

    assert.equal(plan?.builtinProvider, "together");
    assert.equal(plan?.models[0].id, "moonshotai/Kimi-K4");
  });

  it("writes NO entry for a gemini/ model Pi already has", () => {
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("gemini/gemini-3.5-flash"),
        piNamedRegistry,
      ),
      undefined,
    );
  });

  it("still writes NO entry for a provider Pi does not have under either name", () => {
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("perplexityai/sonar-pro"),
        piNamedRegistry,
      ),
      undefined,
    );
  });

  it("asks the harness for the registered id, which Pi then offers exactly", () => {
    const plan = buildPiModelRegistrationPlan(
      piRequest("gemini/gemini-4-neon"),
      piNamedRegistry,
    ) as PiModelRegistrationPlan;
    const wanted = `${piModelsJsonProviderId(plan)}/${plan.models[0].id}`;
    const allowed = ["google/gemini-3.5-flash", "google/gemini-4-neon"];

    assert.equal(pickModel(allowed, wanted), "google/gemini-4-neon");
    // The request's own spelling resolves to the same option by its suffix.
    assert.equal(pickModel(allowed, "gemini/gemini-4-neon"), "google/gemini-4-neon");
  });
});

describe("buildPiModelRegistrationPlan (no plan — the cases that must stay untouched)", () => {
  it("writes NO entry for a model the provider already has built in", () => {
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("openrouter/deepseek/deepseek-v4-flash"),
        fakeRegistry,
      ),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("openrouter/z-ai/glm-5.2"),
        fakeRegistry,
      ),
      undefined,
    );
  });

  it("leaves a custom connection slug alone (the custom-provider plan owns it)", () => {
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("my-ollama/qwen2.5-coder:7b"),
        fakeRegistry,
      ),
      undefined,
    );
  });

  it("leaves a bare (unprefixed) model id to Pi's own suffix matching", () => {
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("gpt-5.6-luna"), fakeRegistry),
      undefined,
    );
  });

  it("does nothing for a non-Pi harness or a request with no model", () => {
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("openrouter/deepseek/deepseek-v4-flash:nitro", "claude"),
        fakeRegistry,
      ),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(piRequest(undefined), fakeRegistry),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("  "), fakeRegistry),
      undefined,
    );
  });

  it("registers nothing for an id that names no provider or no model", () => {
    // "openrouter/" -> empty model id.
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("openrouter/"), fakeRegistry),
      undefined,
    );
    // A leading slash names no provider.
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("/deepseek-v4"), fakeRegistry),
      undefined,
    );
  });
});

describe("serializePiModelsJson (registration document)", () => {
  const plan = buildPiModelRegistrationPlan(
    piRequest("openrouter/deepseek/deepseek-v4-flash:nitro"),
    fakeRegistry,
  ) as PiModelRegistrationPlan;

  it("keys the block by the BUILT-IN provider and writes only models", () => {
    const document = JSON.parse(serializePiModelsJson(plan));
    const block = document.providers.openrouter;

    assert.deepEqual(Object.keys(document.providers), ["openrouter"]);
    // No baseUrl / api / apiKey: Pi inherits the endpoint, dialect, and credential from its own
    // definition of this provider. Emitting baseUrl here would re-point every built-in model on it.
    assert.deepEqual(Object.keys(block), ["models"]);
    assert.equal(block.models[0].id, "deepseek/deepseek-v4-flash:nitro");
  });

  it("carries no credential value or env reference at all", () => {
    const text = serializePiModelsJson(plan);
    assert.equal(text.includes("apiKey"), false);
    assert.equal(text.includes("$"), false);
    assert.equal(text.endsWith("}\n"), true);
  });

  it("reports its identity for logs and for the model the run asks the harness to select", () => {
    assert.equal(isPiModelRegistrationPlan(plan), true);
    assert.equal(piModelsJsonProviderId(plan), "openrouter");
    assert.equal(
      `${piModelsJsonProviderId(plan)}/${plan.models[0].id}`,
      "openrouter/deepseek/deepseek-v4-flash:nitro",
    );
    assert.match(describePiModelsJsonPlan(plan), /builtin-model-registration/);
  });
});

describe("Pi's real built-in registry (the table the pinned harness runs)", () => {
  it("knows the catalog model and does NOT know the hand-entered variant", async () => {
    const registry = await loadPiBuiltinRegistry();

    assert.ok(
      registry,
      "the pinned pi-ai catalog must be readable from the runner",
    );
    assert.equal(registry.hasProvider("openrouter"), true);
    assert.equal(registry.hasProvider("my-ollama"), false);

    const ids = new Set(registry.models("openrouter").map((model) => model.id));
    assert.equal(ids.has("deepseek/deepseek-v4-flash"), true);
    assert.equal(ids.has("deepseek/deepseek-v4-flash:nitro"), false);
  });

  it("produces the founder's blocked model as a registration against the real table", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);

    const plan = buildPiModelRegistrationPlan(
      piRequest("openrouter/deepseek/deepseek-v4-flash:nitro"),
      registry,
    );

    assert.equal(plan?.builtinProvider, "openrouter");
    assert.equal(plan?.models[0].id, "deepseek/deepseek-v4-flash:nitro");
    // Real metadata off the real base model, not Pi's generic defaults.
    assert.equal(plan?.models[0].reasoning, true);
    assert.ok((plan?.models[0].contextWindow ?? 0) > 128000);

    // A model the catalog offers stays Pi's own.
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("openrouter/tencent/hy3"),
        registry,
      ),
      undefined,
    );
  });
});

describe("models newer than the pinned Pi catalog", () => {
  // Pi 0.87.1 carries Opus 5.5 and Grok 4.7 itself, so the runner registers nothing for them and
  // Pi prices each turn from its own catalog instead of from a runner-side copy.
  it("leaves Opus 5.5 and Grok 4.7 to the pinned catalog, which prices them", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);

    const opus = registry
      .models("anthropic")
      .find((model) => model.id === "claude-opus-5-5");
    assert.deepEqual(pickRates(opus?.cost), {
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    });
    const grok = registry
      .models("xai")
      .find((model) => model.id === "grok-4.7");
    assert.deepEqual(pickRates(grok?.cost), {
      input: 2,
      output: 6,
      cacheRead: 0.5,
      cacheWrite: 0,
    });

    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("anthropic/claude-opus-5-5"),
        registry,
      ),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("xai/grok-4.7"), registry),
      undefined,
    );
  });

  // Pi carries Sonnet 5.5, GPT-6.1 Sol (since 0.99.1) and Haiku 5.5 (since 1.x) itself, so the
  // runner registers nothing for them.
  it("leaves Sonnet 5.5, GPT-6.1 Sol and Haiku 5.5 to the pinned catalog, which prices them", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);

    const sonnet = registry
      .models("anthropic")
      .find((model) => model.id === "claude-sonnet-5-5");
    assert.deepEqual(pickRates(sonnet?.cost), {
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
    });
    const haiku = registry
      .models("anthropic")
      .find((model) => model.id === "claude-haiku-5-5");
    assert.deepEqual(pickRates(haiku?.cost), {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
    });
    const sol = registry
      .models("openai")
      .find((model) => model.id === "gpt-6.1-sol");
    assert.deepEqual(pickRates(sol?.cost), {
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
    });

    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("anthropic/claude-sonnet-5-5"),
        registry,
      ),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(piRequest("openai/gpt-6.1-sol"), registry),
      undefined,
    );
    assert.equal(
      buildPiModelRegistrationPlan(
        piRequest("anthropic/claude-haiku-5-5"),
        registry,
      ),
      undefined,
    );
  });

  // Pi 1.7.0 carries GPT-6.2 Sol, GPT-6.2 Astra and Hy4 Flash at the prices the dropped entries
  // supplied, so a run uses Pi's own definition and the runner writes no models.json entry.
  it("registers nothing for GPT-6.2 Sol, GPT-6.2 Astra and Hy4 Flash", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ["openai", "gpt-6.2-sol", { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
      ["openai-codex", "gpt-6.2-sol", { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
      ["openai", "gpt-6.2-astra", { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 }],
      ["openai-codex", "gpt-6.2-astra", { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 }],
      ["openrouter", "tencent/hy4-flash", { input: 0.035, output: 0.1405, cacheRead: 0.0015, cacheWrite: 0 }],
    ];
    for (const [provider, id, rates] of cases) {
      const model = `${provider}/${id}`;
      assert.equal(buildPiModelRegistrationPlan(piRequest(model), registry), undefined, model);
      const builtin: { cost?: Record<string, unknown> } | undefined = registry
        .models(provider)
        .find((entry) => entry.id === id);
      assert.deepEqual(pickRates(builtin?.cost), rates, model);
    }
    const hy4Flash = registry.models("openrouter").find((entry) => entry.id === "tencent/hy4-flash");
    assert.ok(hy4Flash?.input?.includes("image"));
  });

  // Pi 1.5.2 listed these models and Pi 1.7.0 does not. An agent saved with one of them must still
  // run: the runner registers the id, and Pi 1.7.0's own models.json reader accepts the entry.
  it("registers a model Pi 1.7.0 dropped, so a saved agent still selects it", async () => {
    const harness = realpathSync(join(PKG_ROOT, "node_modules", "@earendil-works", "pi-coding-agent"));
    const { ModelConfig } = (await import(
      pathToFileURL(join(harness, "dist", "core", "model-config.js")).href
    )) as {
      ModelConfig: { load(path: string): Promise<{ getError(): string | undefined }> };
    };
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);
    const dir = tempDir("pi-dropped-model-");
    for (const [model, piProvider] of [
      ["gemini/gemini-3.1-flash-lite-preview", "google"],
      ["groq/llama-3.3-70b-versatile", "groq"],
      ["mistral/devstral-medium-latest", "mistral"],
      ["openai/o4-mini", "openai"],
      ["openrouter/moonshotai/kimi-k2-thinking", "openrouter"],
      ["together_ai/openai/gpt-oss-120b", "together"],
    ]) {
      const modelId = model.slice(model.indexOf("/") + 1);
      assert.equal(registry.models(piProvider).some((builtin) => builtin.id === modelId), false, model);
      const plan = buildPiModelRegistrationPlan(piRequest(model), registry);
      assert.equal(plan?.builtinProvider, piProvider, model);
      assert.equal(plan?.models[0].id, modelId, model);
      const path = join(dir, `${piProvider}.json`);
      writeFileSync(path, serializePiModelsJson(plan as PiModelRegistrationPlan));
      assert.equal((await ModelConfig.load(path)).getError(), undefined, model);
    }
  });

  it("gives an unknown anthropic model no fallback list against the real table", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);
    for (const model of ["anthropic/claude-haiku-9", "anthropic/claude-zeta-1"]) {
      const compat: Record<string, unknown> | undefined = buildPiModelRegistrationPlan(piRequest(model), registry)
        ?.models[0].compat;
      assert.equal(compat?.allowedFallbackModels, undefined, model);
      assert.equal(compat?.forceAdaptiveThinking, undefined, model);
    }
  });

  it("lists only models the pinned catalog still lacks", async () => {
    const registry = await loadPiBuiltinRegistry();
    assert.ok(registry);
    for (const id of Object.keys(PI_MODELS_AHEAD_OF_CATALOG)) {
      const separator = id.indexOf("/");
      const provider = id.slice(0, separator);
      const modelId = id.slice(separator + 1);
      assert.equal(
        registry.models(provider).some((model) => model.id === modelId),
        false,
        `${id} is in the pinned Pi catalog now; drop its entry`,
      );
    }
  });

  it("matches the SDK's curated additions, so the picker and the run agree on price", () => {
    const curated = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../../sdks/python/agenta/sdk/agents/data/pi_models.curated.json",
        ),
        "utf8",
      ),
    ) as {
      additions: Array<{
        id: string;
        pricing: Record<string, number>;
        context_window: number;
      }>;
    };
    const additions = new Map(curated.additions.map((entry) => [entry.id, entry]));

    for (const [id, known] of Object.entries(PI_MODELS_AHEAD_OF_CATALOG)) {
      const addition = additions.get(id);
      assert.ok(addition, `${id} has no SDK catalog addition`);
      assert.deepEqual(
        pickRates(known.cost as unknown as Record<string, unknown>),
        {
          input: addition.pricing.input_per_mtok,
          output: addition.pricing.output_per_mtok,
          cacheRead: addition.pricing.cache_read_per_mtok,
          cacheWrite: addition.pricing.cache_write_per_mtok,
        },
        id,
      );
    }
  });
});

function pickRates(
  cost: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!cost) return undefined;
  return {
    input: cost.input,
    output: cost.output,
    cacheRead: cost.cacheRead,
    cacheWrite: cost.cacheWrite,
  };
}

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("prepareLocalPiAssets (where a registration is allowed to land)", () => {
  const registrationPlan = buildPiModelRegistrationPlan(
    piRequest("openrouter/deepseek/deepseek-v4-flash:nitro"),
    fakeRegistry,
  ) as PiModelRegistrationPlan;

  function planFor(credentialMode: string, sourcePiAgentDir: string) {
    return {
      isPi: true,
      isDaytona: false,
      credentials: { credentialMode },
      workspace: { skillDirs: [], sourcePiAgentDir },
      prompt: {
        hasSystemPrompt: false,
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
      },
    };
  }

  it("writes the registration into the throwaway per-run dir on a managed run", () => {
    const source = tempDir("agenta-pi-registration-source-");
    const env: Record<string, string> = {};

    const { dir: runDir, modelConfigWritten } = prepareLocalPiAssets({
      plan: planFor("env", source),
      env,
      piModelConfig: registrationPlan,
    });

    assert.ok(runDir);
    dirs.push(runDir as string);
    assert.equal(modelConfigWritten, true);
    assert.equal(env.PI_CODING_AGENT_DIR, runDir);

    const document = JSON.parse(
      readFileSync(join(runDir as string, "models.json"), "utf-8"),
    );
    assert.equal(
      document.providers.openrouter.models[0].id,
      "deepseek/deepseek-v4-flash:nitro",
    );
  });

  it("keeps seeding the operator's auth.json — a built-in provider authenticates as it always did", () => {
    const source = tempDir("agenta-pi-registration-auth-");
    writeFileSync(join(source, "auth.json"), '{"token":"managed"}', "utf-8");

    const { dir: runDir } = prepareLocalPiAssets({
      plan: planFor("env", source),
      env: {},
      piModelConfig: registrationPlan,
    });

    assert.ok(runDir);
    dirs.push(runDir as string);
    // Unlike a CUSTOM-PROVIDER plan, which suppresses this seed so Pi cannot fall back to the
    // operator's own provider, a registration only adds a model to a provider Pi already has.
    assert.equal(
      readFileSync(join(runDir as string, "auth.json"), "utf-8"),
      '{"token":"managed"}',
    );
  });

  it("NEVER writes models.json into the operator's mounted dir on a subscription run", () => {
    const mount = tempDir("agenta-pi-subscription-mount-");
    writeFileSync(join(mount, "auth.json"), '{"oauth":"operator"}', "utf-8");
    const env: Record<string, string> = {};

    const result = prepareLocalPiAssets({
      plan: planFor("runtime_provided", mount),
      env,
      piModelConfig: registrationPlan,
    });

    // The mount is used in place (Pi refreshes its OAuth token into it), so it is not a throwaway.
    assert.equal(result.dir, undefined);
    assert.equal(env.PI_CODING_AGENT_DIR, mount);
    assert.equal(result.modelConfigWritten, true);
    assert.equal(existsSync(join(mount, "models.json")), false);
    // The operator's own login is left exactly as it was found.
    assert.equal(
      readFileSync(join(mount, "auth.json"), "utf-8"),
      '{"oauth":"operator"}',
    );
  });
});
