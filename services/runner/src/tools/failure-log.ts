/**
 * What the runner log may say about a tool request that failed: the status, the size of the
 * answer and its error code. Never the answer itself, which can hold the user's content.
 */
export function describeFailedAnswer(status: number, bodyText: string): string {
  const code = answerErrorCode(bodyText);
  return (
    `HTTP ${status} bytes=${Buffer.byteLength(bodyText, "utf-8")}` +
    (code ? ` code=${code}` : "")
  );
}

/** The error code of an Agenta answer. Only a code-shaped value counts, so no free text passes. */
function answerErrorCode(bodyText: string): string | undefined {
  let detail: { code?: unknown; reason?: unknown } | undefined;
  try {
    detail = JSON.parse(bodyText)?.detail;
  } catch {
    return undefined;
  }
  return [detail?.code, detail?.reason].find(
    (value): value is string =>
      typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value),
  );
}
