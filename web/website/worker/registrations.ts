// POST /api/license-registrations: a self-hosted instance asks for a free
// registration key. The worker signs a `self_hosted_registered` license key for
// the email and sends it with the activation link. It stores nothing itself; Loops
// keeps the contact, marked as a self-hosted registration, and PostHog links the
// instance to the email.
//
// Worker secrets (set with `wrangler secret put`, never committed):
//   LICENSE_SIGNING_KEY  Ed25519 private key of the registration key pair, PKCS#8 PEM
//   LOOPS_API_KEY        Loops API key for the transactional email
// Worker variable (`vars` in both wrangler configs, not secret):
//   LOOPS_TRANSACTIONAL_ID  id of the Loops transactional email that carries the key

export const REGISTRATION_PATH = "/api/license-registrations";

const KEY_PREFIX = "agenta_license_v1";
const REGISTERED_PLAN = "self_hosted_registered";

// The id the API knows the registration key pair by (`SIGNING_KEYS` in
// api/ee/src/core/licenses/keys.py). The API accepts that key pair only for
// `self_hosted_registered`. Change it together with LICENSE_SIGNING_KEY when the key
// pair rotates.
export const REGISTRATION_SIGNING_KEY_ID = "registration-1";

const LOOPS_URL = "https://app.loops.so/api/v1/transactional";
const LOOPS_CONTACT_URL = "https://app.loops.so/api/v1/contacts/update";

// The self-hosted PostHog project ("Agenta OSS"). The token is public: it is the same
// project key the API falls back to (`PostHogConfig.api_key` in api/oss/src/utils/env.py).
// us.posthog.com is the app of the US region; us.i.posthog.com takes its events.
export const POSTHOG_BATCH_URL = "https://us.i.posthog.com/batch/";
export const POSTHOG_PROJECT_TOKEN =
  "phc_hmVSxIjTW1REBHXgj2aw4HW9X6CXb6FzerBgP9XenC7";

/** A Workers rate limit binding. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The part of an R2 bucket the daily caps use. */
export interface CapBucket {
  get(key: string): Promise<{ etag: string; text(): Promise<string> } | null>;
  // R2 answers null when `onlyIf` does not hold.
  put(
    key: string,
    value: string,
    options?: { onlyIf: { etagMatches?: string; etagDoesNotMatch?: string } },
  ): Promise<unknown>;
}

export interface RegistrationEnv {
  LICENSE_SIGNING_KEY?: string;
  LOOPS_API_KEY?: string;
  // The Loops transactional email, made with the data variables `licenseKey` and
  // `activationUrl`.
  LOOPS_TRANSACTIONAL_ID?: string;
  REGISTRATION_IP_LIMIT?: RateLimiter;
  REGISTRATION_EMAIL_LIMIT?: RateLimiter;
  // The site's R2 bucket; the daily caps keep their counts under CAPS_PREFIX.
  MEDIA?: CapBucket;
}

// Key emails one address, and one instance, may get in a day. The rate limit
// bindings count per minute only.
export const DAILY_EMAIL_CAP = 3;
export const DAILY_INSTANCE_CAP = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
// Not served under /media (see index.ts).
export const CAPS_PREFIX = "license-registrations/caps/";

// The body is a few short fields; anything larger is not a registration.
const MAX_BODY_BYTES = 2048;

export interface RegistrationEmail {
  to: string;
  licenseKey: string;
  activationUrl: string;
}

export interface MailSender {
  send(email: RegistrationEmail): Promise<void>;
}

/** Marks the registered email in the contact list. */
export interface ContactRecorder {
  record(registration: Registration, registeredAt: Date): Promise<void>;
}

/** Links the registered instance to the email in analytics. */
export interface AnalyticsRecorder {
  record(
    registration: Registration,
    registeredAt: Date,
    // The two-letter code of the country Cloudflare places the caller in. The caller is
    // the instance's API, so this is where the instance runs.
    country?: string,
  ): Promise<void>;
}

