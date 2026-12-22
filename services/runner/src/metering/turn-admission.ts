/**
 * The platform's admission of one turn that may run a sandbox on its own provider account, and
 * what the turn holds while it runs: a slot in its organization's count of running turns, the
 * plan's turn limit, and the billing window of its session's sandboxes.
 *
 * A refused turn never starts: the person reads the platform's own sentence and its stable class.
 * An admitted turn runs to its end, or to the plan's turn limit; its balance never stops it.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { sandboxProviderTraits } from "../config/runner-config.ts";
import { resolveSandboxProviderId } from "../engines/sandbox_agent/run-plan.ts";
import { platformCredentialForRequest } from "../engines/sandbox_agent/runtime-policy.ts";

import { runWithTurnLimit } from "../engines/sandbox_agent/run-limits.ts";
import type { AgentRunRequest, AgentRunResult, EmitEvent } from "../protocol.ts";
import {
  admitSandboxTurn,
  beginMeteredTurn,
  holdTurnSlot,
  meteredTurnKey,
  sandboxMeteringEnabled,
} from "./sandbox-usage.ts";

/**
 * Run a turn on its sandbox provider. A turn that may run a sandbox on the platform's provider
 * account starts only once the platform admits it: the caller and its organization are under the
 * platform's limits on admission requests, and, with the wallet on, the caller's wallet can spend and
 * its organization runs fewer turns than its plan allows. The result names the provider that ran,
 * so the caller's trace shows it.
 */
export async function runOnSandboxProvider(
  request: AgentRunRequest,
  turnId: () => string,
  emit: EmitEvent | undefined,
  dispatch: () => Promise<AgentRunResult>,
  deps: { admit?: typeof admitSandboxTurn; holdSlot?: typeof holdTurnSlot } = {},
): Promise<AgentRunResult & { sandbox: string }> {
  const sandbox = resolveSandboxProviderId(request);
  if (!sandboxProviderTraits(sandbox).commandsInRemoteSandbox) {
    return { ...(await dispatch()), sandbox };
  }
  return { ...(await runAdmittedTurn(request, turnId(), emit, dispatch, deps)), sandbox };
}

export async function runAdmittedTurn(
  request: AgentRunRequest,
  turnId: string,
  emit: EmitEvent | undefined,
  run: () => Promise<AgentRunResult>,
  deps: { admit?: typeof admitSandboxTurn; holdSlot?: typeof holdTurnSlot } = {},
): Promise<AgentRunResult> {
  const sessionId = request.sessionId?.trim() || undefined;
  // Not tied to the wallet switch: the platform's limits on admission requests per user and per
  // organization apply whether or not it meters sandboxes.
  const authorization = platformCredentialForRequest(request);
  const admission = await (deps.admit ?? admitSandboxTurn)(authorization, turnId, sessionId);
  if (!admission.admitted) {
    // The platform may have taken a slot and a session hold before its answer was lost.
    if (admission.outcomeUnknown && sandboxMeteringEnabled()) {
      (deps.holdSlot ?? holdTurnSlot)(authorization, turnId, sessionId, { heartbeat: false }).release();
    }
    emit?.({ type: "error", message: admission.message, code: admission.code });
    return { ok: false, error: admission.message };
  }
  // A turn that holds a slot beats until it ends; a session turn without one still releases at the
  // end, which ends the gateway's hold on its session.
  const slot =
    // A held slot is given back with the credential that took it. A session turn without one
    // releases only where this runner meters, so a wallet-off deployment posts nothing.
    admission.slotHeld || (sessionId && sandboxMeteringEnabled())
      ? (deps.holdSlot ?? holdTurnSlot)(authorization, turnId, sessionId, { heartbeat: admission.slotHeld === true })
      : undefined;
  const turn: AdmittedTurn = { sessionId };
  const end = (): void => {
    if (openTurns.get(turnId) === end) openTurns.delete(turnId);
    turn.ended = true;
    turn.endWindow?.();
    slot?.release();
  };
  openTurns.set(turnId, end);
  try {
    return await admittedTurnStorage.run(turn, () => runWithTurnLimit(admission.turnLimit, run));
  } finally {
    end();
  }
}

interface AdmittedTurn {
  sessionId?: string;
  endWindow?: () => void;
  ended?: boolean;
}

const admittedTurnStorage = new AsyncLocalStorage<AdmittedTurn>();

/**
 * The session pool resolved this turn's project: open its billing window under the pool's own
 * key, so the warm sandbox it reuses or parks is billed only while this turn runs. Called once
 * per dispatch, before the sandbox is acquired.
 */
export function noteTurnScope(projectId: string): void {
  const turn = admittedTurnStorage.getStore();
  if (!turn || turn.ended || turn.endWindow) return;
  const key = meteredTurnKey(projectId, turn.sessionId);
  if (key) turn.endWindow = beginMeteredTurn(key);
}

/** Each admitted turn's ending, until it runs; both endings below are idempotent. */
const openTurns = new Map<string, () => void>();

/**
 * End an admitted turn whose run never settled: the runner closed it without its result
 * (`awaitTurnOrAbandon`). Its billing window closes and its slot goes back now; whatever the
 * abandoned run still does is not this turn's any more.
 */
export function endAbandonedTurn(turnId: string | undefined): void {
  if (turnId) openTurns.get(turnId)?.();
}
