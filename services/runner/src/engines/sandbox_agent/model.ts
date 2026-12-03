import type { AgentRunRequest } from "../../protocol.ts";
import { harnessKindOf } from "../../harness-kind.ts";
import { piProviderId } from "./pi-model-config.ts";

type Log = (message: string) => void;

/**
 * A requested model that the harness cannot set, after the suffix-resolution retry. Carries the
 * requested id and the valid options so the caller sees exactly what it asked for and what the
 * harness would accept, instead of the run silently proceeding on a different (often pricier)
 * default. This is the fail-loud half of F-007.
 */
export class ModelNotSettableError extends Error {
  readonly requested: string;
  readonly allowed: string[];

  constructor(requested: string, allowed: string[], cause: string) {
    const options = allowed.length
      ? allowed.join(", ")
      : "none reported by the harness config options";
    super(
      `model '${requested}' is not available on this run (${cause}). ` +
        `Valid models for this harness: ${options}.`,
    );
    this.name = "ModelNotSettableError";
    this.requested = requested;
    this.allowed = allowed;
  }
}

/**
 * Strip a trailing Claude-style context-window hint (e.g. "sonnet[1m]" -> "sonnet") so a bare
 * alias can be matched against the harness's own id regardless of which context variant the
 * harness currently exposes for that model family.
 */
const stripContextHint = (id: string) => id.replace(/\[[^[\]]*\]$/, "");

/** A model id without its provider prefix and context hint: `anthropic/claude-fable-5[1m]` -> `claude-fable-5`. */
const baseModelId = (id: string) => stripContextHint(id.slice(id.indexOf("/") + 1));

/**
 * Model-id prefixes mapped to the tier alias the Claude harness names them by. Claude Code
 * selects by tier alias, and which concrete ids a build also lists depends on the account:
 * claude-agent-acp 0.109.0 lists `default`, `opus`, `fable`, `sonnet` and `haiku` for an API key,
 * and adds older concrete ids such as `claude-fable-5-1` for a subscription, but lists no
 * `claude-fable-5-2` or `claude-haiku-5-5` for either. A concrete id the build does not list runs
 * on its tier alias rather than failing. Mirrors the tier entries of the SDK's
 * `MODEL_ID_ALIASES` (sdks/python/agenta/sdk/agents/capabilities.py), which a unit test holds
 * equal.
 */
export const CLAUDE_TIER_ALIASES: Record<string, string> = {
  "claude-opus-": "opus",
  "claude-fable-": "fable",
  "claude-sonnet-": "sonnet",
  "claude-haiku-": "haiku",
};

const contextHint = (id: string) => /\[[^[\]]*\]$/.exec(id)?.[0] ?? "";

const claudeTierAlias = (id: string): string | undefined => {
  const base = baseModelId(id);
  const prefix = Object.keys(CLAUDE_TIER_ALIASES).find((p) => base.startsWith(p));
  return prefix ? CLAUDE_TIER_ALIASES[prefix] : undefined;
};

/**
 * The tier option the harness offers for a concrete Claude id: the same context variant as the
 * request when offered, else the bare alias, else its widened `[1m]` option. Matches only the
 * harness's own alias ids, never a provider-prefixed Pi id.
 */
const pickTierAlias = (allowed: string[], wanted: string): string | undefined => {
  const tier = claudeTierAlias(wanted);
  if (!tier) return undefined;
  const hint = contextHint(wanted);
  if (hint && allowed.includes(tier + hint)) return tier + hint;
  if (allowed.includes(tier)) return tier;
  return allowed.find((id) => stripContextHint(id) === tier);
};

const TIER_ALIAS_NAMES = new Set(Object.values(CLAUDE_TIER_ALIASES));

/**
 * The bare tier alias for a saved context-hinted alias that the build no longer lists in any
 * hinted form. claude-agent-acp 0.84.0 listed `opus[1m]`, and agents saved it; 0.109.0 lists only
 * `opus`. The bare alias runs the same family's newest model (the adapter resolves `opus[1m]` the
 * same way), so the saved agent keeps running instead of failing.
 */
const bareTierAliasForHinted = (allowed: string[], wanted: string): string | undefined => {
  if (!contextHint(wanted)) return undefined;
  const tier = stripContextHint(wanted);
  if (!TIER_ALIAS_NAMES.has(tier)) return undefined;
  if (allowed.some((id) => id !== tier && stripContextHint(id) === tier)) return undefined;
  return allowed.includes(tier) ? tier : undefined;
};

/**
 * Pick the harness-specific model id for a requested name. Harnesses expose their own ids
 * (Pi: "openai-codex/gpt-5.5"; Claude: alias ids like "opus" / "sonnet[1m]"). Match exact, then
 * by provider suffix (Pi), then by context-hint-normalized alias (Claude).
 *
 * The context-hint tier exists because the Claude harness's reported alias set is not symmetric
 * across model families: at the time of writing it offers bare "opus"/"haiku" alongside their
 * "[1m]" variants, but only "sonnet[1m]" — no bare "sonnet" — because the current Sonnet
 * generation ships in a single (1M-context) variant with no separate short-context sibling to
 * back a bare alias. A caller (or the agent-config default) requesting the friendly "sonnet"
 * alias must still resolve, so a bare request matches the harness's own hinted id when that's
 * the only variant on offer. A hinted request falls back to a bare id only when the build lists no
 * hinted variant of that tier at all (see `bareTierAliasForHinted`).
 *
 * Last, a concrete Claude id resolves to its tier alias (see `CLAUDE_TIER_ALIASES`), and a saved
 * hinted alias such as `opus[1m]` to its bare alias.
 */
