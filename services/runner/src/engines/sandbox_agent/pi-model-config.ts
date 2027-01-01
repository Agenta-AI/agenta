/**
 * Pure Pi model-config builders (design Decision 5, planning layer).
 *
 * Translates a neutral `/run` request into Pi's native `models.json` plan, WITHOUT any filesystem
 * or sandbox dependency. The materialization (local write / Daytona upload) lives in
 * `pi-assets.ts` and `daytona.ts`; this module only decides whether a plan applies and produces
 * the exact document shape.
 *
 * `models.json` is a Pi mechanism (see the bundled Pi docs `docs/models.md`), and Pi reads it three
 * ways. This module has one builder per way, and a run produces AT MOST ONE plan:
 *
 *  - `buildPiModelConfigPlan` registers a whole CUSTOM PROVIDER — a managed OpenAI-compatible
 *    connection becomes a provider named after its connection slug, so pi-acp advertises
 *    `<slug>/<model-id>`. Every model on such a connection is unknown to Pi by definition.
 *  - `buildPiModelRegistrationPlan` merges ONE model into a provider Pi already has built in.
 *    Pi's registry is a static table, so a model id an author typed by hand (an OpenRouter
 *    routing variant such as `deepseek/deepseek-v4-flash:nitro`, or a model newer than the pinned
 *    Pi) is not in it and the session refuses to select it. Pi's documented merge semantics for a
 *    built-in provider keep every built-in model and upsert the custom one, so this registers the
 *    requested model and nothing else.
 *  - `buildPiGatewayOverridePlan` changes ONE FIELD of models Pi already has built in: on a gateway
 *    route it empties their fallback list, which the gateway does not accept.
 *
 * The input stays neutral in every case — no Pi-specific wire field is introduced.
 */
import type { AgentRunRequest } from "../../protocol.ts";
import { harnessKindOf } from "../../harness-kind.ts";
import type {
  PiBuiltinModel,
  PiBuiltinRegistry,
} from "./pi-builtin-registry.ts";
import {
  GATEWAY_CREDENTIALS_VALUE_ENV,
  materializeGatewayHeaders,
} from "./run-plan.ts";
import { GATEWAY_PLACEHOLDER_API_KEY } from "../../extensions/model-provider-override.ts";
import piModelsGenerated from "../../../config/pi-models.generated.json" with {
  type: "json",
};

/**
 * The dialects Pi speaks to a custom provider: OpenAI chat completions, or Google's native
 * Gemini protocol on a gateway route that serves it (`modelConnection.protocol === "gemini"`).
 */
export type PiProviderApi = "openai-completions" | "google-generative-ai";

/**
 * The canonical env var a managed OpenAI-compatible key resolves into (design Decision 2). The
 * document references it as `$OPENAI_API_KEY`; the raw value never enters the plan or the file.
 */
export const OPENAI_API_KEY_ENV = "OPENAI_API_KEY";

/** The file Pi reads a custom provider registry from, inside its agent dir (PI_CODING_AGENT_DIR). */
export const PI_MODELS_JSON_FILENAME = "models.json";

/**
 * A validated internal plan for one custom provider and its selected model. Holds only the env var
 * NAME (`apiKeyEnv`), never the key value — the raw key stays in the resolved `secrets` set.
 */
export interface PiModelConfigPlan {
  /** Pi provider id — the connection slug (stable, portable, disambiguates two custom endpoints). */
  providerId: string;
  /** The resolved provider family. Only "openai" in v1. */
  providerFamily: "openai";
  /** The API dialect Pi speaks to the endpoint. */
  api: PiProviderApi;
  /** The custom endpoint base URL (e.g. https://host/v1). */
  baseUrl: string;
  /** The non-secret or env-indirected value Pi requires to mark the model selectable. */
  apiKey: string;
  /**
   * The env var Pi reads the actual provider key from on a direct managed route; the file
   * carries only `$OPENAI_API_KEY`, never the key value.
   */
  apiKeyEnv: typeof OPENAI_API_KEY_ENV;
  /** The exact selected model(s). v1 registers exactly one. */
  models: PiModelEntry[];
  /**
   * Gateway credentials use `$ENV_VAR` indirection so raw values never reach this file.
   * Absent when the connection is not gateway-routed.
   */
  headers?: Record<string, string>;
}