/** The setup survey answers: the chosen option labels, never typed text. */
export interface RegistrationSurvey {
  role?: string;
  team_size?: string;
  heard_from?: string;
}

/** What runs the instance; Agenta's own test stacks send `test`. */
export type InstanceKind = "production" | "development" | "ci" | "test";
const INSTANCE_KINDS: readonly string[] = [
  "production",
  "development",
  "ci",
  "test",
];

export interface Registration {
  email: string;
  instance_id: string;
  /** Null when the instance did not send a known kind (older versions send none). */
  instance_kind: InstanceKind | null;
  agenta_version: string;
  web_url: string;
  /** The person ticked "Send me security and product updates". */
  product_updates: boolean;
  survey: RegistrationSurvey;
  /** The signed-in admin who registered, as the instance knows them. */
  user_id: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^v\d+\.\d+\.\d+\S*$/;
// An option label: short, printable, one line.
const LABEL = /^[^\p{Cc}]{1,64}$/u;
const SURVEY_FIELDS = ["role", "team_size", "heard_from"] as const;

/** The survey answers, or null when one is not a short label. Missing is empty. */
function parseSurvey(value: unknown): RegistrationSurvey | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const survey: RegistrationSurvey = {};
  for (const field of SURVEY_FIELDS) {
    const answer = (value as Record<string, unknown>)[field];
    if (answer === undefined || answer === null) continue;
    if (typeof answer !== "string" || !LABEL.test(answer)) return null;
    survey[field] = answer;
  }
  return survey;
}

/** The registration in the body, or null when a field is missing or wrong. */
export function parseRegistration(body: unknown): Registration | null {
  if (!body || typeof body !== "object") return null;
  const {
    email,
    instance_id,
    instance_kind,
    agenta_version,
    web_url,
    product_updates,
    survey,
    user_id,
  } = body as Record<string, unknown>;
  const answers = parseSurvey(survey);
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !EMAIL.test(email) ||
    typeof instance_id !== "string" ||
    !UUID.test(instance_id) ||
    typeof agenta_version !== "string" ||
    !VERSION.test(agenta_version) ||
    typeof web_url !== "string" ||
    web_url.length > 512 ||
    !isHttpUrl(web_url) ||
    (product_updates !== undefined && typeof product_updates !== "boolean") ||
    answers === null ||
    (user_id !== undefined &&
      user_id !== null &&
      (typeof user_id !== "string" || !UUID.test(user_id)))
  ) {
    return null;
  }
  return {
    email,
    instance_id,
    instance_kind:
      typeof instance_kind === "string" &&
      INSTANCE_KINDS.includes(instance_kind)
        ? (instance_kind as InstanceKind)
        : null,
    agenta_version,
    web_url,
    product_updates: product_updates === true,
    survey: answers,
    user_id: typeof user_id === "string" ? user_id : null,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function pemToDer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

/** A license key in the format the API checks: `agenta_license_v1.<payload>.<signature>`. */
export async function signRegistrationKey(
  privateKeyPem: string,
  email: string,
  instanceId: string,
  now: Date = new Date(),
): Promise<string> {
  const payload = {
    key_id: crypto.randomUUID(),
    signing_key_id: REGISTRATION_SIGNING_KEY_ID,
    plan: REGISTERED_PLAN,
    customer: email,
    seats: null,
    issued_at: now.toISOString(),
    expires_at: null,
    telemetry: "required",
    // The key works only on this instance; the API checks it.
    instance_id: instanceId,
  };
  const body = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(privateKeyPem),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    key,
    new TextEncoder().encode(body),
  );
  return `${KEY_PREFIX}.${body}.${base64url(new Uint8Array(signature))}`;
}

export function activationUrl(webUrl: string, licenseKey: string): string {
  return `${webUrl.replace(/\/+$/, "")}/m/settings?tab=license#key=${licenseKey}`;
}

