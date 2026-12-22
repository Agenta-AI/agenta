/**
 * What the runner log may say about a tool request that failed: how it failed, the size of the
 * answer and its error code. Never the answer itself, which can hold the user's content.
 */

/** A value the log may show as a code. Free text is not one. */
export function loggableCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value)
    ? value
    : undefined;
}

/** The size of an answer and the error code it carries, if any. */
function describeAnswer(text: string): string {
  const code = answerErrorCode(text);
  return (
    `bytes=${Buffer.byteLength(text, "utf-8")}` + (code ? ` code=${code}` : "")
  );
}

export function describeFailedAnswer(status: number, bodyText: string): string {
  return `HTTP ${status} ${describeAnswer(bodyText)}`;
}

/** The code of an Agenta error, either an HTTP answer's `detail` or a tool result's envelope. */
function answerErrorCode(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text);
    const error = parsed?.detail ?? parsed;
    return loggableCode(error?.code) ?? loggableCode(error?.reason);
  } catch {
    return undefined;
  }
}

/** The tool ran and answered with an error. The message, for the model, holds that answer. */
export class ToolAnswerError extends Error {
  constructor(
    message: string,
    private readonly answer: string,
  ) {
    super(message);
  }

  describe(): string {
    return `the tool answered with an error ${describeAnswer(this.answer)}`;
  }
}

/** Why a tool request failed, for the log. */
export function describeToolFailure(error: unknown): string {
  if (error instanceof ToolAnswerError) return error.describe();
  // The parser's message quotes the answer.
  if (error instanceof SyntaxError) return "the answer is not JSON";
  return error instanceof Error ? error.message : String(error);
}
