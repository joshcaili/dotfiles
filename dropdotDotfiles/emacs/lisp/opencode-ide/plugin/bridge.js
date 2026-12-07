// SPDX-License-Identifier: GPL-3.0-or-later
import {timing, timingID} from "./timing.js";
export class Bridge {
  constructor(options, fetcher = fetch) {
    this.options = options;
    this.fetcher = fetcher;
  }
  async call(action, method = "GET", body, signal, diagnostic = {}) {
    const timeout = AbortSignal.timeout(5000);
    const requestID = timingID();
    const started = performance.now();
    const fields = {request_id: requestID, action, method, ...diagnostic};
    const elapsed = () => Math.round((performance.now() - started) * 100) / 100;
    let phase = "fetch", loopTimer;
    const onTimeout = () => timing("bridge.abort", {...fields, phase,
      reason: "timeout", elapsed_ms: elapsed()});
    const onCancel = () => timing("bridge.abort", {...fields, phase,
      reason: "caller", elapsed_ms: elapsed()});
    timeout.addEventListener("abort", onTimeout, {once: true});
    signal?.addEventListener("abort", onCancel, {once: true});
    // Measure JS scheduling stalls without changing the existing abort signal.
    let expected = performance.now() + 1000;
    const heartbeat = () => {
      const lag = performance.now() - expected;
      if (lag >= 250) timing("bridge.loop-lag", {...fields, lag_ms: Math.round(lag)});
      expected = performance.now() + 1000;
      loopTimer = setTimeout(heartbeat, 1000);
      loopTimer.unref?.();
    };
    loopTimer = setTimeout(heartbeat, 1000);
    loopTimer.unref?.();
    timing("bridge.send", {...fields, timeout_ms: 5000});
    try {
      const response = await this.fetcher(`${this.options.bridge}/${action}`, {
        method,
        headers: {authorization: `Bearer ${this.options.token}`, "content-type": "application/json",
          "x-opencode-ide-request-id": requestID,
          "x-opencode-ide-hook-id": diagnostic.hook_id ?? "",
          "x-opencode-ide-sent-ms": String(Date.now())},
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      timing("bridge.headers", {...fields, status: response.status, elapsed_ms: elapsed()});
      phase = "body";
      const result = await response.json();
      timing("bridge.body", {...fields, status: response.status, elapsed_ms: elapsed()});
      phase = "status";
      if (!response.ok) throw new Error(result.error ?? `Emacs bridge returned ${response.status}`);
      timing("bridge.end", {...fields, elapsed_ms: elapsed()});
      return result;
    } catch (error) {
      timing("bridge.failed", {...fields, phase, elapsed_ms: elapsed(),
        error_name: error?.name, error_code: error?.code,
        cause_name: error?.cause?.name, cause_code: error?.cause?.code,
        timeout_aborted: timeout.aborted,
        caller_aborted: signal?.aborted ?? false});
      throw error;
    } finally {
      clearTimeout(loopTimer);
      timeout.removeEventListener("abort", onTimeout);
      signal?.removeEventListener("abort", onCancel);
    }
  }
  async review(item, signal) {
    const {id} = await this.call("review", "POST", item, signal);
    try {
      for (;;) {
        signal?.throwIfAborted();
        let result;
        try {
          result = await this.call(`review/${id}`, "GET", undefined, signal);
        } catch (error) {
          // Mouse tracking and other editor interactions can defer HTTP
          // processing beyond one request deadline.  A timed-out read of an
          // existing review is not a rejected decision: keep polling that ID.
          // Creation, application, cancellation and all other failures retain
          // their existing behavior; no mutation is replayed here.
          if (signal?.aborted || error?.name !== "TimeoutError") throw error;
        }
        if (result?.status === "accepted") return result.content;
        if (result?.status === "rejected") throw new Error(result.reason ?? "Edit rejected in Emacs");
        await new Promise((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = setTimeout(() => {signal?.removeEventListener("abort", abort); resolve();}, 150);
          signal?.addEventListener("abort", abort, {once: true});
        });
      }
    } finally {
      // Delete also closes abandoned Ediffs. It never applies contents.
      await this.call(`review/${id}`, "DELETE").catch(() => {});
    }
  }
}

export function contextText(state) {
  const context = state.context;
  if (!context?.filePath) return "";
  if (context.text) {
    const start = context.selection?.start?.line;
    const end = context.selection?.end?.line;
    return `The user selected lines ${start}-${end} in ${context.filePath}:\n${context.text}`;
  }
  const cursor = context.cursor ? ` Cursor: line ${context.cursor.line}, column ${context.cursor.column}.` : "";
  return `The user opened ${context.filePath} in Emacs.${cursor} The file content has not been attached.`;
}

export function mayBindTuiSession(state, route) {
  return state.frontend !== "native" && route.type === "session" && route.sessionID !== state.nativeID;
}

export async function belongsToInstance(ctx, sessionID, nativeID, diagnostic) {
  const seen = new Set();
  while (sessionID && !seen.has(sessionID)) {
    if (sessionID === nativeID) return true;
    seen.add(sessionID);
    const started = performance.now();
    if (diagnostic) timing("hook.ancestry.start", {...diagnostic, lookup_session_id: sessionID});
    let result;
    try {
      result = await ctx.session.get({sessionID});
    } finally {
      if (diagnostic) timing("hook.ancestry.end", {...diagnostic,
        lookup_session_id: sessionID, elapsed_ms: performance.now() - started});
    }
    sessionID = result.data?.parentID;
  }
  return false;
}
