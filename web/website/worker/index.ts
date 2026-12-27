// Thin edge worker in front of Cloudflare Workers Static Assets.
//
// The site itself stays pure SSG (astro.config.mjs `output: "static"`). This is
// NOT SSR: nothing is rendered here. The worker only looks at the request's
// Accept header, picks one of the PREBUILT representations of a page (the .html
// Astro emitted, or its .md twin), and sets the headers a machine client needs.
//
// Why it exists: agent-readiness. Static assets alone cannot do content
// negotiation, a Vary header, a 406, or a structured JSON error body.
//
// Two Cloudflare facts shape the design (see wrangler.jsonc):
//   1. `_headers` and `_redirects` are NOT applied to responses served by worker
//      code. So `run_worker_first` is an allowlist of the HTML routes that need
//      negotiation — everything else (images, fonts, /openapi.json, the four
//      308s in public/_redirects) keeps the plain asset path. Responses this
//      worker returns re-apply the `/*` policy from negotiate.ts `HEADERS`.
//      The R2-backed /media/* path also runs through this worker so article media
//      stays first-party and receives immutable cache headers. The preview Worker
//      has no bucket and reads /media/* from MEDIA_ORIGIN instead. Unknown paths reach
//      this worker because `not_found_handling` is "none"; with "404-page" the
//      asset server would answer them itself and no agent could ever get a markdown
//      or JSON 404.
//   2. Cloudflare's CDN ignores Vary values other than Accept-Encoding, so the
//      markdown representation is marked private so a shared cache can never
//      hand a markdown body to a browser.
//
// Every path is wrapped in a try/catch that falls back to the raw asset: a bug
// in negotiation must never be able to take the marketing site down.
import {
  HEADERS,
  acceptedRepresentations,
  errorJson,
  mdPath,
  notAcceptableJson,
  notFoundMarkdown,
  type Representation,
} from "./negotiate";
import {
  REGISTRATION_PATH,
  handleRegistration,
  CAPS_PREFIX,
  type RegistrationEnv,
} from "./registrations";

// The entire Workers runtime surface this script uses.
interface Env extends RegistrationEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  // Absent in the preview Worker (see wrangler.jsonc).
  MEDIA?: {
    head(key: string): Promise<{ size: number } | null>;
    put(
      key: string,
      value: string,
      options?: { onlyIf: { etagMatches?: string; etagDoesNotMatch?: string } },
    ): Promise<unknown>;
    get(
      key: string,
      options?: { range: { offset: number; length: number } },
    ): Promise<{
      body: ReadableStream;
      etag: string;
      httpEtag: string;
      size: number;
      text(): Promise<string>;
      writeHttpMetadata(headers: Headers): void;
    } | null>;
  };
  // Set only in the preview Worker: the site /media/* is read from when MEDIA is absent.
  MEDIA_ORIGIN?: string;
}

// The part of the Workers execution context this script uses.
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

// The self-hosted PostHog project: the same public key the Agenta API uses as its fallback.
const POSTHOG_CAPTURE_URL = "https://us.posthog.com/i/v0/e/";
const POSTHOG_PROJECT_KEY = "phc_hmVSxIjTW1REBHXgj2aw4HW9X6CXb6FzerBgP9XenC7";
// The same policy public/_headers gives the feed; _headers does not reach worker responses.
const RELEASES_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

const MARKDOWN = "text/markdown; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";

export default {
  async fetch(request: Request, env: Env, ctx?: Context): Promise<Response> {
    // An API route, not a page: it answers for itself and never falls back to assets.
    if (new URL(request.url).pathname === REGISTRATION_PATH) {
      return handleRegistration(
        request,
        env,
        undefined,
        undefined,
        undefined,
        ctx ? (promise) => ctx.waitUntil(promise) : undefined,
      );
    }
    try {
      if (new URL(request.url).pathname === "/releases.json") {
        return await serveReleases(request, env, ctx);
      }
      return await handle(request, env);
    } catch {
      // Negotiation is a nicety; serving the site is not.
      return env.ASSETS.fetch(request);
    }
  },
};

