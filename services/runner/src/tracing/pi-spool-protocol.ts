/** Bundle-safe protocol shared by the Pi extension and the runner-side spool consumer. */

export const PI_TRACE_CONTROL_VERSION = 2 as const;
export const PI_TRACE_CONTROL_FILE = "current.control.json";
export const PI_TRACE_CONTROL_ENV = "AGENTA_AGENT_TELEMETRY_CONTROL_PATH";
export const PI_TRACE_MAX_CONTROL_BYTES = 256 * 1024;
export const PI_TRACE_MAX_BATCH_BYTES = 8 * 1024 * 1024;
/** Pi splits a turn's trace into requests within `OTLP_MAX_REQUEST_BYTES` (5 MB), one file each.
 *  The runner that reads the spool uploads this same Pi extension, so both sides share this cap.
 *  Normal chunks hold about 80 MB per turn; the reader may keep up to 16 x 8 MB in memory. */
export const PI_TRACE_MAX_FILES = 16;
export const PI_TRACE_FILE_SUFFIX = ".otlp.pb";
/** Pi writes this empty marker after the turn's last batch, so the runner can stop waiting. */
export const PI_TRACE_DONE_SUFFIX = ".done";

const CHANNEL_ID_RE = /^[0-9a-f]{32}$/;

export interface PiTurnTraceControl {
  version: typeof PI_TRACE_CONTROL_VERSION;
  channelId: string;
  /** The session turn, written as `ag.turn.id` on every Pi span. */
  sessionTurnId?: string;
  sessionId?: string;
  propagation?: {
    traceparent?: string;
    baggage?: string;
  };
  capture: {
    content: boolean;
  };
  skills: string[];
  /** "name: reason" per skill that did not materialize (may be empty). */
  skillsDropped: string[];
  redaction: {
    knownValues: string[];
  };
  /** True when a custom model connection serves the turn; Pi marks its model spans. */
  customConnection?: boolean;
  /** The model id the runner set on Pi, and whether it is another model than the run asked for. */
  selectedModel?: string;
  modelSubstituted?: boolean;
}

export function isPiTraceChannelId(value: unknown): value is string {
  return typeof value === "string" && CHANNEL_ID_RE.test(value);
}

export function piTraceFileName(channelId: string, sequence: number): string {
  return `${channelId}.${sequence}${PI_TRACE_FILE_SUFFIX}`;
}

export function piTraceDoneFileName(channelId: string): string {
  return `${channelId}${PI_TRACE_DONE_SUFFIX}`;
}

export function isPiTraceSpoolFileName(name: string): boolean {
  if (name === PI_TRACE_CONTROL_FILE) return true;
  if (name.includes(`${PI_TRACE_FILE_SUFFIX}.tmp.`)) return true;
  return /^[0-9a-f]{32}(\.\d+\.otlp\.pb|\.done)$/.test(name);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Parse the sandbox-writable control file without accepting unbounded collections. */
export function parsePiTurnTraceControl(value: unknown): PiTurnTraceControl {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Pi trace control must be an object");
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== PI_TRACE_CONTROL_VERSION) {
    throw new Error("Unsupported Pi trace control version");
  }
  if (!isPiTraceChannelId(raw.channelId)) {
    throw new Error("Pi trace control channelId is invalid");
  }
  const propagation =
    raw.propagation && typeof raw.propagation === "object"
      ? (raw.propagation as Record<string, unknown>)
      : undefined;
  const capture =
    raw.capture && typeof raw.capture === "object"
      ? (raw.capture as Record<string, unknown>)
      : undefined;
  const skills = Array.isArray(raw.skills)
    ? raw.skills
        .filter((item): item is string => typeof item === "string")
        .slice(0, 256)
    : [];
  const skillsDropped = Array.isArray(raw.skillsDropped)
    ? raw.skillsDropped
        .filter((item): item is string => typeof item === "string")
        .slice(0, 256)
    : [];
  const redaction =
    raw.redaction && typeof raw.redaction === "object"
      ? (raw.redaction as Record<string, unknown>)
      : undefined;
  const knownValues = Array.isArray(redaction?.knownValues)
    ? redaction.knownValues
        .filter((item): item is string => typeof item === "string")
        .slice(0, 256)
    : [];
  return {
    version: PI_TRACE_CONTROL_VERSION,
    channelId: raw.channelId,
    sessionTurnId: optionalString(raw.sessionTurnId),
    sessionId: optionalString(raw.sessionId),
    propagation: propagation
      ? {
          traceparent: optionalString(propagation.traceparent),
          baggage: optionalString(propagation.baggage),
        }
      : undefined,
    capture: { content: capture?.content !== false },
    skills,
    skillsDropped,
    redaction: { knownValues },
    ...(raw.customConnection === true ? { customConnection: true } : {}),
    ...(optionalString(raw.selectedModel)
      ? { selectedModel: optionalString(raw.selectedModel) }
      : {}),
    ...(raw.modelSubstituted === true ? { modelSubstituted: true } : {}),
  };
}