export function pickModel(allowed: string[], wanted?: string): string | undefined {
  if (!wanted) return undefined;
  if (allowed.includes(wanted)) return wanted;
  const suffix = (id: string) => id.slice(id.indexOf("/") + 1);
  const match =
    allowed.find((id) => suffix(id) === wanted) ??
    allowed.find((id) => suffix(id) === suffix(wanted)) ??
    allowed.find((id) => id !== wanted && stripContextHint(id) === wanted);
  if (match) return match;
  return pickTierAlias(allowed, wanted) ?? bareTierAliasForHinted(allowed, wanted);
}

/**
 * Whether the harness runs a different model from the one the runner asked for: a tier alias
 * for a concrete Claude id, another context variant, the harness default, or the same id on
 * another provider. A spelling change alone is the same model: Pi's `google/x` for `gemini/x`,
 * or a bare id under the provider prefix the harness names it with.
 */
export function modelSubstituted(wanted?: string, selected?: string): boolean {
  if (!wanted || selected === wanted) return false;
  if (!selected) return true;
  const split = (id: string): [string | undefined, string] => {
    const slash = id.indexOf("/");
    return slash < 0 ? [undefined, id] : [id.slice(0, slash), id.slice(slash + 1)];
  };
  const [wantedProvider, wantedId] = split(wanted);
  const [selectedProvider, selectedId] = split(selected);
  if (wantedId !== selectedId) return true;
  return (
    wantedProvider !== undefined &&
    piProviderId(wantedProvider) !== piProviderId(selectedProvider)
  );
}

/**
 * Rewrite a Claude run's `anthropic/<id>` model to the bare `<id>` Claude Code names it by, in
 * place, before anything reads `request.model`. The model reaches Claude through two channels:
 * `setModel`, and on a gateway or base-URL run the `ANTHROPIC_MODEL` and
 * `ANTHROPIC_CUSTOM_MODEL_OPTION` env vars. The env vars make any string settable and send it to
 * the endpoint verbatim, so a prefixed id failed there with "model may not exist". A custom
 * deployment keeps its id as given, because that id is the user's own endpoint's name for the
 * model. Idempotent, so every engine entry can call it.
 */
export function normalizeRequestModel(request: AgentRunRequest): void {
  if (harnessKindOf(request.harness) !== "claude") return;
  if (request.modelConnection?.deployment === "custom") return;
  if (request.model?.startsWith("anthropic/")) {
    request.model = request.model.slice("anthropic/".length);
  }
}

/** Enumerate the harness's selectable model ids from the session config options. */
export async function allowedModels(session: any): Promise<string[]> {
  try {
    const options = await session.getConfigOptions();
    const modelOpt = (options ?? []).find(
      (o: any) => o.category === "model" || o.id === "model",
    );
    const choices = modelOpt?.options ?? [];
    // pi-acp builds each choice as `{ value: model.modelId, name, description }` and sandbox-agent
    // reads `entry.value`; older shapes used `id`. Read `value` first so this returns the real
    // selectable ids (reading only `id` silently returned [] for pi-acp).
    return choices.map((c: any) => c.value ?? c.id).filter(Boolean);
  } catch {
    return [];
  }
}

/** Parse the allowed model ids out of an UnsupportedSessionValueError message. */
export function allowedFromError(err: unknown): string[] {
  const match = /Allowed values:\s*(.+?)\s*$/.exec(String((err as Error)?.message ?? err));
  if (!match) return [];
  return match[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Apply the requested model to a session, normalizing to the harness's own id.
 *
 * No model requested keeps the harness default (returns undefined) — that is not an error.
 * A requested model is first tried verbatim, then resolved against the harness's own ids via
 * `pickModel` (so a bare "gpt-5.5" reaches Pi's "openai-codex/gpt-5.5"). When nothing resolves,
 * the outcome depends on `strict` (default true): strict throws a `ModelNotSettableError` naming
 * the requested id and the valid options, so a user who picks a model either gets it or sees a
 * loud failure; non-strict logs one line and keeps the harness default (the legacy opt-out for
 * `AGENTA_AGENT_MODEL_STRICT=false`). This is the F-007 fix.
 */
export async function applyModel(
  session: any,
  wanted?: string,
  log: Log = () => {},
  options: { strict?: boolean } = {},
): Promise<string | undefined> {
  if (!wanted) return undefined;
  const strict = options.strict ?? true;
  try {
    await session.setModel(wanted);
    return wanted;
  } catch (err) {
    // The harness rejected the exact id. Resolve it against the harness's own selectable ids
    // (Pi exposes "openai-codex/gpt-5.5"; a caller passes a bare "gpt-5.5") and retry once.
    const allowed = allowedFromError(err);
    const fallbackAllowed = allowed.length ? allowed : await allowedModels(session);
    const match = pickModel(fallbackAllowed, wanted);
    if (match && match !== wanted) {
      try {
        await session.setModel(match);
        if (claudeTierAlias(wanted) && baseModelId(match) !== baseModelId(wanted)) {
          log(`model '${wanted}' is not offered by this harness; running its tier alias '${match}'`);
        } else if (contextHint(wanted) && match === stripContextHint(wanted)) {
          log(`model '${wanted}' is not offered by this harness; running '${match}'`);
        }
        return match;
      } catch {
        // even the resolved id failed; fall through to the strict/lenient terminal handling
      }
    }
    if (strict) {
      throw new ModelNotSettableError(wanted, fallbackAllowed, (err as Error).message);
    }
    log(`model '${wanted}' not settable (${(err as Error).message}); using harness default`);
    return undefined;
  }
}