/**
 * One model entry in a `models.json` provider block, in Pi's own spelling. Everything but `id` is
 * optional: Pi fills its own defaults for whatever is absent.
 */
export interface PiModelEntry {
  id: string;
  name?: string;
  api?: string;
  compat?: Record<string, unknown>;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: string[];
  cost?: Record<string, unknown>;
  contextWindow?: number;
  maxTokens?: number;
  inputLimits?: Record<string, unknown>;
  promptCache?: Record<string, unknown>;
}

/**
 * A plan to merge one model into a provider Pi ALREADY HAS BUILT IN — the hand-entered-model case.
 *
 * Deliberately carries no `baseUrl`, `api`, or `apiKey`: for a built-in provider Pi inherits all
 * three from its own definitions (endpoint and dialect from the provider's built-in models, the
 * key from the same env var the provider's catalog models already authenticate with). Emitting
 * `baseUrl` or a provider-level `compat` would additionally re-point EVERY built-in model on that
 * provider, which is a much larger change than registering one id. Per-model metadata therefore
 * rides on the entry itself.
 */
export interface PiModelRegistrationPlan {
  /** A Pi BUILT-IN provider id (e.g. `openrouter`), taken from the requested model's prefix. */
  builtinProvider: string;
  /** The one model being registered. */
  models: [PiModelEntry];
}

/**
 * A plan to change fields of models a built-in provider ALREADY HAS. Pi merges each override into
 * its own definition, `compat` key by key, so every field the override does not name stays.
 */
export interface PiModelOverridePlan {
  /** A Pi BUILT-IN provider id. */
  builtinProvider: string;
  /** Nothing is registered: an entry here would replace Pi's definition instead of merging. */
  models: [];
  /** The changed fields, by model id. */
  modelOverrides: Record<string, { compat: Record<string, unknown> }>;
}

/** The shapes a run's `models.json` can take. A run produces at most one. */
export type PiModelsJsonPlan =
  | PiModelConfigPlan
  | PiModelRegistrationPlan
  | PiModelOverridePlan;

/** Narrow a plan to those that merge into a built-in provider (the other registers a custom one). */
export function isPiBuiltinProviderPlan(
  plan: PiModelsJsonPlan,
): plan is PiModelRegistrationPlan | PiModelOverridePlan {
  return "builtinProvider" in plan;
}

/** The Pi provider id a plan registers under — the `<provider>` half of `<provider>/<model>`. */
export function piModelsJsonProviderId(plan: PiModelsJsonPlan): string {
  return isPiBuiltinProviderPlan(plan)
    ? plan.builtinProvider
    : plan.providerId;
}

/** One-line description of a plan for run logs. Carries ids only, never a credential. */
export function describePiModelsJsonPlan(plan: PiModelsJsonPlan): string {
  if ("modelOverrides" in plan) {
    return `kind=builtin-model-override provider=${plan.builtinProvider} model=${Object.keys(plan.modelOverrides).join(",")}`;
  }
  const models = plan.models.map((model) => model.id).join(",");
  return isPiBuiltinProviderPlan(plan)
    ? `kind=builtin-model-registration provider=${plan.builtinProvider} model=${models}`
    : `kind=custom-provider provider=${plan.providerId} api=${plan.api} model=${models}`;
}

/**
 * OpenRouter (and gateways like it) name a routing VARIANT of a model by suffixing the base id
 * with `:<variant>` — `:nitro` for throughput-optimized routing, `:free`, `:floor`, and so on. The
 * variant selects a route, not a different model, so when the base id IS in Pi's registry its
 * metadata (context window, reasoning support, pricing, request dialect) describes the variant
 * exactly. Recovering it beats falling back to Pi's generic defaults, which would tell the harness
 * a 1M-context reasoning model has a 128K window and cannot think.
 */
function variantBaseId(modelId: string): string | undefined {
  const separator = modelId.lastIndexOf(":");
  if (separator <= 0 || separator === modelId.length - 1) return undefined;
  return modelId.slice(0, separator);
}

/**
 * Drop `allowedFallbackModels` from a `compat` the registered id borrows from another model. The
 * list names the concrete models Pi may fall back to for THAT model, and Pi sends it as a
 * `fallbacks` request field. A registered id has no known fallback contract, and the Agenta
 * gateway refuses the field on a standard provider route (HTTP 400 `routing_field_not_allowed`),
 * so an inherited list breaks every turn. A built-in model is never registered: its own list stays
 * on a direct route, and `buildPiGatewayOverridePlan` empties it on a gateway route.
 */
