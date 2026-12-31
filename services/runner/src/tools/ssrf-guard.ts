/** The SDK and runner share explicit blocked and metadata ranges. */
import { isIP, isIPv4, isIPv6 } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { domainToASCII } from "node:url";
import { Agent, buildConnector, Dispatcher1Wrapper } from "undici";
import table from "./outbound_blocked_ranges.json" with { type: "json" };

const _TRUTHY = new Set([
  "true",
  "1",
  "t",
  "y",
  "yes",
  "on",
  "enable",
  "enabled",
]);

/**
 * Whether outbound egress is unrestricted. Mirrors the Python SDK/API flag: reads
 * `AGENTA_INSECURE_EGRESS_ALLOWED` (canonical) with the deprecated
 * `AGENTA_WEBHOOKS_ALLOW_INSECURE`
 * / `AGENTA_WEBHOOK_ALLOW_INSECURE` aliases. When true, http and private/loopback/link-local/
 * metadata targets are permitted (trusted/single-tenant deployments only). Read per-call so tests
 * and hot-reconfig see the current env.
 *
 * Defaults to restricted (unset -> false), as on the Python side (`env.py`'s `WebhooksConfig`
 * and the SDK). A self-hosted deployment that must reach private addresses sets it to `true`.
 */
export function insecureEgressAllowed(): boolean {
  const raw =
    process.env.AGENTA_INSECURE_EGRESS_ALLOWED ||
    process.env.AGENTA_WEBHOOKS_ALLOW_INSECURE ||
    process.env.AGENTA_WEBHOOK_ALLOW_INSECURE ||
    "false";
  return _TRUTHY.has(raw.toLowerCase());
}

const ranges = [...table.blocked, ...table.metadata];

/** [start, end] inclusive, both as 32-bit unsigned ints. */
type IPv4Range = [number, number];

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return (
    ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
  );
}

function cidr4(cidr: string): IPv4Range {
  const [base, prefixStr] = cidr.split("/");
  const prefix = Number(prefixStr);
  const start = ipv4ToInt(base);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (start & mask) >>> 0;
  // Broadcast = network | ~mask. Works for /0 (mask 0 -> 0xffffffff) where a shift-based
  // size overflows (JS shifts are mod 32, so `1 << 32` is `1`, not 2^32).
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  return [network, broadcast];
}

const IPV4_RANGES: IPv4Range[] = ranges
  .filter((cidr) => !cidr.includes(":"))
  .map(cidr4);

function isBlockedIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return IPV4_RANGES.some(([lo, hi]) => n >= lo && n <= hi);
}

/** Rewrite a trailing embedded IPv4 dotted-quad (e.g. `::ffff:93.184.216.34`) to its two hex
 *  hextets, so `expandIPv6` sees pure hex groups regardless of whether the caller already
 *  ran the literal through `new URL()` (which normalizes this for us). */
