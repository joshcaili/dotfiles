// SPDX-License-Identifier: GPL-3.0-or-later
export class Bridge {
  constructor(options, fetcher = fetch) {
    this.options = options;
    this.fetcher = fetcher;
  }
  async call(action, method = "GET", body, signal) {
    const timeout = AbortSignal.timeout(5000);
    const response = await this.fetcher(`${this.options.bridge}/${action}`, {
      method,
      headers: {authorization: `Bearer ${this.options.token}`, "content-type": "application/json"},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `Emacs bridge returned ${response.status}`);
    return result;
  }
  async review(item, signal) {
    const {id} = await this.call("review", "POST", item, signal);
    try {
      for (;;) {
        signal?.throwIfAborted();
        const result = await this.call(`review/${id}`, "GET", undefined, signal);
        if (result.status === "accepted") return result.content;
        if (result.status === "rejected") throw new Error(result.reason ?? "Edit rejected in Emacs");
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
  return `The user opened ${context.filePath} in Emacs. The file content has not been attached.`;
}

export async function belongsToInstance(ctx, sessionID, nativeID) {
  const seen = new Set();
  while (sessionID && !seen.has(sessionID)) {
    if (sessionID === nativeID) return true;
    seen.add(sessionID);
    const result = await ctx.session.get({sessionID});
    sessionID = result.data?.parentID;
  }
  return false;
}