function withoutFallbackModels(
  compat: Record<string, unknown>,
): Record<string, unknown> {
  const { allowedFallbackModels: _dropped, ...rest } = compat;
  return rest;
}

/** Copy the metadata fields Pi accepts on a `models.json` entry off a built-in definition. */
function entryFromBuiltin(id: string, builtin: PiBuiltinModel): PiModelEntry {
  return {
    id,
    ...(builtin.compat
      ? { compat: withoutFallbackModels(builtin.compat) }
      : {}),
    ...(builtin.reasoning !== undefined
      ? { reasoning: builtin.reasoning }
      : {}),
    ...(builtin.thinkingLevelMap
      ? { thinkingLevelMap: builtin.thinkingLevelMap }
      : {}),
    ...(builtin.input ? { input: builtin.input } : {}),
    ...(builtin.cost ? { cost: builtin.cost } : {}),
    ...(builtin.contextWindow !== undefined
      ? { contextWindow: builtin.contextWindow }
      : {}),
    ...(builtin.maxTokens !== undefined
      ? { maxTokens: builtin.maxTokens }
      : {}),
  };
}

/** `config/pi-models.generated.json`: Pi's own entries from the newest pi-ai on npm. */
interface PiModelsGenerated {
  _generator: { sources: { pi_ai: { version: string } } };
  providers: Record<string, { models: PiModelEntry[] }>;
}

const PI_MODELS_GENERATED = piModelsGenerated as unknown as PiModelsGenerated;

/** The newest pi-ai version the runner file lists, for the message when the installed Pi is older. */
export const PI_MODELS_GENERATED_VERSION =
  PI_MODELS_GENERATED._generator.sources.pi_ai.version;

/**
 * The runner file's entry for `modelId` under the Pi provider `piProvider`, as a fresh copy, or
 * `undefined` when the file does not list it.
 */
export function generatedPiModel(
  piProvider: string,
  modelId: string,
): PiModelEntry | undefined {
  const providers = PI_MODELS_GENERATED.providers;
  const entry = Object.hasOwn(providers, piProvider)
    ? providers[piProvider].models.find((model) => model.id === modelId)
    : undefined;
  return entry ? structuredClone(entry) : undefined;
}

/**
 * Agenta's provider keys that Pi names differently. A base-URL override or a model registration
 * must name Pi's own provider, or it targets a provider Pi has no models for.
 */
const PI_PROVIDER_IDS: Record<string, string> = {
  together_ai: "together",
  gemini: "google",
};

export function piProviderId(provider: string | undefined): string | undefined {
  return provider ? (PI_PROVIDER_IDS[provider] ?? provider) : provider;
}

/**
 * The host each of Pi's built-in providers calls. Pi keeps a base URL per model and builds the
 * path from it, and one provider can mix API styles: OpenRouter's Claude models use the Anthropic
 * Messages API at `https://openrouter.ai/api`, its other models the OpenAI API at
 * `https://openrouter.ai/api/v1`. A provider-wide base URL override replaces all of them, so a
 * route to the provider's own host must leave Pi's bases in place.
 */
export const PI_BUILTIN_PROVIDER_HOSTS: Record<string, string> = {
  anthropic: "api.anthropic.com",
  google: "generativelanguage.googleapis.com",
  groq: "api.groq.com",
  minimax: "api.minimax.io",
  mistral: "api.mistral.ai",
  openai: "api.openai.com",
  openrouter: "openrouter.ai",
  together: "api.together.ai",
  xai: "api.x.ai",
};

/** True when `baseUrl` points at the host Pi's built-in provider `piProvider` already calls. */
export function piBuiltinServesBaseUrl(
  piProvider: string | undefined,
  baseUrl: string,
): boolean {
  const host = piProvider ? PI_BUILTIN_PROVIDER_HOSTS[piProvider] : undefined;
  const url = URL.parse(baseUrl);
  return host !== undefined && url?.protocol === "https:" && url.host === host;
}