export function loopsMailSender(
  apiKey: string,
  transactionalId: string,
): MailSender {
  return {
    async send(email) {
      const response = await fetch(LOOPS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          transactionalId,
          email: email.to,
          // Every registrant gets security notices, so the contact joins the audience.
          // Campaigns go only to contacts with agentaProductUpdates true.
          addToAudience: true,
          dataVariables: {
            licenseKey: email.licenseKey,
            activationUrl: email.activationUrl,
          },
        }),
      });
      if (!response.ok) throw new Error(`Loops answered ${response.status}`);
    },
  };
}

// The contact properties must exist in Loops before the first call (Audience page or
// API settings): agentaVersion, agentaInstanceId, agentaPlan, agentaRole,
// agentaTeamSize and agentaHeardFrom as strings, agentaRegisteredAt as a date, and
// agentaProductUpdates as a boolean. Product update campaigns target userGroup
// "self-hosted" with agentaProductUpdates true.
export function loopsContactRecorder(apiKey: string): ContactRecorder {
  return {
    async record(registration, registeredAt) {
      const response = await fetch(LOOPS_CONTACT_URL, {
        // Loops creates the contact when the email is not in the audience yet.
        method: "PUT",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: registration.email,
          source: "self-hosted registration",
          userGroup: "self-hosted",
          agentaVersion: registration.agenta_version,
          agentaInstanceId: registration.instance_id,
          // Loops reads `YYYY-MM-DDTHH:mm:ss` without an offset as UTC.
          agentaRegisteredAt: registeredAt.toISOString().slice(0, 19),
          agentaPlan: REGISTERED_PLAN,
          // The request does not prove the caller owns the email, so it can only opt a
          // contact in. An unticked box leaves the stored value alone; a contact leaves
          // product updates through the unsubscribe link in Loops.
          ...(registration.product_updates
            ? { agentaProductUpdates: true }
            : {}),
          ...surveyProperties(registration.survey),
        }),
      });
      if (!response.ok) throw new Error(`Loops answered ${response.status}`);
    },
  };
}

function surveyProperties(survey: RegistrationSurvey): Record<string, string> {
  return {
    ...(survey.role ? { agentaRole: survey.role } : {}),
    ...(survey.team_size ? { agentaTeamSize: survey.team_size } : {}),
    ...(survey.heard_from ? { agentaHeardFrom: survey.heard_from } : {}),
  };
}

// Cloudflare's codes for an unknown country (`XX`) and for Tor (`T1`).
const UNKNOWN_COUNTRIES = new Set(["XX", "T1"]);

/**
 * The two-letter code of the country Cloudflare places the caller in, from
 * `request.cf.country`, or undefined when Cloudflare does not know it. Only the
 * country: never the IP address, the region or the city.
 */
export function requestCountry(request: Request): string | undefined {
  const country = (request as Request & { cf?: { country?: unknown } }).cf
    ?.country;
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country)) {
    return undefined;
  }
  return UNKNOWN_COUNTRIES.has(country) ? undefined : country;
}

/**
 * The registration in the self-hosted PostHog project: the `instance_registered` event
 * and the `instance` group under the instance id, and the email on the registering
 * admin's person (`<instance_id>:<user_id>`). It runs whatever the instance's own
 * telemetry setting is, because the person asked to register.
 *
 * The worker sends the batch, so PostHog would place every event at the worker. Each
 * event sets `$geoip_disable`, and the registration carries the caller's `country`
 * instead. The caller is the instance's API, so the country is where the instance runs.
 */
