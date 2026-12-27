import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worker from "./index";

// A stand-in for the Workers ASSETS binding: a map of path -> response, with
// the same not_found_handling: "none" behavior the real binding has (a miss is
// a bare 404; the worker fetches /404.html itself).
function assets(files: Record<string, { body: string; type: string }>) {
  return {
    async fetch(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname;
      const file = files[path];
      if (file) {
        return new Response(file.body, {
          status: 200,
          headers: { "Content-Type": file.type },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  };
}

const SITE = assets({
  "/pricing": { body: "<!doctype html><h1>Pricing</h1>", type: "text/html" },
  "/pricing.md": { body: "# Pricing\n", type: "text/markdown" },
  "/imprint": { body: "<!doctype html><h1>Imprint</h1>", type: "text/html" },
  "/openapi.json": { body: "{}", type: "application/json" },
  "/404.html": {
    body: "<!doctype html><h1>This page ran off.</h1>",
    type: "text/html; charset=utf-8",
  },
});

const MEDIA = {
  async put() {},
  async head(key: string) {
    return key === "blog/example/image-abc123.webp" ? { size: 5 } : null;
  },
  async get(
    key: string,
    options?: { range: { offset: number; length: number } },
  ) {
    if (key !== "blog/example/image-abc123.webp") return null;
    const bytes = new TextEncoder().encode("media");
    const range = options?.range;
    const body = range
      ? bytes.slice(range.offset, range.offset + range.length)
      : bytes;
    return {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(body);
          controller.close();
        },
      }),
      etag: "abc123",
      httpEtag: '"abc123"',
      size: bytes.length,
      text: async () => "media",
      writeHttpMetadata(headers: Headers) {
        headers.set("Content-Type", "image/webp");
      },
    };
  },
};

const get = (path: string, accept?: string, method = "GET") =>
  worker.fetch(
    new Request(`https://agenta.ai${path}`, {
      method,
      headers: accept ? { accept } : {},
    }),
    { ASSETS: SITE, MEDIA },
  );

describe("R2 media", () => {
  it("serves project-controlled media with immutable caching", async () => {
    const response = await get("/media/blog/example/image-abc123.webp");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(response.headers.get("etag")).toBe('"abc123"');
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(response.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(await response.text()).toBe("media");
  });

  it("serves satisfiable byte ranges without reading the full object", async () => {
    const response = await worker.fetch(
      new Request("https://agenta.ai/media/blog/example/image-abc123.webp", {
        headers: { Range: "bytes=0-3" },
      }),
      { ASSETS: SITE, MEDIA },
    );

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-3/5");
    expect(response.headers.get("content-length")).toBe("4");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(await response.text()).toBe("medi");
  });

  it("returns 416 for unsatisfiable byte ranges", async () => {
    const response = await worker.fetch(
      new Request("https://agenta.ai/media/blog/example/image-abc123.webp", {
        headers: { Range: "bytes=9-12" },
      }),
      { ASSETS: SITE, MEDIA },
    );

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */5");
  });

  it("never serves the registration caps from the shared bucket", async () => {
    const everything = {
      ...MEDIA,
      async head() {
        return { size: 2 };
      },
      async get() {
        return MEDIA.get("blog/example/image-abc123.webp");
      },
    };
    const response = await worker.fetch(
      new Request(
        "https://agenta.ai/media/license-registrations/caps/email/abc",
      ),
      { ASSETS: SITE, MEDIA: everything },
    );

    expect(response.status).toBe(404);
  });

  it("returns 404 for missing or empty media keys", async () => {
    expect((await get("/media/missing.webp")).status).toBe(404);
    expect((await get("/media/")).status).toBe(404);
  });
});

describe("media without the R2 binding (preview)", () => {
  const PREVIEW = { ASSETS: SITE, MEDIA_ORIGIN: "https://agenta.ai" };
  const calls: { url: string; init?: RequestInit }[] = [];
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    calls.length = 0;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      calls.push({ url: String(input), init });
      return new Response(init?.method === "HEAD" ? null : "medi", {
        status: 206,
        headers: {
          "Content-Type": "image/webp",
          "Content-Range": "bytes 0-3/5",
          "Set-Cookie": "session=abc; Domain=agenta.ai",
        },
      });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("answers 404 when no media origin is set", async () => {
    const response = await worker.fetch(
      new Request("https://preview.example/media/blog/example/image.webp"),
      { ASSETS: SITE },
    );

    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("reads the public copy and forwards only the Range header", async () => {
    const response = await worker.fetch(
      new Request(
        "https://preview.example/media/blog/example/image-abc123.webp?x=1",
        { headers: { Range: "bytes=0-3", Cookie: "session=abc" } },
      ),
      PREVIEW,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://agenta.ai/media/blog/example/image-abc123.webp",
    );
    expect(calls[0].init?.method).toBe("GET");
    expect(calls[0].init?.redirect).toBe("manual");
    expect([...new Headers(calls[0].init?.headers).entries()]).toEqual([
      ["range", "bytes=0-3"],
    ]);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("content-range")).toBe("bytes 0-3/5");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(await response.text()).toBe("medi");
  });

  it("forwards HEAD as HEAD", async () => {
    await worker.fetch(
      new Request("https://preview.example/media/blog/example/a.webp", {
        method: "HEAD",
      }),
      PREVIEW,
    );

    expect(calls[0].init?.method).toBe("HEAD");
  });

  it.each([["/media/license-registrations/caps/email/abc"], ["/media/"]])(
    "never fetches %s",
    async (path) => {
      const response = await worker.fetch(
        new Request(`https://preview.example${path}`),
        PREVIEW,
      );

      expect(response.status).toBe(404);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    // The URL parser resolves these to paths outside /media/ before the worker runs.
    ["/media/blog/../../secret", null],
    ["/media/blog/%2e%2e/%2e%2e/secret", null],
    // These stay under /media/ on the media origin.
    ["/media//other.example/x", "https://agenta.ai/media//other.example/x"],
    ["/media/a%2F..%2F..%2Fx", "https://agenta.ai/media/a%2F..%2F..%2Fx"],
  ])("keeps %s on the media origin", async (path, expected) => {
    await worker.fetch(new Request(`https://preview.example${path}`), PREVIEW);

    expect(calls.map((call) => call.url)).toEqual(expected ? [expected] : []);
  });

  it("does not proxy other methods", async () => {
    await worker.fetch(
      new Request("https://preview.example/media/blog/example/a.webp", {
        method: "POST",
      }),
      PREVIEW,
    );

    expect(calls).toEqual([]);
  });

  it("answers 503 to a license registration", async () => {
    const response = await worker.fetch(
      new Request("https://preview.example/api/license-registrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "a@example.com", instance_id: "i" }),
      }),
      PREVIEW,
    );

    expect(response.status).toBe(503);
    expect(calls).toEqual([]);
  });
});

describe("markdown negotiation", () => {
  it("serves the markdown twin when markdown is preferred", async () => {
    const response = await get("/pricing", "text/markdown");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(response.headers.get("vary")).toContain("Accept");
    expect(await response.text()).toContain("# Pricing");
  });

  it("keeps the markdown variant out of shared caches", async () => {
    const response = await get("/pricing", "text/markdown");
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("406s a markdown-only client when no twin was built", async () => {
    // Honest: we cannot serve what it asked for, and it ruled out HTML.
    // verify-build.mjs makes a missing twin a build failure, not a runtime one.
    const response = await get("/imprint", "text/markdown");
    expect(response.status).toBe(406);
  });

  it("falls back to HTML when the client also accepts it", async () => {
    const response = await get("/imprint", "text/markdown, text/html;q=0.5");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("prefers the twin over HTML for a client that wants JSON first", async () => {
    // No JSON representation of a page exists, so markdown is the honest answer.
    const response = await get("/pricing", "application/json, text/markdown");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
  });

  it("406s a page request that only accepts JSON", async () => {
    const response = await get("/pricing", "application/json");
    expect(response.status).toBe(406);
  });

  it("advertises the twin and Vary on the HTML page", async () => {
    const response = await get("/pricing", "text/html");
    expect(response.headers.get("vary")).toContain("Accept");
    expect(response.headers.get("link")).toContain(
      '</pricing.md>; rel="alternate"; type="text/markdown"',
    );
    // The _headers policy, re-applied because Cloudflare drops it here.
    expect(response.headers.get("cache-control")).toContain("max-age=60");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("leaves asset paths completely alone", async () => {
    const response = await get("/openapi.json", "text/markdown");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("vary")).toBeNull();
  });
});

describe("406", () => {
  it("rejects a fully specified Accept we cannot satisfy", async () => {
    const response = await get("/pricing", "image/webp");
    expect(response.status).toBe(406);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("vary")).toContain("Accept");
    const body = await response.json();
    expect(body.error.code).toBe("not_acceptable");
  });

  it("406s a missing path too when nothing we serve is acceptable", async () => {
    // There is no language to answer the 404 in, so the 406 is the honest reply.
    expect((await get("/nope", "image/webp")).status).toBe(406);
  });

  it("never 406s a browser or a wildcard client", async () => {
    for (const accept of [
      "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "*/*",
      undefined,
    ]) {
      expect((await get("/pricing", accept)).status).toBe(200);
    }
  });
});

describe("404", () => {
  it("answers JSON askers with a structured error", async () => {
    const response = await get("/nope", "application/json");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(body.error.code).toBe("not_found");
    expect(body.error.hints.length).toBeGreaterThan(0);
    expect(body.error.sitemap).toContain("sitemap-index.xml");
    expect(body.error.llms_txt).toContain("llms.txt");
  });

  it("answers /api/* with JSON even without an Accept header", async () => {
    const response = await get("/api/anything");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("answers markdown askers with a markdown recovery note", async () => {
    const response = await get("/nope", "text/markdown");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/markdown");
    expect(await response.text()).toContain("/sitemap-index.xml");
  });

  it("keeps the designed HTML page for browsers and bare curl", async () => {
    for (const accept of ["text/html", "*/*", undefined]) {
      const response = await get("/nope", accept);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toContain("This page ran off.");
    }
  });
});

describe("robustness", () => {
  it("sends no body for HEAD but keeps the headers", async () => {
    const response = await get("/pricing", "text/markdown", "HEAD");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(await response.text()).toBe("");
  });

  it("passes non-GET methods straight through", async () => {
    const response = await get("/pricing", "text/markdown", "POST");
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("still serves the site when the binding misbehaves", async () => {
    // A negotiation bug must never be able to 500 the marketing site.
    let calls = 0;
    const flaky = {
      async fetch(request: Request) {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return new Response("<!doctype html><h1>ok</h1>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      },
    };
    const response = await worker.fetch(
      new Request("https://agenta.ai/pricing", {
        headers: { accept: "text/markdown" },
      }),
      { ASSETS: flaky, MEDIA },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("ok");
  });
});

describe("release feed", () => {
  const FEED = '{"releases":[],"notices":[]}';
  const env = {
    ASSETS: assets({
      "/releases.json": { body: FEED, type: "application/json" },
    }),
    MEDIA,
  };
  const events: { url: string; body: Record<string, any> }[] = [];
  const realFetch = globalThis.fetch;
  let posthog: () => Promise<Response>;

  beforeEach(() => {
    events.length = 0;
    posthog = async () => new Response("{}", { status: 200 });
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      events.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return posthog();
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const feed = (query = "", ctx?: { waitUntil(p: Promise<unknown>): void }) =>
    worker.fetch(
      new Request(`https://agenta.ai/releases.json${query}`),
      env,
      ctx,
    );

  it("records the update check and returns the feed", async () => {
    const response = await feed(
      "?version=v0.131.0&kind=production&instance_id=inst-1",
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(FEED);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=3600, stale-while-revalidate=86400",
    );
    expect(events).toHaveLength(1);
    expect(events[0].url).toBe("https://us.posthog.com/i/v0/e/");
    expect(events[0].body).toMatchObject({
      api_key: "phc_hmVSxIjTW1REBHXgj2aw4HW9X6CXb6FzerBgP9XenC7",
      event: "instance_update_check",
      distinct_id: "inst-1",
      properties: {
        agenta_version: "v0.131.0",
        instance_kind: "production",
        $groups: { instance: "inst-1" },
      },
    });
    expect(events[0].body.properties).not.toHaveProperty(
      "$process_person_profile",
    );
  });

  it("records the test kind so test stacks can be filtered out", async () => {
    await feed("?version=v0.131.0&kind=test");

    expect(events[0].body.properties.instance_kind).toBe("test");
  });

  it.each([["?version=v0.131.0"], ["?version=v0.131.0&kind=staging"]])(
    "records no instance kind for %s",
    async (query) => {
      await feed(query);

      expect(events[0].body.properties.instance_kind).toBeNull();
    },
  );

  it("uses an anonymous id when only the version is sent", async () => {
    await feed("?version=v0.131.0");

    expect(events[0].body.distinct_id).toBe("anonymous");
    expect(events[0].body.properties.agenta_version).toBe("v0.131.0");
    expect(events[0].body.properties).not.toHaveProperty("$groups");
    expect(events[0].body.properties.$process_person_profile).toBe(false);
  });

  it("hands the event to waitUntil so the feed is not held", async () => {
    const pending: Promise<unknown>[] = [];
    const response = await feed("?version=v0.131.0", {
      waitUntil: (p) => pending.push(p),
    });

    expect(await response.text()).toBe(FEED);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(events).toHaveLength(1);
  });

  it.each([
    ["an error answer", async () => new Response("no", { status: 500 })],
    [
      "a network failure",
      async () => {
        throw new Error("down");
      },
    ],
  ])("still returns the feed when PostHog gives %s", async (_, answer) => {
    posthog = answer;
    const response = await feed("?version=v0.131.0&instance_id=inst-1");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(FEED);
  });

  it("sends no event without parameters", async () => {
    const response = await feed();

    expect(await response.text()).toBe(FEED);
    expect(events).toEqual([]);
  });
});