/**
 * The base URL to give Pi's provider `piProvider`. Pi's Mistral client appends
 * `v1/chat/completions` itself (its own default base is `https://api.mistral.ai`), while a
 * resolved route can carry the versioned API base that OpenAI-style clients use.
 */
export function piProviderBaseUrl(piProvider: string | undefined, baseUrl: string): string {
  return piProvider === "mistral" ? baseUrl.replace(/\/v1\/?$/, "") : baseUrl;
}

/**
 * Plan the registration of a requested model that Pi's built-in registry does not carry.
 *
 * Returns `undefined` — register nothing — for every case that does not need it:
 *   - a non-Pi harness, or a request with no model (the harness default applies);
 *   - a bare model id with no `<provider>/` prefix (Pi's own suffix matching resolves those);
 *   - a provider prefix that is not one of Pi's built-ins (a custom connection slug is registered
 *     by `buildPiModelConfigPlan` instead, and an unknown prefix has no endpoint to reach);
 *   - a model the provider ALREADY has built in — the catalog case. Registering it would replace
 *     Pi's own definition (that is the documented merge rule) and downgrade its metadata, so a
 *     catalog model must produce no entry at all.
 *
 * A model the runner file (`config/pi-models.generated.json`, the newest pi-ai's list) carries is
 * registered with that whole entry. Pi takes the endpoint from a built-in model of the same
 * provider and API, so an entry whose API no built-in model of the provider uses cannot run on the
 * installed Pi and stops the run with a `PiModelConfigError`. For an id the file lacks, metadata
 * comes from Pi's own table: the routing-variant base model when there is one, else the request
 * dialect (`compat`) that its closest built-in siblings share (`closestSiblingsCompat`), so the
 * call is shaped the way that provider expects. What cannot be derived is left out and Pi
 * defaults it.
 */
export function buildPiModelRegistrationPlan(
  request: AgentRunRequest,
  registry: PiBuiltinRegistry,
): PiModelRegistrationPlan | undefined {
  if (!isPiHarness(request.harness)) return undefined;

  const requested = request.model?.trim();
  if (!requested) return undefined;

  const separator = requested.indexOf("/");
  if (separator <= 0) return undefined;
  // The request names Agenta's provider (`gemini/...`); the registry and models.json name Pi's.
  const provider = piProviderId(requested.slice(0, separator)) as string;
  const modelId = requested.slice(separator + 1);
  if (!modelId || !registry.hasProvider(provider)) return undefined;

  const builtins = registry.models(provider);
  if (builtins.some((builtin) => builtin.id === modelId)) return undefined;

  const generated = generatedPiModel(provider, modelId);
  if (generated) {
    if (!builtins.some((builtin) => builtin.api === generated.api)) {
      throw new PiModelConfigError(
        `The model ${provider}/${modelId} needs a newer Pi: it uses the API ` +
          `"${generated.api}", which the installed Pi does not support for ${provider}. ` +
          `Pi ${PI_MODELS_GENERATED_VERSION} lists this model.`,
      );
    }
    return { builtinProvider: provider, models: [generated] };
  }

  const baseId = variantBaseId(modelId);
  const base = baseId
    ? builtins.find((builtin) => builtin.id === baseId)
    : undefined;
  if (base) {
    return {
      builtinProvider: provider,
      models: [entryFromBuiltin(modelId, base)],
    };
  }

  // No base model to inherit from: carry only the request dialect the closest siblings agree on,
  // so the call is at least shaped the way that provider expects.
  const compat = closestSiblingsCompat(modelId, builtins);
  return {
    builtinProvider: provider,
    models: [{ id: modelId, ...(compat ? { compat } : {}) }],
  };
}

/**
 * Plan the removal of the fallback lists of Pi's built-in models on a gateway route.
 *
 * Pi sends `compat.allowedFallbackModels` as a `fallbacks` request field, and the gateway refuses
 * that field because it can select models outside the connection's allowlist. An empty list makes Pi
 * omit the field. The plan covers every listed model of the run's provider, so it does not depend
 * on how the request spells the model id.
 *
 * Returns `undefined` for a non-Pi harness, for a route that is not the gateway (the provider
 * itself accepts the field), and for a provider with no listed model.
 */