export function posthogRecorder(): AnalyticsRecorder {
  return {
    async record(registration, registeredAt, country) {
      const instanceId = registration.instance_id;
      const timestamp = registeredAt.toISOString();
      const batch: Record<string, unknown>[] = [
        {
          event: "instance_registered",
          distinct_id: instanceId,
          timestamp,
          properties: {
            email: registration.email,
            agenta_version: registration.agenta_version,
            instance_kind: registration.instance_kind,
            plan: REGISTERED_PLAN,
            ...registration.survey,
            ...(country ? { country } : {}),
            $groups: { instance: instanceId },
            $geoip_disable: true,
          },
        },
        {
          event: "$groupidentify",
          distinct_id: instanceId,
          timestamp,
          properties: {
            $group_type: "instance",
            $group_key: instanceId,
            $geoip_disable: true,
            $group_set: {
              registered_email: registration.email,
              ...(registration.instance_kind
                ? { instance_kind: registration.instance_kind }
                : {}),
            },
          },
        },
      ];
      if (registration.user_id) {
        batch.push({
          event: "$set",
          distinct_id: `${instanceId}:${registration.user_id}`,
          timestamp,
          properties: {
            $set: { email: registration.email },
            $geoip_disable: true,
          },
        });
      }
      const response = await fetch(POSTHOG_BATCH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: POSTHOG_PROJECT_TOKEN, batch }),
      });
      if (!response.ok) throw new Error(`PostHog answered ${response.status}`);
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: { code, status, message } });
}