function normalizeEmbeddedIPv4(ip: string): string {
  const lastColon = ip.lastIndexOf(":");
  if (lastColon === -1) return ip;
  const tail = ip.slice(lastColon + 1);
  if (!isIPv4(tail)) return ip;
  const parts = tail.split(".").map(Number);
  const hi = ((parts[0] << 8) | parts[1]).toString(16);
  const lo = ((parts[2] << 8) | parts[3]).toString(16);
  return `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
}

/** Expand an IPv6 literal (already bracket-stripped) to 8 hextets, resolving `::`. */
function expandIPv6(rawIp: string): number[] | undefined {
  if (!isIPv6(rawIp)) return undefined;
  const ip = normalizeEmbeddedIPv4(rawIp.split("%", 1)[0]);
  const [head, tail] = ip.split("::");
  const headParts = head ? head.split(":").filter(Boolean) : [];
  const tailParts = tail ? tail.split(":").filter(Boolean) : [];
  const missing = 8 - headParts.length - tailParts.length;
  const zeros = tail !== undefined ? Array(Math.max(missing, 0)).fill("0") : [];
  const all = [...headParts, ...zeros, ...tailParts];
  if (!all.every((h) => /^[0-9a-f]{1,4}$/i.test(h))) return undefined;
  return all.map((h) => Number.parseInt(h, 16));
}

function hextetsToBigInt(hextets: number[]): bigint {
  let value = 0n;
  for (const h of hextets) value = (value << 16n) | BigInt(h);
  return value;
}

/** [start, end] inclusive, both as 128-bit unsigned bigints. */
type IPv6Range = [bigint, bigint];

const IPV6_MAX = (1n << 128n) - 1n;

function cidr6(cidr: string): IPv6Range {
  const [base, prefixStr] = cidr.split("/");
  const prefix = Number(prefixStr);
  const hextets = expandIPv6(base);
  if (!hextets) throw new Error(`Invalid IPv6 range: ${cidr}`);
  const start = hextetsToBigInt(hextets);
  const mask =
    prefix === 0 ? 0n : (IPV6_MAX << BigInt(128 - prefix)) & IPV6_MAX;
  const network = start & mask;
  const broadcast = network | (~mask & IPV6_MAX);
  return [network, broadcast];
}

const IPV6_RANGES: IPv6Range[] = ranges
  .filter((cidr) => cidr.includes(":"))
  .map(cidr6);

function embeddedIPv4(hextets: number[]): string | undefined {
  const [h0, h1, h2, h3, h4, h5] = hextets;
  const isMapped =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff;
  if (!isMapped) return undefined;
  const [a, b] = [hextets[6] >> 8, hextets[6] & 0xff];
  const [c, d] = [hextets[7] >> 8, hextets[7] & 0xff];
  return `${a}.${b}.${c}.${d}`;
}

function isBlockedIPv6(bare: string): boolean {
  const hextets = expandIPv6(bare);
  if (!hextets) return true;

  const mapped = embeddedIPv4(hextets);
  if (mapped) return isBlockedIPv4(mapped);

  const n = hextetsToBigInt(hextets);
  return IPV6_RANGES.some(([lo, hi]) => n >= lo && n <= hi);
}

/** True if `host` (a literal IPv4/IPv6 address) falls in a blocked range. */
export function isBlockedIpLiteral(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIPv4(bare)) return isBlockedIPv4(bare);
  if (bare.includes(":")) return isBlockedIPv6(bare);
  return false;
}

export function normalizeHostDots(host: string): string {
  return host.replace(/[\u3002\uff0e\uff61]/g, ".");
}

function normalizeHost(host: string): string {
  const spelling = normalizeHostDots(host)
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (spelling.includes(":")) return spelling;
  // WHATWG parsing can decode escapes and discard delimiters or controls.
  if (/[%/\\?#\s\x00-\x1f]/.test(spelling)) return "";
  const ascii = domainToASCII(spelling).replace(/\.$/, "");
  // domainToASCII also rewrites noncanonical numeric hosts to IPv4.
  if (isIPv4(ascii) && ascii !== spelling.replace(/\.$/, "")) return "";
  // DNS names of real services can contain underscores.
  return ascii
    .split(".")
    .every((label) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))
    ? ascii
    : "";
}

export function isBlockedHostName(host: string): boolean {
  const name = normalizeHost(host);
  if (
    !name ||
    name === "localhost" ||
    name === "localhost.localdomain" ||
    name.endsWith(".localhost") ||
    name === "metadata.google.internal"
  )
    return true;
  if (name.includes(":")) return !isIPv6(name);
  return (
    !isIPv4(name) &&
    name.split(".").every((part) => /^(?:[0-9]+|0x[0-9a-f]+)$/.test(part))
  );
}

export function isBlockedHost(
  host: string,
  allowInsecure = insecureEgressAllowed(),
): boolean {
  return (
    !allowInsecure &&
    (isBlockedHostName(host) || isBlockedIpLiteral(normalizeHost(host)))
  );
}

// The same limit as in agenta/sdk/utils/net.py.
const LOOKUP_TIMEOUT_MS = 10_000;

export interface SsrfGuardResult {
  /** Set when the URL is rejected; `undefined` means it is allowed. */
  error?: string;
  /** The literal IP(s) the host resolved to, when resolution happened. */
  resolvedIps?: string[];
}

/**
 * Resolve `hostname` via DNS and reject if any resolved address is blocked. A literal IP
 * host (already caught by `isBlockedIpLiteral` at the call site) does not need this — this
 * is the rebind-protection path for actual hostnames.
 */
export async function resolveAndCheckHost(
  hostname: string,
  allowInsecure = false,
): Promise<SsrfGuardResult> {
  if (!allowInsecure && isBlockedHostName(hostname))
    return { error: `host is not allowed: ${hostname}` };
  const bare = normalizeHost(hostname);
  if (isIPv4(bare) || isIPv6(bare)) {
    return !allowInsecure && isBlockedIpLiteral(bare)
      ? { error: `host resolves to a blocked IP range: ${bare}` }
      : { resolvedIps: [bare] };
  }
  let results: { address: string }[];
  let timer: NodeJS.Timeout | undefined;
  try {
    const answers = await Promise.race([
      dnsLookup(hostname, { all: true, verbatim: true }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), LOOKUP_TIMEOUT_MS);
      }),
    ]);
    if (!answers) return { error: "lookup_timeout" };
    results = answers;
  } catch {
    return { error: `host could not be resolved: ${hostname}` };
  } finally {
    clearTimeout(timer);
  }
  if (!results.length || results.some(({ address }) => !isIP(address))) {
    return { error: `host could not be resolved: ${hostname}` };
  }
  const blocked = results.find((r) => isBlockedIpLiteral(r.address));
  if (blocked && !allowInsecure) {
    return { error: `host resolves to a blocked IP range: ${blocked.address}` };
  }
  return { resolvedIps: results.map((r) => r.address) };
}

export function mcpHostAllowlist(): Set<string> {
  return new Set(
    (process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

// Node 24 fetch uses the legacy dispatcher interface. Keep its wrapper and
// the underlying Agent together for the lifetime of each policy snapshot.
type FetchDispatcher = NonNullable<RequestInit["dispatcher"]>;
const pools = new Map<
  string,
  { allowlist: string; dispatcher: FetchDispatcher }
>();

export function tenantDispatcher(
  policy: "mcp" | "default" = "default",
): FetchDispatcher {
  const insecure = insecureEgressAllowed();
  const key = policy + ":" + insecure;
  const hosts = policy === "mcp" ? mcpHostAllowlist() : new Set<string>();
  const allowlist = JSON.stringify([...hosts]);
  const cached = pools.get(key);
  if (cached?.allowlist === allowlist) return cached.dispatcher;

  const allowed = (host: string) =>
    insecure || hosts.has(isIPv6(host) ? `[${host}]` : host.toLowerCase());
  const connect = buildConnector({
    allowH2: false,
    autoSelectFamily: true,
    lookup(host, options, callback) {
      void resolveAndCheckHost(host, allowed(host)).then(
        ({ error, resolvedIps }) => {
          if (!resolvedIps?.length) {
            callback(new Error(error), []);
            return;
          }
          const addresses = resolvedIps.map((address) => ({
            address,
            family: isIP(address),
          }));
          if (options.all) callback(null, addresses);
          else callback(null, addresses[0].address, addresses[0].family);
        },
      );
    },
  });
  const agent = new Agent({
    connect(options, callback) {
      // Node skips lookup entirely for literals.
      if (isBlockedHost(options.hostname, allowed(options.hostname))) {
        callback(new Error("host is not allowed"), null);
        return;
      }
      connect(options, callback);
    },
  });
  const dispatcher = new Dispatcher1Wrapper(
    agent,
  ) as unknown as FetchDispatcher;
  pools.set(key, { allowlist, dispatcher });
  void cached?.dispatcher.close();
  return dispatcher;
}
