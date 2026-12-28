/**
 * What codex-acp sends, in the shape the rest of the runner reads.
 *
 * Tool policy, stored approvals, the tool index and the chat all read an MCP call as
 * `mcp.<server>.<tool>` and a shell call as the command the model wrote. codex-acp 2.18.0 titles
 * the first `<server>: <tool>` and wraps the second as `/usr/bin/bash -lc '<command>'`. The two
 * session entry points (`session-events.ts`) rewrite both, so nothing below them depends on the
 * adapter's wording.
 */

type Frame = Record<string, any>;

/**
 * The command inside Codex's `<shell> -lc <quoted command>`. The same rules codex-acp uses for
 * the title it shows (`stripShellPrefix`); a command with no such prefix comes back unchanged.
 */
export function unwrapShellCommand(command: string): string {
  const shell = /^(?:\/(?:[^\s/]+\/)*)?(?:bash|zsh|sh)\s+(?:-[lc]+\s+)?/.exec(command);
  if (!shell) return command;
  const inner = command.slice(shell[0].length);
  if (inner.startsWith("-")) return command;
  if (/^'[^']*'$/.test(inner)) return inner.slice(1, -1);
  if (/^"(?:[^"\\]|\\[\s\S])*"$/.test(inner)) {
    return inner
      .slice(1, -1)
      .replace(/\\([$`"\\\n])/g, (_, character) => (character === "\n" ? "" : character));
  }
  return inner;
}

/** One tool call, from a `tool_call` update or a permission request. Never changes its input. */
export function normalizeCodexToolCall<T>(toolCall: T): T {
  const frame = toolCall as Frame | undefined;
  const input = frame?.rawInput;
  if (!frame || !input || typeof input !== "object") return toolCall;
  if (
    frame._meta?.is_mcp_tool_call === true &&
    typeof input.server === "string" &&
    typeof input.tool === "string"
  ) {
    return { ...frame, title: `mcp.${input.server}.${input.tool}` } as T;
  }
  if (frame.kind === "execute" && typeof input.command === "string") {
    return {
      ...frame,
      rawInput: { ...input, command: unwrapShellCommand(input.command) },
    } as T;
  }
  return toolCall;
}

/**
 * The text of a message codex-acp wrote itself, such as the provider's error on a failed turn.
 * The model's own text carries a `messageId`; the adapter's does not.
 */
export function codexNoticeText(update: unknown): string | undefined {
  const frame = update as Frame | undefined;
  if (frame?.sessionUpdate !== "agent_message_chunk" || frame.messageId) return undefined;
  const text = frame.content?.text;
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/**
 * Whether the prompt was rejected because the Codex turn failed. The rejection says only
 * "Internal error": the reason is in the notice codex-acp sent before it (`codexNoticeText`).
 */
export function isCodexTurnFailure(err: unknown): boolean {
  return (err as Frame | undefined)?.data?.message === "Codex turn failed.";
}