export function buildPiGatewayOverridePlan(
  request: AgentRunRequest,
  registry: PiBuiltinRegistry,
): PiModelOverridePlan | undefined {
  if (!isPiHarness(request.harness)) return undefined;
  if (Object.keys(materializeGatewayHeaders(request)).length === 0)
    return undefined;
  const provider = piProviderId(request.modelConnection?.provider);
  if (!provider) return undefined;

  const listed = registry
    .models(provider)
    .filter((model) => model.compat?.allowedFallbackModels !== undefined);
  if (listed.length === 0) return undefined;
  return {
    builtinProvider: provider,
    models: [],
    modelOverrides: Object.fromEntries(
      listed.map((model) => [
        model.id,
        { compat: { allowedFallbackModels: [] } },
      ]),
    ),
  };
}

/** Split a model id into its name tokens: `claude-haiku-5-5` -> `claude`, `haiku`, `5`, `5`. */
function idTokens(id: string): string[] {
  return id.split(/[-/._:]+/).filter(Boolean);
}

function sharedLeadingTokens(a: string[], b: string[]): number {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count++;
  return count;
}

/**
 * The `compat` a model Pi does not know should borrow from the built-ins of its provider.
 *
 * The siblings are the built-ins of the same family, which are the ones whose id shares the most
 * leading name tokens with the requested id (`claude-haiku-5-5` -> the `claude-haiku-*` models).
 * When no id shares a token, every built-in of the provider is a sibling. The result holds only the
 * keys that EVERY sibling sets to the same value: a flag that one model has and its siblings do not
 * (for example `forceAdaptiveThinking` on one Claude line) is a fact about that model, and guessing
 * it on would shape the request for a model it may not fit. The fallback list is dropped even when
 * all siblings agree. Returns `undefined` when nothing is shared.
 */
function closestSiblingsCompat(
  modelId: string,
  builtins: PiBuiltinModel[],
): Record<string, unknown> | undefined {
  if (builtins.length === 0) return undefined;
  const wanted = idTokens(modelId);
  const scores = builtins.map((builtin) =>
    sharedLeadingTokens(wanted, idTokens(builtin.id)),
  );
  const best = Math.max(...scores);
  const siblings = builtins.filter((_, index) => scores[index] === best);

  const [first, ...rest] = siblings.map((sibling) => sibling.compat ?? {});
  const shared = Object.fromEntries(
    Object.entries(withoutFallbackModels(first)).filter(([key, value]) =>
      rest.every(
        (other) =>
          key in other && JSON.stringify(other[key]) === JSON.stringify(value),
      ),
    ),
  );
  return Object.keys(shared).length > 0 ? shared : undefined;
}

/**
 * Thrown when a request is APPLICABLE (a managed OpenAI-compatible custom Pi run) but INCOMPLETE:
 * a required piece (slug, base URL, env credential mode, key, or model) is missing. Fail loud —
 * a run must never silently fall back to a default provider (design Decision 5). Single line so
 * `conciseError` surfaces it verbatim; it never carries the key value.
 */
export class PiModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiModelConfigError";
  }
}

/** Pi identity check: THE shared normalizer, so it can never drift from `buildRunPlan`. */
function isPiHarness(harness: string | undefined): boolean {
  return harnessKindOf(harness) === "pi";
}

/**
 * The Pi provider id for a gateway route the author did not name: the project default, which the
 * SDK sends with no `connection` at all. A standard Gemini provider key is the case today. The
 * gateway serves it on an OpenAI-compatible chat-completions surface, which Pi's built-in
 * `openai` provider does not speak (it calls `/responses`).
 */
export const PI_GATEWAY_DEFAULT_PROVIDER_ID = "agenta-gateway";

/**
 * Applicability (which KIND of run this is) — ALL must hold, else this builder does not apply:
 *   - the harness is Pi;
 *   - the resolved provider family is "openai";
 *   - the resolved deployment is "custom";
 *   - the connection is a named Agenta connection (`mode === "agenta"`), or the run has no
 *     connection (the project default) and is routed through the gateway.
 *
 * Exported so `buildPiExtensionEnv` can skip the generic Pi provider-override env for runs this
 * models.json path already routes (two competing registrations would race for the provider).
 */
export function isPiModelConfigApplicable(request: AgentRunRequest): boolean {
  return (
    isPiHarness(request.harness) &&
    request.modelConnection?.provider === "openai" &&
    request.modelConnection?.deployment === "custom" &&
    (request.connection?.mode === "agenta" || isDefaultGatewayRoute(request))
  );
}