async function handle(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return env.ASSETS.fetch(request);

  const url = new URL(request.url);
  if (url.pathname.startsWith("/media/")) {
    const key = url.pathname.slice("/media/".length);
    if (!isServableMediaKey(key)) {
      return new Response(null, { status: 404, headers: HEADERS });
    }
    const range = request.headers.get("range");
    if (!env.MEDIA) return proxyMedia(key, method, range, env.MEDIA_ORIGIN);
    return serveMedia(key, method, range, env.MEDIA);
  }
  const twin = mdPath(url.pathname);
  // A path that names a file (asset, /llms.txt, /openapi.json, a .md twin) is
  // never negotiated — hand it straight to the asset server, headers untouched.
  if (!twin) return env.ASSETS.fetch(request);

  const accepted = acceptedRepresentations(request.headers.get("accept"));

  // Serve markdown when the client ranks it above HTML (or asks for it and not
  // HTML at all). A client that prefers JSON but also takes markdown gets the
  // twin, not HTML it never asked for; a page has no JSON representation.
  for (const representation of accepted) {
    if (representation === "html") break;
    if (representation !== "markdown") continue;

    const markdown = await getAsset(env, url, twin);
    if (markdown) {
      return respond(await markdown.text(), method, {
        type: MARKDOWN,
        // The HTML page is the canonical, indexable representation.
        cache: "private, max-age=0, must-revalidate",
        extra: { "X-Robots-Tag": "noindex" },
      });
    }
  }

  // Nothing we serve is acceptable: say so, whether or not the path exists.
  // /api/* is the exception below — it has no HTML representation to offer.
  if (accepted.length === 0 && !url.pathname.startsWith("/api/")) {
    return respond(notAcceptableJson(url.pathname), method, {
      status: 406,
      type: JSON_TYPE,
      cache: "no-store",
    });
  }

  // Fetch the page before deciding: a path that does not exist owes the client
  // a 404 in its own language, not a 406 about representations of nothing.
  const asset = await env.ASSETS.fetch(request);
  if (asset.status === 404) return notFound(env, url, accepted, method);

  if (!accepted.includes("html")) {
    // The page exists, but not in a shape this client will take.
    return respond(notAcceptableJson(url.pathname), method, {
      status: 406,
      type: JSON_TYPE,
      cache: "no-store",
    });
  }

  return rewrap(asset, method, {
    // Point agents that do not guess at the markdown twin (RFC 8288).
    Link: `<${twin}>; rel="alternate"; type="text/markdown"`,
  });
}

/**
 * The release feed. An Agenta API asks for it with the running version, the instance kind and,
 * when it has one, the instance id (`?version=v0.131.0&kind=production&instance_id=...`). That
 * request is recorded as one `instance_update_check` event, the way other self-hosted products
 * count their update checks. The kind lets Agenta filter out its own test stacks.
 * The feed itself is the same static file for everyone, and a PostHog failure never touches it.
 */
async function serveReleases(
  request: Request,
  env: Env,
  ctx?: Context,
): Promise<Response> {
  const url = new URL(request.url);
  const version = url.searchParams.get("version");
  const instanceId = url.searchParams.get("instance_id");
  const kind = url.searchParams.get("kind");
  if (version || instanceId) {
    const sent = recordUpdateCheck(version, instanceId, kind).catch(
      () => undefined,
    );
    if (ctx) ctx.waitUntil(sent);
    else await sent;
  }

  // The asset server matches the path only; the query is for the event.
  const feed = await env.ASSETS.fetch(
    new Request(new URL("/releases.json", url.origin).toString(), {
      method: request.method,
      headers: request.headers,
    }),
  );
  if (feed.status !== 200) return feed;
  const headers = new Headers(feed.headers);
  headers.set("Cache-Control", RELEASES_CACHE);
  return new Response(feed.body, { status: feed.status, headers });
}

// Bounded like the API's own feed request, so a slow PostHog cannot hold the worker.
const POSTHOG_TIMEOUT_MS = 3000;
const MAX_PARAM_LENGTH = 100;
// The instance kinds the API sends; any other value is dropped.
const INSTANCE_KINDS = new Set(["production", "development", "ci", "test"]);

async function recordUpdateCheck(
  version: string | null,
  instanceId: string | null,
  kind: string | null,
): Promise<void> {
  const id = instanceId?.slice(0, MAX_PARAM_LENGTH) || null;
  const response = await fetch(POSTHOG_CAPTURE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: POSTHOG_PROJECT_KEY,
      event: "instance_update_check",
      distinct_id: id ?? "anonymous",
      properties: {
        agenta_version: version?.slice(0, MAX_PARAM_LENGTH) ?? null,
        instance_kind: kind && INSTANCE_KINDS.has(kind) ? kind : null,
        // With an instance id, PostHog keeps one person per instance, so the
        // event links to the instance group. Without one, it makes no person.
        ...(id
          ? { $groups: { instance: id } }
          : { $process_person_profile: false }),
      },
    }),
    signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`PostHog answered ${response.status}`);
}

function isServableMediaKey(key: string): boolean {
  return (
    Boolean(key) &&
    !key.split("/").some((segment) => segment === "..") &&
    !key.startsWith(CAPS_PREFIX)
  );
}

// The upstream headers a proxied media response keeps. Anything else, such as
// Set-Cookie, is dropped.
const PROXIED_MEDIA_HEADERS = [
  "accept-ranges",
  "cache-control",
  "content-length",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
];

