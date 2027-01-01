import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { gatewayApiBases } from "../../apiBase.ts";
import type { AgentRunRequest, ResolvedToolSpec } from "../../protocol.ts";
import { PI_TRACE_CONTROL_ENV } from "../../tracing/pi-spool-protocol.ts";
import {
  encodePiModelProviderOverride,
  GATEWAY_PLACEHOLDER_API_KEY,
  PI_MODEL_PROVIDER_OVERRIDE_ENV,
} from "../../extensions/model-provider-override.ts";
import {
  PI_GATEWAY_MCP_SERVERS_ENV,
  piGatewayMcpServersFromWire,
  serializePiGatewayMcpConfig,
} from "../../extensions/pi-mcp.ts";
import {
  advertisedToolSpecs,
  type AdvertisedToolSpec,
} from "../../tools/public-spec.ts";
import { PUBLIC_SPECS_FILE_ENV } from "../../tools/tool-mcp-env.ts";
import type { MaterializedSkill } from "../skills.ts";
import { PKG_ROOT } from "./daemon.ts";
import { shellQuote } from "./mount.ts";
import { sandboxFileText } from "./subscription-login/files.ts";
import {
  describePiModelsJsonPlan,
  isPiModelConfigApplicable,
  isPiModelRegistrationPlan,
  PI_MODELS_JSON_FILENAME,
  piBuiltinServesBaseUrl,
  piProviderBaseUrl,
  piProviderId,
  serializePiModelsJson,
  type PiModelsJsonPlan,
} from "./pi-model-config.ts";
import { materializeGatewayHeaders } from "./run-plan.ts";
import { commandTimeoutSeconds, PI_COMMAND_TIMEOUT_ENV } from "./run-limits.ts";
import type {
  RunPlan,
  RunPlanCredentials,
  RunPlanPrompt,
  RunPlanWorkspace,
} from "./run-plan.ts";

type Log = (message: string) => void;

/**
 * Pi native transcripts belong to the Agenta conversation, not the temporary Pi agent dir.
 * The session cwd is already the durable, session-scoped workspace on both local and Daytona
 * runs, so keeping transcripts below it gives Pi a stable path without persisting credentials,
 * settings, extensions, or system prompts.
 */
export function piSessionWorkspaceDir(cwd: string): string {
  return join(cwd, "agents", "sessions", "pi");
}

/** Point Pi at the durable conversation-scoped transcript directory. */
export function configurePiSessionWorkspace(
  plan: Pick<RunPlan, "isPi"> & {
    workspace: Pick<RunPlanWorkspace, "cwd">;
  },
  env: Record<string, string>,
): string | undefined {
  if (!plan.isPi) return undefined;
  const sessionDir = piSessionWorkspaceDir(plan.workspace.cwd);
  env.PI_CODING_AGENT_SESSION_DIR = sessionDir;
  return sessionDir;
}

export const PI_SKILL_SNAPSHOT_MARKER = ".agenta-skill-set.json";

export interface PiSkillSnapshot {
  digest: string;
  dir: string;
  marker: string;
  skills: MaterializedSkill[];
}

interface SkillFile {
  path: string;
  mode: number;
  content: Buffer;
}

function listSkillFiles(dir: string, relativeDir = ""): SkillFile[] {
  const files: SkillFile[] = [];
  for (const entry of readdirSync(join(dir, relativeDir), {
    withFileTypes: true,
  }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relativePath = relativeDir
      ? `${relativeDir}/${entry.name}`
      : entry.name;
    const sourcePath = join(dir, relativePath);
    const stat = entry.isSymbolicLink() ? statSync(sourcePath) : undefined;
    if (entry.isDirectory() || stat?.isDirectory()) {
      files.push(...listSkillFiles(dir, relativePath));
    } else if (entry.isFile() || stat?.isFile()) {
      files.push({
        path: relativePath,
        mode: statSync(sourcePath).mode & 0o777,
        content: readFileSync(sourcePath),
      });
    }
  }
  return files;
}

function hashPart(
  hash: ReturnType<typeof createHash>,
  value: string | Buffer,
): void {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf-8") : value;
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(bytes.length));
  hash.update(length);
  hash.update(bytes);
}

/** The content digest of a skill set: names, relative paths, modes, and bytes. */
function skillSetDigest(skills: readonly MaterializedSkill[]): string {
  const hash = createHash("sha256");
  hashPart(hash, "agenta-pi-skill-set-v1");
  for (const skill of skills) {
    hashPart(hash, skill.name);
    for (const file of listSkillFiles(skill.dir)) {
      hashPart(hash, file.path);
      hashPart(hash, file.mode.toString(8));
      hashPart(hash, file.content);
    }
  }
  return hash.digest("hex");
}

/**
 * Where a LOCAL run keeps its Pi skill snapshots: one shared copy per digest on the runner's own
 * disk, never in the session cwd.
 *
 * The session cwd is a fresh geesefs mount, so a snapshot there made Pi read every skill from
 * cold object storage at startup: about 2 s for a 36-skill agent, against 0.03 s from local disk.
 * A digest names exact content, so sessions with the same skills can share one copy.
 */
export function localPiSkillSnapshotRoot(): string {
  return join(tmpdir(), "agenta-pi-skills");
}

/**
 * How long a local snapshot may go unused before a later publish removes it. Each run that uses a
 * snapshot touches it, so only skill sets no session has run for this long are removed.
 */
export const LOCAL_PI_SKILL_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Staging and replaced dirs are never in use after their own publish; keep them an hour. */
const LOCAL_PI_SKILL_STAGING_TTL_MS = 60 * 60 * 1000;
const SNAPSHOT_DIGEST_NAME = /^[a-f0-9]{64}$/;

/**
 * Resolve the immutable snapshot selected for this Pi run. A `local` run, whose cwd is a geesefs
 * mount on the runner, shares one copy per digest under `localPiSkillSnapshotRoot()`. Daytona and
 * `inprocess` keep it under the cwd: the Daytona sandbox has its own disk, and `inprocess`
 * publishes the snapshot from its cwd to the drive so its command sandbox can read it.
 */
export function resolvePiSkillSnapshot(
  plan: Pick<RunPlan, "isPi" | "driveOnRunner"> & {
    workspace: Pick<RunPlanWorkspace, "cwd" | "skillDirs">;
  },
): PiSkillSnapshot | undefined {
  if (!plan.isPi || plan.workspace.skillDirs.length === 0) return undefined;

  const skills = [...plan.workspace.skillDirs].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const digest = skillSetDigest(skills);
  const marker = `${JSON.stringify({
    version: 1,
    digest,
    skills: skills.map((skill) => skill.name),
  })}\n`;
  return {
    digest,
    dir: plan.driveOnRunner
      ? join(localPiSkillSnapshotRoot(), digest)
      : join(plan.workspace.cwd, "agents", "skills", digest),
    marker,
    skills,
  };
}