/** A gateway-routed run whose author picked no connection (the project default). */
function isDefaultGatewayRoute(request: AgentRunRequest): boolean {
  return !request.connection && !!request.modelConnection?.gatewayCredentials;
}

/**
 * The `models.json` entry for `id` on a custom provider, with the runner file's facts when it
 * lists the model: under Pi's `google` provider on the Gemini-protocol route, else under the
 * provider prefix of `id`. An id the file does not list stays `{ id }`.
 *
 * The provider sets the API, so the entry's own `api` is dropped. `compat`, `reasoning` and
 * `thinkingLevelMap` shape the requests of the entry's API; on a provider that speaks another API
 * they are dropped, and the run keeps the request shape it has without them. On the Gemini-protocol
 * route `reasoning` and `thinkingLevelMap` are dropped too, so the gateway keeps setting built-in
 * Gemini's thinking level (see `buildPiModelConfigPlan`).
 */
function customProviderModel(id: string, geminiProtocol: boolean): PiModelEntry {
  const separator = id.indexOf("/");
  const facts = geminiProtocol
    ? generatedPiModel("google", id)
    : separator > 0
      ? generatedPiModel(piProviderId(id.slice(0, separator)) as string, id.slice(separator + 1))
      : undefined;
  if (!facts) return { id };

  const { api, compat, reasoning, thinkingLevelMap, ...rest } = facts;
  const providerApi: PiProviderApi = geminiProtocol ? "google-generative-ai" : "openai-completions";
  const sameApi = api === providerApi;
  const shapesRequests = sameApi && !geminiProtocol;
  return {
    ...rest,
    id,
    ...(sameApi && compat ? { compat } : {}),
    ...(shapesRequests && reasoning !== undefined ? { reasoning } : {}),
    ...(shapesRequests && thinkingLevelMap ? { thinkingLevelMap } : {}),
  };
}

/**
 * Build the Pi model-config plan from the neutral run request and the materialized model
 * environment, or return `undefined` when the request is not a managed OpenAI-compatible custom
 * Pi run (current behavior).
 *
 * Applicability is `isPiModelConfigApplicable` above.
 *
 * Completeness (the applicable run has everything it needs) — once applicable, ALL must hold or
 * the request is INCOMPLETE and throws `PiModelConfigError`:
 *   - a non-empty connection slug;
 *   - an endpoint base URL;
 *   - credential mode "env", OR "none" with a gateway credential;
 *   - `OPENAI_API_KEY` present in the materialized model environment when credential mode is
 *     "env" (`secrets` — on a Daytona Secrets run this includes the opaque credential BINDINGS,
 *     whose in-sandbox value is the Daytona placeholder);
 *   - a model id.
 *
 * The plan holds only an env-var reference for a provider key; the raw key never enters it.
 */
