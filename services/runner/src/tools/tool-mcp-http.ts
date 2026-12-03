/**
 * Internal gateway-tool MCP server (loopback HTTP).
 *
 * THIS IS THE INTERNAL DELIVERY CHANNEL — not a user MCP capability. Harnesses that accept
 * tools over MCP only (Claude Code) cannot receive Agenta gateway/callback tools natively the
 * way Pi does (Pi loads them through the bundled extension). So the runner stands up this tiny
 * MCP endpoint, synthesized from the run's already-resolved `customTools`, and advertises it to
 * the harness as a `type: "http"` MCP server. On `tools/call` it runs the resolved tool through
 * the SAME dispatch the Pi path uses (`runResolvedTool` → relay → `/tools/call`), so every
 * credentialed action still happens server-side in runner memory.
 *
 * Why HTTP on loopback:
 *  - No runner-host child process. This endpoint is served by the already-running runner process
 *    and is reachable only from loopback.
 *  - Reuses #4834's proven transport. Claude consumes a `type: "http"` MCP server natively (the
 *    bundled `@agentclientprotocol/claude-agent-acp` maps it to the Claude SDK's HTTP MCP client).
 *
 * This server is INDEPENDENT of the user MCP capability (`engines/sandbox_agent/mcp.ts`
 * `toAcpMcpServers`): external HTTP MCP is passed separately and this internal channel remains
 * its own thing.
 *
 * Transport: MCP Streamable HTTP in stateless JSON mode. The MCP client (`@modelcontextprotocol/sdk`
 * `StreamableHTTPClientTransport`) POSTs JSON-RPC with `Accept: application/json, text/event-stream`;
 * we always answer a request with a single `application/json` JSON-RPC response (no SSE), `202` for
 * a notification (no body), and `405` for the `GET`/`DELETE` stream-management verbs the client
 * tolerates. No session id, no streaming — the simplest conformant server. Pin against the MCP SDK
 * version bundled with the installed Claude harness if the framing ever drifts.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import type { ResolvedToolSpec } from "../protocol.ts";
import { EMPTY_OBJECT_SCHEMA, MAX_BODY_BYTES } from "./callback.ts";
import { runResolvedToolAllowingPause } from "./dispatch.ts";
import { GATEWAY_RUN_CALL_REF } from "./gateway-policy.ts";
import { RELAY_PAUSED } from "./relay-client.ts";
import { mcpHarnessCallId } from "./relay-protocol.ts";
import type { ClientToolRelay } from "./client-tool-relay.ts";
import type { ExecutableToolGate } from "./executable-tool-gate.ts";
import { assertRequiredArguments, specInputSchema } from "./spec-schema.ts";
import { toolSpecsByName } from "./public-spec.ts";

type Log = (message: string) => void;

const DEFAULT_PROTOCOL = "2025-06-18";
/** Loopback only: never reachable off-host. Access also requires a per-server bearer token. */
const HOST = "127.0.0.1";

/**
 * A paused loopback tool call. The handler returns this sentinel instead of a JSON-RPC response
 * so the harness cannot settle the call before the pending interaction is observed.
 */
const MCP_PAUSED = Symbol("mcp-paused");

/** Options for the internal MCP server's tool seams and engine abort signal. */
export interface InternalToolMcpServerOptions {
  /** When set, a `client` tool call is paused through this relay instead of relayed/executed. */
  clientToolRelay?: ClientToolRelay;
  /** When set, executable tool calls must pass this gate before dispatch. */
  executableToolGate?: ExecutableToolGate;
  /** Fired by the engine on pause/teardown; destroys any in-flight request SOCKET so no
   *  response settles late. It does NOT cancel the execution: a `runResolvedTool` dispatch
   *  already running keeps running server-side to completion (its result is just never
   *  written). Threading this signal into dispatch is a known follow-up. */
  signal?: AbortSignal;
  log?: Log;
}

export interface InternalToolMcpServer {
  /** The loopback URL to advertise to the harness as a `type: "http"` MCP server. */
  url: string;
  /** Per-server credential to advertise only as the endpoint's Authorization header. */
  authorizationToken: string;
  /** Stop the server and release the port. Idempotent; safe in the engine `finally`. */
  close: () => Promise<void>;
}

/** An MCP tool-error result (`isError`) so the model can recover, not a crash. */
function mcpToolError(id: unknown, err: unknown): unknown {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [
        {
          type: "text",
          text: err instanceof Error ? err.message : String(err),
        },
      ],
      isError: true,
    },
  };
}