/** The body text, or null when it is larger than `MAX_BODY_BYTES`. */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function allowed(limiter: RateLimiter, key: string): Promise<boolean> {
  return (await limiter.limit({ key })).success;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The send times in the last 24 hours, stored under the hash of the value. */
async function readSends(
  bucket: CapBucket,
  key: string,
  now: number,
): Promise<{ etag: string | null; times: number[] }> {
  const object = await bucket.get(key);
  if (!object) return { etag: null, times: [] };
  const times: unknown = JSON.parse(await object.text());
  return {
    etag: object.etag,
    times: Array.isArray(times)
      ? times.filter((time) => typeof time === "number" && now - time < DAY_MS)
      : [],
  };
}

async function recentSends(
  bucket: CapBucket,
  key: string,
  now: number,
): Promise<number[]> {
  return (await readSends(bucket, key, now)).times;
}

// Conditional writes: a count written by another send in between makes the write
// fail, and the update reads again. R2 also refuses a second write to one key within
// a second; that try waits a second. Not unbounded, so a stuck object cannot hang
// the request.
const COUNT_ATTEMPTS = 5;
const COUNT_RETRY_MS = 1000;

async function addSend(bucket: CapBucket, key: string, time: number) {
  for (let attempt = 0; attempt < COUNT_ATTEMPTS; attempt++) {
    const { etag, times } = await readSends(bucket, key, Date.now());
    let written: unknown;
    try {
      written = await bucket.put(key, JSON.stringify([...times, time]), {
        onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
      });
    } catch {
      await new Promise((resolve) => setTimeout(resolve, COUNT_RETRY_MS));
      continue;
    }
    if (written !== null) return;
  }
  throw new Error("the cap count could not be written");
}

/** Null when the email or the instance already got its daily number of key emails.
 * Otherwise a function that counts one more send for both; call it once the email
 * went out, so a failed send does not use up a slot. Two requests at the same moment
 * can both pass; the per-minute email limit keeps that rare. */
async function dailyCaps(
  bucket: CapBucket,
  email: string,
  instanceId: string,
  now: number,
): Promise<(() => Promise<void>) | null> {
  const caps = [
    {
      key: `${CAPS_PREFIX}email/${await sha256Hex(email)}`,
      cap: DAILY_EMAIL_CAP,
    },
    {
      key: `${CAPS_PREFIX}instance/${await sha256Hex(instanceId)}`,
      cap: DAILY_INSTANCE_CAP,
    },
  ];
  const sends = await Promise.all(
    caps.map(({ key }) => recentSends(bucket, key, now)),
  );
  if (caps.some(({ cap }, index) => sends[index].length >= cap)) return null;
  // Counted on the current stored list: other sends may have been counted while
  // this email was on its way.
  return async () => {
    await Promise.all(caps.map(({ key }) => addSend(bucket, key, now)));
  };
}

const TOO_MANY = () =>
  error(429, "too_many_requests", "Too many registrations. Try again later.");

export async function handleRegistration(
  request: Request,
  env: RegistrationEnv,
  mailSender?: MailSender,
  contactRecorder?: ContactRecorder,
  analyticsRecorder: AnalyticsRecorder = posthogRecorder(),
  // The Workers `ctx.waitUntil`: the contact and analytics updates run after the answer.
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  // A limiter or body read that throws must still answer the JSON error, not a platform page.
  try {
    return await register(
      request,
      env,
      mailSender,
      contactRecorder,
      analyticsRecorder,
      waitUntil,
    );
  } catch {
    return error(503, "unavailable", "Registration is not available.");
  }
}

async function register(
  request: Request,
  env: RegistrationEnv,
  mailSender: MailSender | undefined,
  contactRecorder: ContactRecorder | undefined,
  analyticsRecorder: AnalyticsRecorder,
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const ipLimit = env.REGISTRATION_IP_LIMIT;
  const emailLimit = env.REGISTRATION_EMAIL_LIMIT;
  // A missing binding is a deploy mistake; refuse rather than run without a limit.
  if (!ipLimit || !emailLimit || !env.MEDIA) {
    return error(503, "unavailable", "Registration is not available.");
  }
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await allowed(ipLimit, ip))) return TOO_MANY();

  const text = await readBody(request);
  if (text === null) {
    return error(413, "body_too_large", "The registration is too large.");
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const registration = parseRegistration(body);
  if (!registration) {
    return error(400, "invalid_registration", "The registration is not valid.");
  }
  const emailKey = registration.email.toLowerCase();
  if (!(await allowed(emailLimit, emailKey))) {
    return TOO_MANY();
  }
  const countSend = await dailyCaps(
    env.MEDIA,
    emailKey,
    registration.instance_id.toLowerCase(),
    Date.now(),
  );
  if (!countSend) return TOO_MANY();

  const sender =
    mailSender ??
    (env.LOOPS_API_KEY && env.LOOPS_TRANSACTIONAL_ID
      ? loopsMailSender(env.LOOPS_API_KEY, env.LOOPS_TRANSACTIONAL_ID)
      : null);
  if (!env.LICENSE_SIGNING_KEY || !sender) {
    return error(503, "unavailable", "Registration is not available.");
  }

  let licenseKey: string;
  try {
    licenseKey = await signRegistrationKey(
      env.LICENSE_SIGNING_KEY,
      registration.email,
      registration.instance_id,
    );
  } catch {
    return error(503, "unavailable", "Registration is not available.");
  }
  try {
    await sender.send({
      to: registration.email,
      licenseKey,
      activationUrl: activationUrl(registration.web_url, licenseKey),
    });
  } catch {
    return error(502, "mail_failed", "The email could not be sent.");
  }
  // The key already went out, so a failed count must not fail the registration.
  await countSend().catch((cause) =>
    console.error("Registration cap count failed", cause),
  );

  // The key already went out, so a failed or slow contact or analytics update must not
  // fail the registration: they run after the answer when the runtime allows it.
  const registeredAt = new Date();
  const country = requestCountry(request);
  const recorder =
    contactRecorder ??
    (env.LOOPS_API_KEY ? loopsContactRecorder(env.LOOPS_API_KEY) : null);
  // Both start at once, so a slow contact update cannot use up the time PostHog needs.
  const followUp = Promise.all([
    recorder
      ?.record(registration, registeredAt)
      .catch((cause) => console.error("Loops contact update failed", cause)),
    analyticsRecorder
      .record(registration, registeredAt, country)
      .catch((cause) =>
        console.error("PostHog registration event failed", cause),
      ),
  ]);
  if (waitUntil) waitUntil(followUp);
  else await followUp;

  return json(202, {});
}