export function buildPiModelConfigPlan(
  request: AgentRunRequest,
  secrets: Record<string, string>,
): PiModelConfigPlan | undefined {
  if (!isPiModelConfigApplicable(request)) return undefined;

  const credentialMode = request.modelConnection?.credentialMode;
  const slug = isDefaultGatewayRoute(request)
    ? PI_GATEWAY_DEFAULT_PROVIDER_ID
    : request.connection?.slug?.trim();
  const baseUrl = request.modelConnection?.endpoint?.baseUrl?.trim();
  const model = request.model?.trim();
  const hasKey = !!secrets[OPENAI_API_KEY_ENV]?.trim();
  const gatewayCredentials = request.modelConnection?.gatewayCredentials;
  // Gateway routes use credential mode "none" with explicit gateway credentials.
  const credentialModeOk =
    credentialMode === "env" || (credentialMode === "none" && !!gatewayCredentials);

  const missing: string[] = [];
  if (!slug) missing.push("a connection slug");
  if (!baseUrl) missing.push("an endpoint base URL");
  if (!credentialModeOk)
    missing.push(`credential mode "env" (got "${credentialMode ?? "none"}")`);
  if (credentialMode === "env" && !hasKey)
    missing.push(`${OPENAI_API_KEY_ENV} in the resolved secrets`);
  if (!model) missing.push("a model id");

  if (missing.length > 0) {
    throw new PiModelConfigError(
      `OpenAI-compatible custom connection ${slug ? `'${slug}' ` : ""}is incomplete: ` +
        `missing ${missing.join(", ")}. The run was stopped rather than fall back to a ` +
        `default provider.`,
    );
  }

  // The wire `model` may already be provider-qualified ("openai/gpt-x"). The catalog registers
  // the model UNDER the slug provider, and `environment.ts` requests the fully qualified
  // `<slug>/<model-id>` — so strip the exact declared provider prefix here, otherwise the
  // requested id becomes the double-prefixed "<slug>/openai/gpt-x" and never matches.
  const declaredProvider = request.modelConnection?.provider;
  const stripped =
    declaredProvider && (model as string).startsWith(`${declaredProvider}/`)
      ? (model as string).slice(declaredProvider.length + 1)
      : (model as string);
  const modelId = stripped || (model as string);

  // The gateway also serves this route in Google's native protocol. Pi's Google client
  // appends `/models/<id>:streamGenerateContent` to a base that already carries its version
  // and calls the model by its bare Gemini id (`docs/design/gemini-native-door`). The model is
  // NOT marked as reasoning: Pi's default thinking level is "medium", and the product rule is
  // that built-in Gemini thinks at LOW unless asked, which the gateway applies to a request
  // that names no level. The connection's base stays the OpenAI-compatible `/v1` route for
  // runners that do not know `protocol`.
  const native =
    gatewayCredentials &&
    request.modelConnection?.protocol === "gemini" &&
    /\/v1\/?$/.test(baseUrl as string);
  if (native) {
    return {
      providerId: slug as string,
      providerFamily: "openai",
      api: "google-generative-ai",
      baseUrl: (baseUrl as string).replace(/\/v1\/?$/, "/v1beta"),
      apiKey: GATEWAY_PLACEHOLDER_API_KEY,
      apiKeyEnv: OPENAI_API_KEY_ENV,
      models: [customProviderModel(modelId.replace(/^google\//, ""), true)],
      headers: { [gatewayCredentials.header]: `$${GATEWAY_CREDENTIALS_VALUE_ENV}` },
    };
  }

  return {
    providerId: slug as string,
    providerFamily: "openai",
    api: "openai-completions",
    baseUrl: baseUrl as string,
    // Pi requires a non-empty apiKey to select any custom-provider model. On a gateway route
    // the real authentication is X-AG-Credentials, so use a harmless literal rather than
    // inventing or leaking a provider key. The API data plane gives X-AG-Credentials precedence
    // over this provider-shaped Authorization header.
    apiKey: gatewayCredentials
      ? GATEWAY_PLACEHOLDER_API_KEY
      : `$${OPENAI_API_KEY_ENV}`,
    apiKeyEnv: OPENAI_API_KEY_ENV,
    models: [customProviderModel(modelId, false)],
    ...(gatewayCredentials
      ? { headers: { [gatewayCredentials.header]: `$${GATEWAY_CREDENTIALS_VALUE_ENV}` } }
      : {}),
  };
}

/**
 * Serialize a plan to the exact Pi `models.json` document. Only this plan's one provider block is
 * written — arbitrary existing providers are never merged into a run. Pretty printed with a
 * trailing newline.
 *
 * A direct custom-provider plan is keyed by connection slug and references its key as
 * `$OPENAI_API_KEY` (never the raw value). A gateway route uses a harmless selectable-model
 * placeholder; its actual authentication stays in the dedicated header. A registration plan is
 * keyed by the BUILT-IN provider id and carries only `models`, so Pi keeps that provider's
 * built-in endpoint, dialect, credential, and every model it already ships, and merely upserts
 * the one requested id. An override plan is keyed the same way and carries only `modelOverrides`.
 */
export function serializePiModelsJson(plan: PiModelsJsonPlan): string {
  const block =
    "modelOverrides" in plan
      ? { modelOverrides: plan.modelOverrides }
      : isPiBuiltinProviderPlan(plan)
        ? { models: plan.models }
        : {
            baseUrl: plan.baseUrl,
            api: plan.api,
            apiKey: plan.apiKey,
            ...(plan.headers ? { headers: plan.headers } : {}),
            models: plan.models,
          };
  const document = { providers: { [piModelsJsonProviderId(plan)]: block } };
  return `${JSON.stringify(document, null, 2)}\n`;
}