/**
 * Handle one MCP JSON-RPC message. Returns the JSON-RPC response object, `undefined` for a
 * notification (no `id`), or the `MCP_PAUSED` sentinel for a paused tool call (the listener
 * then aborts the request with no body). Takes the specs and relay dir in-process rather than
 * from env, and dispatches a non-`client` `tools/call` to `runResolvedTool`.
 */
async function handle(
  message: any,
  specByName: Map<string, ResolvedToolSpec>,
  specs: ResolvedToolSpec[],
  relayDir: string,
  clientToolRelay: ClientToolRelay | undefined,
  executableToolGate: ExecutableToolGate | undefined,
  log: Log,
  signal?: AbortSignal,
): Promise<unknown | undefined | typeof MCP_PAUSED> {
  const { id, method, params } = message ?? {};

  // Notifications (no id, e.g. notifications/initialized) need no response.
  if (id === undefined || id === null) return undefined;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? DEFAULT_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "agenta-tools", version: "0.1.0" },
      },
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        // Advertise EVERY spec, including `client` tools (e.g. request_connection): the model
        // must SEE them to call them; the runner pauses the call in `tools/call` below rather
        // than executing it. (`buildToolMcpServers` already dropped `client` specs when no relay
        // is wired.) Only public metadata (name/description/inputSchema) crosses to the harness
        // — never the callRef, code, scoped env, or callback auth, which stay in runner memory.
        tools: specs.map((s) => ({
          name: s.name,
          description: s.description ?? s.name,
          // Read via the shared accessor (camelCase `inputSchema` OR snake-case
          // `input_schema`). Reading `s.inputSchema` alone advertised an EMPTY schema for every
          // snake-case platform-catalog tool (`request_connection`, `commit_revision`), so
          // Claude received no argument schema — a live bug, not just a client-tool one.
          inputSchema:
            (specInputSchema(s) as Record<string, unknown>) ??
            EMPTY_OBJECT_SCHEMA,
        })),
      },
    };
  }

  if (method === "tools/call") {
    const name = params?.name;
    const spec = specByName.get(name);
    if (!spec) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `unknown tool: ${name}` },
      };
    }

    // `client` tools are browser-fulfilled across a turn boundary: pause them through the shared
    // relay instead of executing. Validate required args FIRST so an under-specified call returns
    // a normal MCP tool error and the model retries (same guard the Pi path has), rather than
    // pausing a half-specified call.
    if ((spec.kind ?? "callback") === "client") {
      try {
        assertRequiredArguments(spec, params?.arguments);
      } catch (err) {
        return mcpToolError(id, err);
      }
      if (!clientToolRelay) {
        return mcpToolError(
          id,
          new Error(
            `client tool '${spec.name}' cannot be delivered on this run`,
          ),
        );
      }
      const callId = randomUUID();
      const request = {
        id: callId,
        toolCallId: callId,
        toolName: spec.name,
        input: params?.arguments,
        spec,
      };
      const decision = await clientToolRelay.onClientTool(request);
      if (decision === "pendingApproval") {
        clientToolRelay.onPause?.(request);
        // No JSON-RPC result: the request listener aborts this in-flight request (see MCP_PAUSED).
        return MCP_PAUSED;
      }
      if (decision === "deny") {
        return mcpToolError(
          id,
          new Error(`Client tool '${spec.name}' was denied.`),
        );
      }
      // Resume: the browser already fulfilled the call; return its structured output as content.
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            { type: "text", text: JSON.stringify(decision.output ?? {}) },
          ],
        },
      };
    }

    let callId: string | undefined;
    if (executableToolGate) {
      try {
        assertRequiredArguments(spec, params?.arguments);
      } catch (err) {
        return mcpToolError(id, err);
      }
      callId = randomUUID();
      const verdict = await executableToolGate.onExecutableTool({
        id: callId,
        toolCallId: callId,
        toolName: spec.name,
        input: params?.arguments,
        spec,
      });
      if (verdict.kind === "deny") {
        return mcpToolError(id, new Error(verdict.reason));
      }
      if (verdict.kind === "pendingApproval") {
        executableToolGate.onPause?.();
        return MCP_PAUSED;
      }
    }

    try {
      // The channel holds only public metadata; execution relays to the runner via the relay
      // dir, where the private spec + callback auth are applied server-side. A unique id per
      // call keeps parallel calls from colliding.
      const text = await runResolvedToolAllowingPause(spec, params?.arguments, {
        // The harness's own call id when it sends one (see `mcpHarnessCallId`).
        toolCallId: mcpHarnessCallId(params) ?? callId ?? randomUUID(),
        relayDir,
        // The harness gave up on this call, or the turn ended: stop the call (through the
        // relay's cancel marker) so a wait on the API ends and consumes nothing.
        signal,
      });
      // A gateway call whose compiled permission is `ask` parks at the relay seam, below this
      // handler. The turn has already ended; answer the way an in-process pause does so the
      // harness cannot settle the call, rather than reporting a tool error for a real pause.
      if (text === RELAY_PAUSED) return MCP_PAUSED;
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }] },
      };
    } catch (err) {
      // Surface as an MCP tool error (isError) so the model can recover, not a crash.
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: err instanceof Error ? err.message : String(err),
            },
          ],
          isError: true,
        },
      };
    }
  }

  log(`unknown method: ${method}`);
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `method not found: ${method}` },
  };
}