/** Tell Pi to load only the explicitly selected snapshot. */
export function configurePiSkillSnapshot(
  snapshot: PiSkillSnapshot | undefined,
  env: Record<string, string>,
): void {
  if (snapshot) env.PI_CODING_AGENT_SKILL_DIR = snapshot.dir;
}

/**
 * True when the shared snapshot holds exactly the expected skill set. Every session with the
 * same skills reads this copy, and the runner user can write to it, so the check covers the
 * content (by digest) and the entries Pi would discover, not only the completion marker.
 */
function isIntactLocalPiSkillSnapshot(snapshot: PiSkillSnapshot): boolean {
  try {
    const markerPath = join(snapshot.dir, PI_SKILL_SNAPSHOT_MARKER);
    if (readFileSync(markerPath, "utf-8") !== snapshot.marker) return false;
    const expected = [
      PI_SKILL_SNAPSHOT_MARKER,
      ...snapshot.skills.map((skill) => skill.name),
    ].sort();
    const actual = readdirSync(snapshot.dir).sort();
    if (expected.join("\0") !== actual.join("\0")) return false;
    const copied = snapshot.skills.map((skill) => ({
      name: skill.name,
      dir: join(snapshot.dir, skill.name),
    }));
    return skillSetDigest(copied) === snapshot.digest;
  } catch {
    return false;
  }
}

/** Mark the snapshot used now, for the sweep. A concurrent repair may have moved it away. */
function touchSnapshot(dir: string): void {
  const now = new Date();
  try {
    utimesSync(dir, now, now);
  } catch {
    // The next run checks the snapshot again.
  }
}

/** Create the shared root owner-only, and refuse one this user does not own (or a symlink). */
function ensureLocalPiSkillSnapshotRoot(root: string): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  const uid = process.getuid?.();
  if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) {
    throw new Error(
      `Pi skill snapshot root ${root} is not a directory owned by the runner user`,
    );
  }
  if ((stat.mode & 0o777) !== 0o700) chmodSync(root, 0o700);
}

/** Remove snapshots unused for the TTL, and leftover staging or replaced dirs. */
function sweepLocalPiSkillSnapshots(
  root: string,
  keep: string,
  log: Log,
): void {
  const now = Date.now();
  for (const name of readdirSync(root)) {
    if (name === keep) continue;
    const isSnapshot = SNAPSHOT_DIGEST_NAME.test(name);
    if (!isSnapshot && !name.startsWith(".")) continue;
    const path = join(root, name);
    try {
      const ttl = isSnapshot
        ? LOCAL_PI_SKILL_SNAPSHOT_TTL_MS
        : LOCAL_PI_SKILL_STAGING_TTL_MS;
      if (now - statSync(path).mtimeMs < ttl) continue;
      rmSync(path, { recursive: true, force: true });
      log(`pi skill snapshot removed path=${path}`);
    } catch (err) {
      log(`pi skill snapshot sweep skipped ${path}: ${(err as Error).message}`);
    }
  }
}

/**
 * Publish the shared local snapshot for this digest once, then reuse it.
 *
 * A hit is checked and touched, so the sweep sees when it was last used. A miss (or a copy that
 * no longer matches its digest) is built in a staging dir and published with an atomic rename,
 * so a concurrent publisher of the same digest either wins or finds the finished copy. A miss
 * also removes snapshots no run has used for `LOCAL_PI_SKILL_SNAPSHOT_TTL_MS`.
 */