// The preview Worker has no R2 bucket, so it reads the public copy of the media
// from MEDIA_ORIGIN. It forwards only the method and the Range header.
async function proxyMedia(
  key: string,
  method: string,
  rangeHeader: string | null,
  origin: string | undefined,
): Promise<Response> {
  if (!origin) return new Response(null, { status: 404, headers: HEADERS });
  const target = new URL(origin);
  target.pathname = `/media/${key}`;
  const headers = new Headers();
  if (rangeHeader) headers.set("range", rangeHeader);
  const upstream = await fetch(target.toString(), {
    method,
    headers,
    redirect: "manual",
  });
  const responseHeaders = new Headers(HEADERS);
  for (const name of PROXIED_MEDIA_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

async function serveMedia(
  key: string,
  method: string,
  rangeHeader: string | null,
  media: NonNullable<Env["MEDIA"]>,
): Promise<Response> {
  let range: { offset: number; length: number } | null = null;
  let objectSize: number | null = null;
  if (method === "GET" && rangeHeader) {
    const metadata = await media.head(key);
    if (!metadata) return new Response(null, { status: 404, headers: HEADERS });
    objectSize = metadata.size;
    range = parseByteRange(rangeHeader, objectSize);
    if (!range) {
      return new Response(null, {
        status: 416,
        headers: {
          ...HEADERS,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${objectSize}`,
        },
      });
    }
  }

  const object = await media.get(key, range ? { range } : undefined);
  if (!object) return new Response(null, { status: 404, headers: HEADERS });

  const headers = new Headers(HEADERS);
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", object.httpEtag);
  headers.set("Accept-Ranges", "bytes");

  let status = 200;
  if (range && objectSize !== null) {
    const end = range.offset + range.length - 1;
    headers.set("Content-Length", String(range.length));
    headers.set("Content-Range", `bytes ${range.offset}-${end}/${objectSize}`);
    status = 206;
  }

  return new Response(method === "HEAD" ? null : object.body, {
    status,
    headers,
  });
}

function parseByteRange(
  header: string,
  size: number,
): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || size === 0) return null;

  if (!match[1]) {
    const requested = Number(match[2]);
    if (!Number.isSafeInteger(requested) || requested <= 0) return null;
    const length = Math.min(requested, size);
    return { offset: size - length, length };
  }

  const offset = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(requestedEnd) ||
    offset >= size ||
    requestedEnd < offset
  ) {
    return null;
  }

  const end = Math.min(requestedEnd, size - 1);
  return { offset, length: end - offset + 1 };
}

/** Fetch one asset by path; null when it does not exist. */
async function getAsset(
  env: Env,
  url: URL,
  path: string,
): Promise<Response | null> {
  const response = await env.ASSETS.fetch(
    new Request(new URL(path, url.origin).toString(), { method: "GET" }),
  );
  // A miss is a 404 response (not_found_handling: "none"), not a throw.
  return response.status === 200 ? response : null;
}

/**
 * A response this worker composes itself.
 *
 * `_headers` does not reach worker responses, so the site-wide policy is
 * re-applied here; `Vary: Accept` is what makes the negotiation honest.
 */
function respond(
  body: string,
  method: string,
  options: {
    status?: number;
    type: string;
    cache: string;
    extra?: Record<string, string>;
  },
): Response {
  return new Response(method === "HEAD" ? null : body, {
    status: options.status ?? 200,
    headers: {
      ...HEADERS,
      "Content-Type": options.type,
      "Cache-Control": options.cache,
      Vary: "Accept, Accept-Encoding",
      ...options.extra,
    },
  });
}

/** An asset the worker passes through, with the same headers added. */
function rewrap(
  asset: Response,
  method: string,
  extra: Record<string, string>,
  status = asset.status,
): Response {
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries({ ...HEADERS, ...extra })) {
    headers.set(name, value);
  }
  headers.set("Vary", "Accept, Accept-Encoding");
  return new Response(method === "HEAD" ? null : asset.body, {
    status,
    headers,
  });
}

/**
 * A dead end, answered in the caller's own language.
 *
 * A wildcard Accept and a missing Accept deliberately get the designed HTML
 * page: that is curl, every uptime monitor, every link checker, and this repo's
 * own CI verification step. acceptmarkdown.com only asks for markdown when
 * markdown was actually requested.
 */
async function notFound(
  env: Env,
  url: URL,
  accepted: Representation[],
  method: string,
): Promise<Response> {
  // Answer in the first language the client named. /api/* has no HTML
  // representation to fall back on, so it is always JSON.
  const preference = url.pathname.startsWith("/api/")
    ? "json"
    : (accepted[0] ?? "html");

  if (preference === "json") {
    return respond(
      errorJson({
        status: 404,
        code: "not_found",
        message: "No resource exists at this path.",
        path: url.pathname,
        hints: [
          "Fetch /sitemap-index.xml for every indexable URL.",
          "Fetch /llms.txt for a short description of the site.",
          "Fetch /openapi.json for the Agenta API surface.",
          "The Agenta API is served from us.cloud.agenta.ai and eu.cloud.agenta.ai, not from agenta.ai.",
        ],
      }),
      method,
      { status: 404, type: JSON_TYPE, cache: "no-store" },
    );
  }

  if (preference === "markdown") {
    return respond(notFoundMarkdown(url.pathname), method, {
      status: 404,
      type: MARKDOWN,
      cache: "no-store",
      extra: { "X-Robots-Tag": "noindex" },
    });
  }

  // Humans and crawlers keep the designed 404 page, unchanged. It is a normal
  // asset (dist/404.html); we fetch it and re-stamp the 404 status.
  const page = await env.ASSETS.fetch(
    new Request(new URL("/404.html", url.origin).toString(), { method: "GET" }),
  );
  return rewrap(page, method, { "Cache-Control": "no-store" }, 404);
}