/** Read the full request body, rejecting anything over the size cap. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

/** Authenticate a bearer token without leaking comparison timing for equal-length values. */
function hasValidAuthorization(
  authorization: string | undefined,
  expectedToken: string,
): boolean {
  if (!authorization) return false;
  const [scheme, presentedToken, ...extra] = authorization.split(" ");
  if (
    scheme?.toLowerCase() !== "bearer" ||
    !presentedToken ||
    extra.length > 0
  ) {
    return false;
  }
  const presented = Buffer.from(presentedToken);
  const expected = Buffer.from(expectedToken);
  return (
    presented.length === expected.length && timingSafeEqual(presented, expected)
  );
}

/**
 * Start the internal gateway-tool MCP server on loopback. Returns the URL to advertise and a
 * `close()`. The caller decides whether to start it; this function does not filter — it serves
 * whatever specs it is given. Tool seams run before dispatch; `options.signal` destroys any
 * in-flight request so a paused call never settles late.
 */
export function startInternalToolMcpServer(
  specs: ResolvedToolSpec[],
  relayDir: string,
  options: InternalToolMcpServerOptions = {},
): Promise<InternalToolMcpServer> {
  const {
    clientToolRelay,
    executableToolGate,
    signal,
    log = () => {},
  } = options;
  const authorizationToken = randomBytes(32).toString("base64url");
  const specByName = toolSpecsByName(specs);
  // Track in-flight responses so the engine abort signal can destroy them deterministically (a
  // paused tool destroys its OWN response below; the signal is the backstop for any other
  // request still open when the turn ends).
  const active = new Set<ServerResponse>();
  // The abort of each pending `tools/call`, by JSON-RPC id, for `notifications/cancelled`.
  // The id keeps its JSON type: `1` and `"1"` are two different requests.
  const pendingCalls = new Map<string | number, AbortController>();

  /** Abort a paused request: destroy the socket with no body written, so nothing settles late. */
  const abortPaused = (res: ServerResponse): void => {
    active.delete(res);
    res.destroy();
  };

  const requestListener = (req: IncomingMessage, res: ServerResponse): void => {
    active.add(res);
    // This request's own abort: the client closed it before the answer was written, or sent
    // `notifications/cancelled` for its JSON-RPC id (Claude Code does on its tool timeout, and
    // keeps the request open). Combined with the engine's teardown signal.
    const requestAbort = new AbortController();
    const callSignal = signal
      ? AbortSignal.any([signal, requestAbort.signal])
      : requestAbort.signal;
    // The calls this request registered, each with its own abort. A batch gives every call
    // its own abort, so cancelling one call leaves its siblings running.
    const callAborts = new Map<string | number, AbortController>();
    res.on("close", () => {
      active.delete(res);
      for (const [key, abort] of callAborts) {
        if (pendingCalls.get(key) === abort) pendingCalls.delete(key);
      }
      if (!res.writableFinished) requestAbort.abort();
    });
    // Authenticate every MCP transport verb before dispatching or revealing method support.
    if (!hasValidAuthorization(req.headers.authorization, authorizationToken)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "unauthorized" },
        }),
      );
      return;
    }

    // The MCP Streamable-HTTP client opens a GET SSE stream and sends a DELETE on close; this
    // stateless server offers neither, so it returns 405 (the client tolerates 405 for both).
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST" });
      res.end(JSON.stringify({ error: "method not allowed" }));
      return;
    }

    readBody(req)
      .then(async (raw) => {
        let parsed: any;
        try {
          parsed = JSON.parse(raw);
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "parse error" },
            }),
          );
          return;
        }
        // A cancellation names the request it stops; it needs no answer of its own.
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
          if (message?.method === "notifications/cancelled") {
            const requestId = message?.params?.requestId;
            if (typeof requestId === "string" || typeof requestId === "number") {
              pendingCalls.get(requestId)?.abort();
            }
          } else if (
            message?.method === "tools/call" &&
            (typeof message?.id === "string" || typeof message?.id === "number")
          ) {
            const abort = Array.isArray(parsed)
              ? new AbortController()
              : requestAbort;
            pendingCalls.set(message.id, abort);
            callAborts.set(message.id, abort);
          }
        }
        // A batch is an array; handle each and answer with an array of the responses that have
        // an id (notifications produce none).
        if (Array.isArray(parsed)) {
          // Two kinds of call cannot safely participate in concurrent batch execution, for the
          // same reason: both can PAUSE, and a pause aborts the whole batch. Every sibling that
          // already ran is then a side effect with no result — the model never learns it
          // happened, and the obvious recovery is to send it again. Preflight the whole batch so
          // no sibling executes at all.
          //
          //  - A client tool, which crosses a turn boundary to the browser.
          //  - A `gateway.run` call, which pauses at the relay seam when its compiled permission
          //    is `ask`. Rejecting is what keeps the paused case honest; serializing the batch
          //    would still leave the items ahead of it executed and discarded.
          //
          // `gateway.search` is deliberately not here: it cannot pause, and re-running a read is
          // harmless. The single-call path is untouched either way.
          let unbatchable: string | undefined;
          for (const message of parsed) {
            if (message?.method !== "tools/call") continue;
            const spec = specByName.get(message?.params?.name);
            if (!spec) continue;
            if ((spec.kind ?? "callback") === "client") {
              unbatchable = "client";
              break;
            }
            if (spec.callRef === GATEWAY_RUN_CALL_REF) {
              unbatchable = `'${message.params.name}'`;
              break;
            }
          }
          if (unbatchable) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message: `${unbatchable} tools/call is not supported in a batch; send it on its own`,
                },
              }),
            );
            return;
          }
          const abortOf = (m: any) =>
            typeof m?.id === "string" || typeof m?.id === "number"
              ? callAborts.get(m.id)
              : undefined;
          const responses = await Promise.all(
            parsed.map((m) => {
              const own = abortOf(m);
              return handle(
                m,
                specByName,
                specs,
                relayDir,
                clientToolRelay,
                executableToolGate,
                log,
                own ? AbortSignal.any([callSignal, own.signal]) : callSignal,
              );
            }),
          );
          // A paused tool in the batch aborts the whole request (no result for any).
          if (responses.some((r) => r === MCP_PAUSED)) {
            abortPaused(res);
            return;
          }
          // A cancelled call gets no response; its siblings keep theirs.
          const out = responses.filter(
            (r, i) => r !== undefined && !abortOf(parsed[i])?.signal.aborted,
          );
          if (out.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(out));
          return;
        }

        const response = await handle(
          parsed,
          specByName,
          specs,
          relayDir,
          clientToolRelay,
          executableToolGate,
          log,
          callSignal,
        );
        if (requestAbort.signal.aborted) {
          // Cancelled: the client reads no answer. End the request if it is still open.
          if (!res.writableEnded) {
            res.writeHead(202);
            res.end();
          }
          return;
        }
        if (response === MCP_PAUSED) {
          // A paused tool emits no JSON-RPC result and aborts the in-flight request.
          abortPaused(res);
          return;
        }
        if (response === undefined) {
          // Notification: no body. 202 Accepted is the streamable-HTTP convention.
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(response));
      })
      .catch((err) => {
        log(
          `request error: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32603, message: "internal error" },
            }),
          );
        }
      });
  };

  const server: Server = createServer(requestListener);

  // Belt and suspenders: on pause/teardown the engine fires this signal; destroy every in-flight
  // request so a handler that has not yet returned cannot write a result after the turn ended.
  // SOCKETS only: a `runResolvedTool` execution already dispatched keeps running server-side —
  // this abort suppresses its response, it does not stop it (signal-threading into dispatch is a
  // known follow-up).
  const onAbort = (): void => {
    for (const res of [...active]) res.destroy();
    active.clear();
    server.closeAllConnections?.();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    // Port 0 -> the OS assigns an ephemeral free port, read back from address().
    server.listen(0, HOST, () => {
      const address = server.address() as AddressInfo | null;
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("internal tool MCP server has no bound port"));
        return;
      }
      const url = `http://${HOST}:${address.port}/mcp`;
      log(`internal tool MCP server on ${url} serving ${specs.length} tool(s)`);
      resolve({
        url,
        authorizationToken,
        close: () =>
          new Promise<void>((done) => {
            signal?.removeEventListener("abort", onAbort);
            server.close(() => done());
            // Drop keep-alive sockets so close() resolves promptly even if a client lingers.
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