export function materializeLocalPiSkillSnapshot(
  snapshot: PiSkillSnapshot,
  log: Log = () => {},
): void {
  // Check the root first, also on a hit: a root another user owns could change a copy after it
  // passed the content check.
  const root = dirname(snapshot.dir);
  ensureLocalPiSkillSnapshotRoot(root);
  if (isIntactLocalPiSkillSnapshot(snapshot)) {
    touchSnapshot(snapshot.dir);
    return;
  }
  if (existsSync(snapshot.dir)) {
    // Another session may have published this digest since the check above.
    if (isIntactLocalPiSkillSnapshot(snapshot)) {
      touchSnapshot(snapshot.dir);
      return;
    }
    // Move the damaged copy aside, never delete it here: a session that opened it still reads
    // its files. The sweep removes it after the staging TTL. A concurrent repair may have moved
    // it already.
    try {
      const replaced = join(root, `.${snapshot.digest}.replaced-${randomUUID()}`);
      renameSync(snapshot.dir, replaced);
      // The staging TTL counts from now, not from when the copy was made.
      touchSnapshot(replaced);
      log(`pi skill snapshot replaced path=${snapshot.dir}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  const staging = mkdtempSync(join(root, `.${snapshot.digest}.tmp-`));
  try {
    for (const skill of snapshot.skills) {
      cpSync(skill.dir, join(staging, skill.name), {
        recursive: true,
        dereference: true,
      });
    }
    writeFileSync(
      join(staging, PI_SKILL_SNAPSHOT_MARKER),
      snapshot.marker,
      "utf-8",
    );
    try {
      renameSync(staging, snapshot.dir);
    } catch (err) {
      if (!isIntactLocalPiSkillSnapshot(snapshot)) throw err;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  sweepLocalPiSkillSnapshots(root, snapshot.digest, log);
}

async function readDaytonaSnapshotMarker(
  sandbox: any,
  snapshot: PiSkillSnapshot,
): Promise<string | undefined> {
  try {
    const bytes = await sandbox.readFsFile({
      path: `${snapshot.dir}/${PI_SKILL_SNAPSHOT_MARKER}`,
    });
    return Buffer.from(bytes).toString("utf-8");
  } catch {
    return undefined;
  }
}

async function validateDaytonaPiSkillSnapshot(
  sandbox: any,
  snapshot: PiSkillSnapshot,
): Promise<boolean> {
  const marker = await readDaytonaSnapshotMarker(sandbox, snapshot);
  if (marker === undefined) return false;
  if (marker !== snapshot.marker) {
    throw new Error(
      `Pi skill snapshot ${snapshot.dir} exists without the expected completion marker`,
    );
  }
  return true;
}

/** Publish a Daytona snapshot through a unique staging dir and a non-overwriting move. */
export async function materializeDaytonaPiSkillSnapshot(
  sandbox: any,
  snapshot: PiSkillSnapshot,
): Promise<void> {
  if (await validateDaytonaPiSkillSnapshot(sandbox, snapshot)) return;

  const root = dirname(snapshot.dir);
  const staging = `${root}/.${snapshot.digest}.tmp-${randomUUID()}`;
  await sandbox.mkdirFs({ path: staging });
  try {
    for (const skill of snapshot.skills) {
      await uploadDirToSandbox(sandbox, skill.dir, `${staging}/${skill.name}`);
    }
    await sandbox.writeFsFile(
      { path: `${staging}/${PI_SKILL_SNAPSHOT_MARKER}` },
      snapshot.marker,
    );
    try {
      await sandbox.moveFs({
        from: staging,
        to: snapshot.dir,
        overwrite: false,
      });
    } catch (err) {
      if (!(await validateDaytonaPiSkillSnapshot(sandbox, snapshot))) throw err;
    }
  } finally {
    if (typeof sandbox.runProcess === "function") {
      await sandbox
        .runProcess({ command: "rm", args: ["-rf", "--", staging] })
        .catch(() => {});
    }
  }
}

// The bundled Agenta Pi extension (tracing + tools + permission gating). Built by
// `pnpm run build:extension` and baked into the image; installed into Pi's agent dir so Pi loads
// it on every run. Resolved lazily (a function, not a module-level const) so
// `SANDBOX_AGENT_EXTENSION_BUNDLE` is honored at call time — tests point it at a fixture, and it
// mirrors `toolMcpBundlePath()` in tool-mcp-assets.ts. The override selects code, so it is trusted
// deployment configuration, never run or request configuration.
export function extensionBundlePath(): string {
  return (
    process.env.SANDBOX_AGENT_EXTENSION_BUNDLE ??
    join(PKG_ROOT, "dist", "extensions", "agenta.js")
  );
}

/**
 * Thrown when the policy could gate a Pi built-in tool (`builtinGatingActive`) but the Agenta
 * permission extension could not be installed, so Pi would run its built-in tools with NO policy
 * enforcement. Fail closed: stop the run rather than run unprotected. Mirrors
 * `TOOL_MCP_UNAVAILABLE_MESSAGE` in tool-mcp-assets.ts — a named message the engine's own catch
 * turns into `{ ok: false, error }` and a visible error frame. Single line so `conciseError`
 * (which keeps only the first line) surfaces it verbatim.
 */
export const PI_PERMISSION_EXTENSION_UNAVAILABLE_MESSAGE =
  "The agent could not enforce its permission policy: the permission component failed to install, " +
  "so no built-in tool could be gated. The run was stopped so no tool ran outside your policy. " +
  "Ask your deployment operator to make the runner's Pi agent directory writable, or rebuild and " +
  "republish the runner image.";

/**
 * Thrown (via the engine's named-message pattern) when a run has a `models.json` plan but the file
 * could not be materialized. Fail closed: the selected model would not be registered, so the run
 * must stop rather than fall back to a default provider (design Decision 6). Single line so
 * `conciseError` surfaces it verbatim.
 */
export const PI_MODEL_CONFIG_WRITE_FAILED_MESSAGE =
  "The agent could not write its model configuration (models.json), so the selected model could " +
  "not be registered. The run was stopped rather than fall back to a " +
  "default provider. Ask your deployment operator to make the runner's Pi agent directory writable.";

/**
 * Thrown (via the engine's named-message pattern) when the run routes its model provider through
 * the extension's endpoint override (`model-provider-override.ts`) but the Agenta extension could
 * not be installed. Fail closed: without the extension the harness would silently call the
 * provider's DEFAULT endpoint with credentials resolved for the custom one. Single line so
 * `conciseError` surfaces it verbatim.
 */
export const PI_MODEL_OVERRIDE_EXTENSION_UNAVAILABLE_MESSAGE =
  "The agent could not apply its custom model endpoint: the Agenta extension failed to install, " +
  "so the provider override could not be registered. The run was stopped rather than call the " +
  "default endpoint. Ask your deployment operator to rebuild and republish the runner image.";

/**
 * Thrown (via the engine's named-message pattern) when a local subscription run's Pi agent dir —
 * the operator's mounted login — is not writable by the runner user. Pi persists its session
 * rollouts and OAuth refresh into that dir, so an unwritable mount makes the harness die at
 * startup with no output at all: the turn ends instantly and the UI shows nothing (the exact
 * "session looks stuck, user retries forever" failure). Fail closed with a visible error instead.
 * Single line so `conciseError` surfaces it verbatim.
 */
export const PI_AGENT_DIR_UNWRITABLE_MESSAGE =
  "The agent could not use the mounted Pi login directory: it is not writable by the runner's " +
  "user, so the harness cannot persist its session or refresh its login. The run was stopped. " +
  "Ask your deployment operator to make the mounted Pi agent directory writable by the runner's uid.";

/**
 * Thrown (via the engine's named-message pattern) when a local subscription run could not build
 * its per-run Pi prompt channel (`preparePiPromptChannel`). Fail closed: the only other place to
 * put a system prompt is the agent dir every session on that connection shares, so the run would
 * either take another session's instructions or hand its own to the next one. Single line so
 * `conciseError` surfaces it verbatim.
 */
export const PI_PROMPT_CHANNEL_UNAVAILABLE_MESSAGE =
  "The agent could not set up its own system-prompt files for this run, so it was stopped rather " +
  "than share them with the other sessions on this connection. Ask your deployment operator to " +
  "check that the runner's temporary directory is writable.";

/**
 * Write the Pi `models.json` into a local (throwaway) agent dir with mode `0600` via an atomic
 * temp-file-plus-rename. THROWS on failure so the caller can make materialization terminal — a
 * managed custom run must never fall through to a default provider (design Decision 6). The file
 * carries only the `$OPENAI_API_KEY` reference, never the key value.
 */
export function writePiModelsConfigLocal(
  agentDir: string,
  plan: PiModelsJsonPlan,
): void {
  const document = serializePiModelsJson(plan);
  const target = join(agentDir, PI_MODELS_JSON_FILENAME);
  const staging = join(
    agentDir,
    `.${PI_MODELS_JSON_FILENAME}.${randomUUID()}.tmp`,
  );
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(staging, document, { encoding: "utf-8", mode: 0o600 });
  try {
    renameSync(staging, target);
  } catch (err) {
    rmSync(staging, { force: true });
    throw err;
  }
}

/**
 * Thrown (via the engine's named-message pattern) when the run's tool specs could not be
 * delivered to the harness. Fail loud rather than start a run whose tools the model never sees —
 * the silent-tool-drop failure (F-042) is indistinguishable from a model that chose not to call
 * them. Mirrors `TOOL_MCP_UNAVAILABLE_MESSAGE` for the non-Pi shim. Single line so
 * `conciseError` surfaces it verbatim.
 */
export const PI_TOOL_SPECS_UNAVAILABLE_MESSAGE =
  "The agent could not deliver its tool definitions to the harness, so none of its tools would " +
  "have been available to the model. The run was stopped rather than run without them. Ask your " +
  "deployment operator to check that the runner can write its relay directory.";

/**
 * The file the run's advertised tool specs ride to the Pi extension.
 *
 * A FILE, NEVER AN ENV VALUE. Linux caps a single argv/env string at `MAX_ARG_STRLEN`
 * (131,072 bytes) and fails the whole `execve` with `E2BIG` when one exceeds it. Tool JSON
 * Schemas are unbounded, so no size threshold is safe: a session with 44 hydrated Composio
 * tools serialized to ~250 KB and every run died with "spawn E2BIG" before the harness
 * started. The non-Pi stdio shim already rides a file for the same reason — see
 * `PUBLIC_SPECS_FILE_ENV` in `tools/tool-mcp-env.ts`, whose name this reuses.
 *
 * A SIBLING of the relay dir, like the OTLP auth file, because `prepareWorkspace` clears and
 * recreates the relay dir itself on every turn. It is keyed on the conversation (the relay dir
 * is) and rewritten per run. On the runner host it is owner-only and goes with the relay dir at
 * teardown (`environment.ts`).
 */
export function piToolSpecsFilePath(relayDir: string): string {
  return `${relayDir}.tool-specs.json`;
}

/** The run's advertised specs plus the path the extension reads them from. */
export interface PiToolSpecsDelivery {
  /** A runner host path on local; the deterministic in-sandbox path on Daytona. */
  path: string;
  /** The serialized `AdvertisedToolSpec` array — the exact bytes written to `path`. */
  contents: string;
  specs: AdvertisedToolSpec[];
}

/**
 * The tool specs this Pi run advertises, or `undefined` when there is nothing to advertise (no
 * tools, or no relay dir to relay their execution back through). Takes the resolved specs so
 * both sides derive from one source: the env builder from `request.customTools`, the Daytona
 * upload from `plan.tools.toolSpecs` (the same array).
 */
export function resolvePiToolSpecsDelivery(
  toolSpecs: ResolvedToolSpec[],
  relayDir: string | undefined,
): PiToolSpecsDelivery | undefined {
  const specs = advertisedToolSpecs(toolSpecs);
  if (specs.length === 0 || !relayDir) return undefined;
  return {
    path: piToolSpecsFilePath(relayDir),
    contents: JSON.stringify(specs),
    specs,
  };
}

/**
 * Write the specs file for a LOCAL Pi run. THROWS the named message on failure: without the file
 * the extension registers no tools, and a run whose tools silently vanished is worse than one
 * that stops with a reason.
 */
export function writePiToolSpecsFileLocal(
  delivery: PiToolSpecsDelivery,
  log: Log = () => {},
): void {
  try {
    mkdirSync(dirname(delivery.path), { recursive: true });
    writeFileSync(delivery.path, delivery.contents, {
      encoding: "utf-8",
      mode: 0o600,
    });
    // `mode` applies only to a new file; one an older runner left behind keeps its own.
    chmodSync(delivery.path, 0o600);
  } catch (err) {
    log(`pi tool specs write failed: ${(err as Error).message}`);
    throw new Error(PI_TOOL_SPECS_UNAVAILABLE_MESSAGE);
  }
  log(
    `pi tool specs written path=${delivery.path} tools=${delivery.specs.length} ` +
      `bytes=${Buffer.byteLength(delivery.contents, "utf-8")}`,
  );
}

/**
 * Upload the specs file into a Daytona sandbox: the runner's filesystem is not the sandbox's, and
 * the sandbox env map is fixed at creation, so the env var names a deterministic in-sandbox path
 * that this fills in before the session starts. THROWS the named message on failure, for the same
 * reason the local write does.
 */
export async function uploadPiToolSpecsToSandbox(
  sandbox: any,
  delivery: PiToolSpecsDelivery,
  log: Log = () => {},
): Promise<void> {
  try {
    await sandbox.mkdirFs({ path: dirname(delivery.path) });
    await sandbox.writeFsFile({ path: delivery.path }, delivery.contents);
  } catch (err) {
    log(`pi tool specs upload failed: ${(err as Error).message}`);
    throw new Error(PI_TOOL_SPECS_UNAVAILABLE_MESSAGE);
  }
  log(
    `pi tool specs uploaded path=${delivery.path} tools=${delivery.specs.length} ` +
      `bytes=${Buffer.byteLength(delivery.contents, "utf-8")}`,
  );
}

/**
 * Env the Agenta Pi extension reads. Per-turn trace context, capture policy, and redaction values
 * ride the stable read-once control file; the endpoint and authorization stay in the runner.
 */
export function buildPiExtensionEnv(
  request: AgentRunRequest,
  opts: {
    relayDir?: string;
    usageOutPath?: string;
    telemetryControlPath?: string;
    builtinGatingActive?: boolean;
  } = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  if (opts.telemetryControlPath)
    env[PI_TRACE_CONTROL_ENV] = opts.telemetryControlPath;

  // Point Pi's built-in provider at the resolved custom base URL via the Agenta extension
  // (`model-provider-override.ts`). Skipped when the managed OpenAI-compatible custom path
  // already routes this run through its own `models.json` provider (`pi-model-config.ts`) —
  // two competing registrations for the same run would race for the provider. A gateway-routed
  // non-custom connection goes through the same override, which is how Pi receives the gateway
  // credential header. A route to the provider's own host gets no override: Pi's built-in bases
  // already reach it, and one override cannot serve a provider whose models use different APIs.
  const modelBaseUrl = request.modelConnection?.endpoint?.baseUrl;
  const gatewayHeaders = materializeGatewayHeaders(request);
  const isGatewayRoute = Object.keys(gatewayHeaders).length > 0;
  const provider = piProviderId(request.modelConnection?.provider);
  if (
    modelBaseUrl !== undefined &&
    !isPiModelConfigApplicable(request) &&
    (isGatewayRoute || !piBuiltinServesBaseUrl(provider, modelBaseUrl))
  ) {
    env[PI_MODEL_PROVIDER_OVERRIDE_ENV] = encodePiModelProviderOverride({
      provider,
      baseUrl: piProviderBaseUrl(provider, modelBaseUrl),
      ...(isGatewayRoute ? { headers: gatewayHeaders } : {}),
      // credentialMode "none" leaves no real key anywhere; without SOME apiKey Pi may treat the
      // model as unavailable for selection (see PiModelProviderOverride.apiKey).
      ...(isGatewayRoute ? { apiKey: GATEWAY_PLACEHOLDER_API_KEY } : {}),
    });
  }

  // The specs themselves ride a file whose PATH is all env carries: one env string holding every
  // hydrated tool spec overflows Linux's per-string execve limit and kills the spawn with E2BIG.
  // See `piToolSpecsFilePath`. The runner writes that file locally, or uploads it on Daytona.
  const toolSpecs = resolvePiToolSpecsDelivery(
    (request.customTools as ResolvedToolSpec[]) ?? [],
    opts.relayDir,
  );
  if (toolSpecs && opts.relayDir) {
    env[PUBLIC_SPECS_FILE_ENV] = toolSpecs.path;
    env.AGENTA_AGENT_TOOLS_RELAY_DIR = opts.relayDir;
    // Hop-1 response-watch kill switch (event-driven-tool-relay plan, decision 7): the
    // in-sandbox writer defaults it to true, so it is only forwarded — verbatim — when
    // the operator set it on the runner.
    const responseWatch =
      process.env.AGENTA_AGENT_TOOLS_RELAY_RESPONSE_WATCH_ENABLED;
    if (responseWatch !== undefined)
      env.AGENTA_AGENT_TOOLS_RELAY_RESPONSE_WATCH_ENABLED = responseWatch;
  }
  const mcpServers = piGatewayMcpServersFromWire(request.mcpServers);
  if (mcpServers.length > 0) {
    Object.assign(env, gatewayApiBases());
    env[PI_GATEWAY_MCP_SERVERS_ENV] = serializePiGatewayMcpConfig(mcpServers);
  }
  // Pi's own shell tool runs in the sandbox, where the runner cannot stop it; the extension gives
  // every call this timeout instead, so a command that runs too long is stopped by Pi and the
  // model is told so, rather than the per-tool-call watchdog ending the whole turn.
  env[PI_COMMAND_TIMEOUT_ENV] = String(commandTimeoutSeconds(undefined));
  // Only reached for a Pi run (environment-setup gates on `plan.isPi`), and every Pi run
  // activates all seven builtins.
  env.AGENTA_AGENT_BUILTIN_ACTIVATION = "1";
  // Builtin gating needs no relay dir: the gate rides the extension's `ctx.ui.confirm`
  // dialog onto the ACP permission plane (Pi approval parking), not the file relay.
  if (opts.builtinGatingActive) env.AGENTA_AGENT_BUILTIN_GATING = "1";
  if (opts.usageOutPath)
    env.AGENTA_AGENT_USAGE_CAPTURE_PATH = opts.usageOutPath;
  return env;
}

/**
 * Install the extension bundle into a local Pi agent dir's extensions/. Reports whether the
 * install succeeded so the caller can fail closed when the policy needs it (a missing bundle or
 * an unwritable dir returns false rather than silently proceeding with no enforcement).
 */
export function installPiExtensionLocal(
  agentDir: string,
  log: Log = () => {},
): boolean {
  const bundle = extensionBundlePath();
  if (!existsSync(bundle)) {
    log(`pi extension bundle missing at ${bundle} (run build:extension)`);
    return false;
  }
  try {
    const dir = join(agentDir, "extensions");
    mkdirSync(dir, { recursive: true });
    copyFileSync(bundle, join(dir, "agenta.js"));
    return true;
  } catch (err) {
    log(`pi extension install skipped: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Pi reads `SYSTEM.md` and `APPEND_SYSTEM.md` from whichever directory it is given. Call this on
 * a directory ONE session owns: a throwaway per-run agent dir, or the per-run prompt dir
 * `preparePiPromptChannel` created. A directory shared by two sessions leaks one session's
 * prompt into the other.
 */
export function writeSystemPromptLocal(
  agentDir: string,
  systemPrompt: string | undefined,
  appendSystemPrompt: string | undefined,
  log: Log = () => {},
): void {
  try {
    mkdirSync(agentDir, { recursive: true });
    if (systemPrompt)
      writeFileSync(join(agentDir, "SYSTEM.md"), systemPrompt, "utf-8");
    if (appendSystemPrompt) {
      writeFileSync(
        join(agentDir, "APPEND_SYSTEM.md"),
        appendSystemPrompt,
        "utf-8",
      );
    }
  } catch (err) {
    log(`system prompt write skipped: ${(err as Error).message}`);
  }
}

/** The two names Pi discovers in its agent dir. */
const PI_PROMPT_FILES = ["SYSTEM.md", "APPEND_SYSTEM.md"] as const;

/**
 * Clear the prompt files out of a per-connection agent dir the RUNNER owns.
 *
 * Nothing writes them there any more, and the wrapper's empty flags already stop Pi reading them,
 * so this is the second lock on the same door: it clears what an earlier runner build left behind
 * and keeps the dir honest for anyone reading it. Best effort — the wrapper is the guarantee.
 *
 * Only for the runner-owned dir. An operator's own mounted agent dir may hold a `SYSTEM.md` that
 * the operator put there on purpose, and deleting someone's configuration is not this function's
 * business; the empty flags neutralize it without touching it.
 */
function clearSharedPiPrompts(agentDir: string, log: Log = () => {}): void {
  for (const name of PI_PROMPT_FILES) {
    try {
      rmSync(join(agentDir, name), { force: true });
    } catch (err) {
      log(`stale pi prompt not removed: ${(err as Error).message}`);
    }
  }
}

/**
 * The per-run dir that carries this run's Pi prompts, and the `pi` wrapper that delivers them.
 *
 * A hosted subscription run's agent dir belongs to the CONNECTION, not to the session, because
 * Pi's `auth.json` and the lock that serializes its OAuth refresh both live there and both must
 * be shared. Prompt files written into that dir are read by every other session on the same
 * connection, and two sessions that start at once race on them. Pi has no per-session prompt
 * file, but it does take `--system-prompt` and `--append-system-prompt`, and those suppress the
 * agent-dir discovery. pi-acp spawns `pi` with a fixed argument list, so the flags ride a small
 * wrapper that `PI_ACP_PI_COMMAND` points at. The wrapper is per run, so the prompts are per run.
 *
 * BOTH FLAGS ARE ALWAYS PASSED, empty when this run has no such prompt. An omitted flag is not
 * neutral: pinned 0.80.6 resolves `systemPromptSource ?? discoverSystemPromptFile()`, so with no
 * flag Pi falls back to the shared dir and reads whatever another writer left there. An empty
 * value is not nullish, so the discovery is skipped, and `resolvePromptInput("")` then returns
 * undefined, which is exactly the no-prompt case. An empty FILE would not do: the loader reads it
 * and hands Pi an empty prompt instead of its default.
 *
 * The wrapper tests each file rather than baking the choice in: the agent-mount guidance rewrites
 * the prompts after the wrapper exists and can add an append prompt that was not there before.
 *
 * `undefined` means the channel could not be built. The caller treats that as terminal: the only
 * fallback is the shared agent dir, which is the leak this exists to close, and a run that
 * silently drops its system prompt answers with the wrong persona.
 */
export function preparePiPromptChannel(
  env: Record<string, string>,
  log: Log = () => {},
): string | undefined {
  const piCommand = env.PI_ACP_PI_COMMAND;
  if (!piCommand) {
    log("pi prompt channel: the daemon environment names no pi command");
    return undefined;
  }
  try {
    const dir = mkdtempSync(join(tmpdir(), "agenta-pi-prompt-"));
    const wrapper = join(dir, "pi");
    const flags = [
      ["SYSTEM.md", "--system-prompt"],
      ["APPEND_SYSTEM.md", "--append-system-prompt"],
    ] as const;
    const lines = [
      "#!/bin/sh",
      "# Agenta: deliver this run's Pi prompts as arguments, never through the shared agent dir.",
      "# The empty branches are load-bearing: they stop Pi discovering a prompt file in that dir.",
      ...flags.flatMap(([file, flag]) => {
        const path = shellQuote(join(dir, file));
        return [
          `if [ -f ${path} ]; then`,
          `  set -- ${flag} ${path} "$@"`,
          "else",
          `  set -- ${flag} '' "$@"`,
          "fi",
        ];
      }),
      `exec ${shellQuote(piCommand)} "$@"`,
      "",
    ];
    writeFileSync(wrapper, lines.join("\n"), { mode: 0o700 });
    env.PI_ACP_PI_COMMAND = wrapper;
    return dir;
  } catch (err) {
    log(`pi prompt channel write failed: ${(err as Error).message}`);
    return undefined;
  }
}

/**
 * Upload the system/append-system prompts into a Daytona sandbox's Pi agent dir.
 *
 * A prompt the run does not have is REMOVED, not left alone. A subscription sandbox's agent dir
 * is keyed by connection and survives a warm reuse, so a leftover `SYSTEM.md` would otherwise be
 * loaded by the next session on that connection. One sandbox serves one session at a time, so
 * there is no race here and no need for the local wrapper.
 */
export async function uploadSystemPromptToSandbox(
  sandbox: any,
  agentDir: string,
  systemPrompt: string | undefined,
  appendSystemPrompt: string | undefined,
  log: Log = () => {},
): Promise<void> {
  const contents: Record<string, string | undefined> = {
    "SYSTEM.md": systemPrompt,
    "APPEND_SYSTEM.md": appendSystemPrompt,
  };
  try {
    await sandbox.mkdirFs({ path: agentDir });
    const stale: string[] = [];
    for (const name of PI_PROMPT_FILES) {
      const content = contents[name];
      if (content) {
        await sandbox.writeFsFile({ path: `${agentDir}/${name}` }, content);
      } else {
        stale.push(`${agentDir}/${name}`);
      }
    }
    if (stale.length > 0 && typeof sandbox.runProcess === "function") {
      await sandbox.runProcess({
        command: "sh",
        args: ["-lc", `rm -f ${stale.map(shellQuote).join(" ")}`],
        timeoutMs: 15_000,
      });
    }
  } catch (err) {
    log(`system prompt upload skipped: ${(err as Error).message}`);
  }
}

/**
 * Upload the extension bundle into a Daytona sandbox's Pi extensions dir. Reports whether the
 * upload succeeded so the caller can fail closed when the policy needs enforcement (a missing
 * bundle or a failed upload returns false rather than silently proceeding with no enforcement).
 */
export async function uploadPiExtensionToSandbox(
  sandbox: any,
  agentDir: string,
  log: Log = () => {},
): Promise<boolean> {
  const bundle = extensionBundlePath();
  if (!existsSync(bundle)) {
    log(`pi extension bundle missing at ${bundle} (run build:extension)`);
    return false;
  }
  try {
    const dir = `${agentDir}/extensions`;
    await sandbox.mkdirFs({ path: dir });
    await sandbox.writeFsFile(
      { path: `${dir}/agenta.js` },
      readFileSync(bundle, "utf-8"),
    );
    return true;
  } catch (err) {
    log(`pi extension upload skipped: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Pi's retry setting for a run that reaches its model through the Agenta LLM gateway. The gateway
 * already retries the provider's 408, 409, 429 and 5xx answers, so Pi keeps one retry, for a
 * dropped connection to the gateway, instead of its default three on top of the gateway's. A run
 * that goes straight to a provider keeps Pi's default: there Pi is the only layer that retries.
 */
export const GATEWAY_PI_RETRY = { maxRetries: 1 };
const PI_SETTINGS_FILENAME = "settings.json";

/**
 * A Pi `settings.json` with the runner's settings merged over whatever the file already holds.
 * `quietStartup` stops pi-acp from building its startup banner, which runs `pi --version` before
 * it answers `session/new`. The runner strips that banner anyway (`isBannerLine` in
 * tracing/otel.ts). A run through the gateway also gets `GATEWAY_PI_RETRY`.
 */
export function withRunnerPiSettings(
  existing: string | undefined,
  throughGateway: boolean | undefined,
): string {
  let settings: Record<string, unknown> = {};
  try {
    const parsed: unknown = existing ? JSON.parse(existing) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      settings = parsed as Record<string, unknown>;
  } catch {
    // An unreadable file configures nothing Pi could use; the runner's settings replace it.
  }
  settings = { ...settings, quietStartup: true };
  if (throughGateway) {
    const retry =
      settings.retry && typeof settings.retry === "object"
        ? settings.retry
        : {};
    settings.retry = { ...retry, ...GATEWAY_PI_RETRY };
  }
  return JSON.stringify(settings, null, 2);
}

/**
 * Best-effort, like the Daytona upload below: a run whose write failed keeps Pi's default retries
 * and pi-acp's banner, which is how every run behaved before, so it is not stopped for it.
 */
function writeRunnerPiSettingsLocal(
  agentDir: string,
  throughGateway: boolean | undefined,
  log: Log,
): void {
  const file = join(agentDir, PI_SETTINGS_FILENAME);
  try {
    const existing = existsSync(file) ? readFileSync(file, "utf-8") : undefined;
    writeFileSync(file, withRunnerPiSettings(existing, throughGateway));
  } catch (err) {
    log(`pi settings.json write skipped: ${(err as Error).message}`);
  }
}

/** Merge the runner's settings into the `settings.json` of a Daytona sandbox's Pi agent dir. */
export async function uploadRunnerPiSettingsToSandbox(
  sandbox: any,
  agentDir: string,
  throughGateway: boolean | undefined,
  log: Log = () => {},
): Promise<void> {
  const path = `${agentDir}/${PI_SETTINGS_FILENAME}`;
  let existing: string | undefined;
  try {
    existing = sandboxFileText(await sandbox.readFsFile({ path }));
  } catch {
    // No settings file yet.
  }
  try {
    // The extension upload before this one created the agent dir.
    await sandbox.writeFsFile(
      { path },
      withRunnerPiSettings(existing, throughGateway),
    );
  } catch (err) {
    log(`pi settings.json upload skipped: ${(err as Error).message}`);
  }
}

export interface PreparedLocalAgentDir {
  /** The throwaway per-run agent dir the runtime user owns (under the system temp path). */
  dir: string;
  /** False when the Agenta permission extension could not be installed into it. */
  extensionInstalled: boolean;
}

/**
 * Seed a throwaway local Pi agent dir from `sourceAgentDir` and install the Agenta extension
 * into it. The temp dir lives under the system temp path, which the runtime user owns, so the
 * install never depends on the operator-configured `PI_CODING_AGENT_DIR` being writable. Reports
 * whether the extension install succeeded.
 *
 * `seedCredentials` (default true) controls whether the operator's `auth.json` is copied in. A
 * managed OpenAI-compatible custom run sets it FALSE: that run authenticates purely from the
 * vault-resolved `$OPENAI_API_KEY` plus its `models.json`, so the operator's personal Pi login
 * must not leak into it (a copied `auth.json` could let Pi fall back to the operator's own
 * provider). The non-credential `settings.json` is always carried.
 */
export function prepareLocalAgentDir(
  sourceAgentDir: string,
  log: Log = () => {},
  opts: { seedCredentials?: boolean } = {},
): PreparedLocalAgentDir {
  const seedCredentials = opts.seedCredentials ?? true;
  const dir = mkdtempSync(join(tmpdir(), "agenta-pi-agentdir-"));
  const seedFiles = seedCredentials
    ? ["auth.json", "settings.json"]
    : ["settings.json"];
  for (const name of seedFiles) {
    const src = join(sourceAgentDir, name);
    try {
      if (existsSync(src)) copyFileSync(src, join(dir, name));
    } catch (err) {
      log(`agent-dir seed skipped for ${name}: ${(err as Error).message}`);
    }
  }
  const extensionInstalled = installPiExtensionLocal(dir, log);
  return { dir, extensionInstalled };
}

export interface PrepareLocalPiAssetsInput {
  plan: Pick<RunPlan, "isPi" | "isDaytona"> & {
    credentials: Pick<
      RunPlanCredentials,
      "credentialMode" | "subscriptionHome" | "throughGateway"
    >;
    workspace: Pick<RunPlanWorkspace, "skillDirs" | "sourcePiAgentDir">;
    prompt: Pick<
      RunPlanPrompt,
      "hasSystemPrompt" | "systemPrompt" | "appendSystemPrompt"
    >;
  };
  env: Record<string, string>;
  /**
   * The run's Pi `models.json` plan, when it has one. The isolated per-run agent dir receives the
   * file.
   *
   * A CUSTOM-PROVIDER plan additionally suppresses seeding the operator's personal `auth.json`:
   * that run authenticates purely from the vault key referenced by `$OPENAI_API_KEY`, and a copied
   * login could let Pi fall back to the operator's own provider. A REGISTRATION plan is the
   * opposite case — it merges a model into a provider Pi already has, which authenticates exactly
   * like that provider's catalog models do, so credential seeding is left untouched.
   */
  piModelConfig?: PiModelsJsonPlan;
  log?: Log;
}

export interface PrepareLocalPiAssetsResult {
  /**
   * The THROWAWAY per-run dir when one was created — `undefined` means "nothing here for the caller
   * to delete" (the caller `rmSync`s `dir` at teardown, so the operator's own login must never be
   * returned).
   */
  dir: string | undefined;
  /**
   * The throwaway per-run dir holding this run's Pi prompt files, for a `runtime_provided` run
   * whose agent dir is shared with other sessions. The caller `rmSync`s it at teardown.
   *
   * Undefined on every other run, whose prompts already live in a per-run agent dir, and on a
   * `runtime_provided` run whose channel could not be built — the caller fails THAT run closed
   * (see `preparePiPromptChannel`), which is why the two cases are told apart by the run shape
   * and not by this field alone.
   */
  promptDir: string | undefined;
  /**
   * False when the Agenta permission extension could not be installed for this run. The caller
   * fails the run closed when the policy could gate a Pi built-in tool (`builtinGatingActive`).
   */
  extensionInstalled: boolean;
  /**
   * False only when a model-config plan was present but its `models.json` could not be written;
   * true when there was nothing to write or the write succeeded. The caller fails the run closed
   * when this is false (materialization is terminal — design Decision 6).
   */
  modelConfigWritten: boolean;
  /**
   * False only for a subscription run whose operator-mounted agent dir failed the write probe. Pi
   * persists session rollouts and its OAuth refresh into that dir, so an unwritable mount makes
   * the harness die at startup with zero output; the caller fails the run closed with
   * `PI_AGENT_DIR_UNWRITABLE_MESSAGE` instead. Always true for the per-run-dir paths (the dir is
   * created by the runtime user) and for non-local-Pi runs.
   */
  agentDirWritable: boolean;
}

/**
 * Probe whether the runner user can write to both Pi state targets: the agent-dir root for login
 * refreshes and extension assets, plus `sessions/` for transcript rollouts. A partially writable
 * mount is still unusable, and Pi fails on EACCES with an instant silent exit.
 */
export function probePiAgentDirWritable(
  agentDir: string,
  log: Log = () => {},
): boolean {
  const sessionsDir = join(agentDir, "sessions");
  const probes = [
    join(agentDir, `.agenta-write-probe-${randomUUID()}`),
    join(sessionsDir, `.agenta-write-probe-${randomUUID()}`),
  ];
  try {
    mkdirSync(sessionsDir, { recursive: true });
    for (const probe of probes) {
      writeFileSync(probe, "", "utf-8");
      rmSync(probe, { force: true });
    }
    return true;
  } catch (err) {
    for (const probe of probes) {
      try {
        rmSync(probe, { force: true });
      } catch {
        // the probe file was never created; nothing to clean up
      }
    }
    log(`pi agent dir write probe failed: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Prepare local Pi's agent dir assets and report the throwaway dir plus whether the permission
 * extension installed.
 *
 * Two shapes:
 *
 * - Subscription (`runtime_provided`): the harness runs directly out of the operator's read-write
 *   mounted login, exactly like a normal local Pi install. Pi refreshes its OAuth token mid-run and
 *   writes the new one back into its agent dir; a per-run copy would throw that refresh away, so
 *   once the provider rotated the refresh token the next run would fail and the operator would have
 *   to log in by hand. Returns `dir: undefined` so teardown cannot delete the mount. The extension
 *   still installs into the mount; a non-writable mount reports `extensionInstalled: false`.
 * - Managed / none: no credential to preserve, so every run (plain, or with skills / a system
 *   prompt) gets an isolated per-run copy under the system temp path the runtime user owns, and the
 *   extension installs there. This removes the fail-open that shipped when the configured
 *   `PI_CODING_AGENT_DIR` (e.g. `/pi-agent` on the published image) was not writable by the runtime
 *   user: the install no longer depends on that directory being writable.
 *
 * Tradeoff (interface.md section 6): concurrent local subscription runs share the one agent dir,
 * the same way two local `pi` sessions do. That sharing is correct for the login and its lock, and
 * wrong for the system prompts, so the subscription path delivers those through the per-run
 * channel `preparePiPromptChannel` builds instead of through the shared dir.
 */
export function prepareLocalPiAssets({
  plan,
  env,
  piModelConfig,
  log = () => {},
}: PrepareLocalPiAssetsInput): PrepareLocalPiAssetsResult {
  // Not a local Pi run: nothing to install here, so enforcement is not this path's concern.
  if (!plan.isPi || plan.isDaytona)
    return {
      dir: undefined,
      promptDir: undefined,
      extensionInstalled: true,
      modelConfigWritten: true,
      agentDirWritable: true,
    };

  // Two subscription shapes reach here. A HOSTED connection brings its own per-connection agent
  // dir (`subscriptionHome`), owned by the runner and holding only this connection's login. An
  // OPERATOR-mount run has none, and `sourcePiAgentDir` IS the operator's mount — buildRunPlan
  // already rejected that shape when PI_CODING_AGENT_DIR was unset.
  if (plan.credentials.credentialMode === "runtime_provided") {
    const subscriptionHome = plan.credentials.subscriptionHome;
    const agentDir = subscriptionHome ?? plan.workspace.sourcePiAgentDir;
    // Pi's own mode for an agent dir holding a login. Created here, before the probe, because the
    // probe and the extension install both write into it.
    if (subscriptionHome) {
      mkdirSync(subscriptionHome, { recursive: true, mode: 0o700 });
      clearSharedPiPrompts(subscriptionHome, log);
    }
    // A custom-provider plan cannot reach here (it requires credentialMode "env"). A model
    // REGISTRATION plan can, and it is deliberately dropped: this dir is the operator's own Pi
    // login, shared by every subscription run and rewritten by Pi's own OAuth refresh, so a
    // per-run models.json would outlive the run that wanted it and change which models every
    // later session sees. Pi reads models.json only from its agent dir — there is no
    // session-scoped model config to write instead — so a subscription run keeps Pi's built-in
    // registry, and a hand-entered model id fails loudly at model selection as it does today.
    if (piModelConfig) {
      log(
        `pi models.json skipped on the operator's mounted agent dir (subscription run): ` +
          describePiModelsJsonPlan(piModelConfig),
      );
    }
    const agentDirWritable = probePiAgentDirWritable(agentDir, log);
    const extensionInstalled = installPiExtensionLocal(agentDir, log);
    // The prompts go to this run's own dir, never to the shared agent dir. The channel is built
    // even when the run has no prompt: with nothing written there, Pi's own default stands, and
    // the flags a wrapper without prompt files adds are none.
    const promptDir = preparePiPromptChannel(env, log);
    if (promptDir && plan.prompt.hasSystemPrompt) {
      writeSystemPromptLocal(
        promptDir,
        plan.prompt.systemPrompt,
        plan.prompt.appendSystemPrompt,
        log,
      );
    }
    env.PI_CODING_AGENT_DIR = agentDir;
    // `dir` is deliberately NOT the agent dir: that is a real login, not a temp dir, and the
    // caller deletes whatever `dir` names.
    return {
      dir: undefined,
      promptDir,
      extensionInstalled,
      modelConfigWritten: true,
      agentDirWritable,
    };
  }

  // Managed / none: always route through a throwaway per-run dir the runtime user owns, so the
  // extension install never depends on the configured PI_CODING_AGENT_DIR being writable, and any
  // models.json is scoped to this run alone. A managed OpenAI-compatible custom run (a
  // custom-provider plan) additionally does NOT receive the operator's personal auth.json.
  const { dir: runAgentDir, extensionInstalled } = prepareLocalAgentDir(
    plan.workspace.sourcePiAgentDir,
    log,
    {
      seedCredentials: !(
        piModelConfig && !isPiModelRegistrationPlan(piModelConfig)
      ),
    },
  );
  if (plan.prompt.hasSystemPrompt) {
    writeSystemPromptLocal(
      runAgentDir,
      plan.prompt.systemPrompt,
      plan.prompt.appendSystemPrompt,
      log,
    );
  }
  writeRunnerPiSettingsLocal(runAgentDir, plan.credentials.throughGateway, log);
  let modelConfigWritten = true;
  if (piModelConfig) {
    try {
      writePiModelsConfigLocal(runAgentDir, piModelConfig);
      log(`pi models.json written ${describePiModelsJsonPlan(piModelConfig)}`);
    } catch (err) {
      // Terminal: the caller stops the run rather than fall back to a default provider.
      modelConfigWritten = false;
      log(`pi models.json write failed: ${(err as Error).message}`);
    }
  }
  env.PI_CODING_AGENT_DIR = runAgentDir;
  return {
    dir: runAgentDir,
    promptDir: undefined,
    extensionInstalled,
    modelConfigWritten,
    agentDirWritable: true,
  };
}

/** Upload materialized skill dirs into a Daytona sandbox's Pi `skills/` user scope. */
export async function uploadSkillsToSandbox(
  sandbox: any,
  agentDir: string,
  skillDirs: MaterializedSkill[],
  log: Log = () => {},
): Promise<void> {
  for (const skill of skillDirs) {
    try {
      await uploadDirToSandbox(
        sandbox,
        skill.dir,
        `${agentDir}/skills/${skill.name}`,
      );
    } catch (err) {
      log(`skill upload skipped for ${skill.name}: ${(err as Error).message}`);
    }
  }
}

/** Requests in flight at once for one uploaded tree (each one is a daemon round trip). */
const UPLOAD_CONCURRENCY = 8;

/**
 * Upload a host directory tree into a sandbox path via the FS API: the deepest folders first (the
 * daemon's mkdir makes the parents), then the files, `UPLOAD_CONCURRENCY` requests at a time.
 */
export async function uploadDirToSandbox(
  sandbox: any,
  srcDir: string,
  destDir: string,
): Promise<void> {
  const leaves: string[] = [];
  const files: Array<{ src: string; dest: string }> = [];
  const walk = (src: string, dest: string): void => {
    let hasSubdir = false;
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const srcPath = join(src, entry.name);
      const destPath = `${dest}/${entry.name}`;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = statSync(srcPath);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        hasSubdir = true;
        walk(srcPath, destPath);
      } else if (isFile) files.push({ src: srcPath, dest: destPath });
    }
    if (!hasSubdir) leaves.push(dest);
  };
  walk(srcDir, destDir);
  await runPooled(leaves, (path) => sandbox.mkdirFs({ path }));
  await runPooled(files, ({ src, dest }) =>
    sandbox.writeFsFile({ path: dest }, readFileSync(src, "utf-8")),
  );
}

/**
 * Run `work` over `items`, at most `UPLOAD_CONCURRENCY` at a time. After the first failure no new
 * item starts; the call waits for the ones in flight and then rejects with that failure.
 */
async function runPooled<T>(
  items: T[],
  work: (item: T) => Promise<unknown>,
): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    while (!failure && next < items.length) {
      const item = items[next++]!;
      try {
        await work(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(UPLOAD_CONCURRENCY, items.length) }, worker),
  );
  if (failure) throw failure.error;
}
