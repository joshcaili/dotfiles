// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import {Bridge} from "../bridge.js";
import plugin from "../server.js";

async function capture(run) {
  const original = console.error, records = [];
  console.error = line => records.push(JSON.parse(line.slice(line.indexOf("{") )));
  try { await run(records); } finally { console.error = original; }
}

test("bridge correlates headers and separates response headers/body without logging contents", async () => {
  await capture(async records => {
    let sent;
    const bridge = new Bridge({bridge: "http://fixture/ide/editor", token: "SECRET"},
      async (_url, options) => {
        sent = options;
        return {ok: true, status: 200, json: async () => ({context: "PRIVATE"})};
      });
    assert.deepEqual(await bridge.call("state", "GET", undefined, undefined,
      {hook_id: "hook-one", hook: "context"}), {context: "PRIVATE"});
    assert.deepEqual(records.map(x => x.event), ["bridge.send", "bridge.headers", "bridge.body", "bridge.end"]);
    assert.ok(records.every(x => x.request_id === sent.headers["x-opencode-ide-request-id"]));
    assert.ok(records.every(x => x.hook_id === "hook-one"));
    assert.equal(sent.headers["x-opencode-ide-hook-id"], "hook-one");
    assert.equal(sent.headers.authorization, "Bearer SECRET");
    assert.equal(records[0].timeout_ms, 5000);
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE|SECRET/);
  });
});

test("bridge preserves body failures, HTTP errors, and logging failures", async () => {
  await capture(async records => {
    const failure = new SyntaxError("PRIVATE");
    const bridge = new Bridge({bridge: "http://fixture"}, async () => ({
      ok: true, status: 200, json: async () => {throw failure;},
    }));
    await assert.rejects(bridge.call("state"), error => error === failure);
    assert.equal(records.at(-1).phase, "body");
    assert.equal(records.at(-1).timeout_aborted, false);
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE/);
    const http = new Bridge({bridge: "http://fixture"}, async () => ({
      ok: false, status: 401, json: async () => ({error: "Original HTTP failure"}),
    }));
    await assert.rejects(http.call("state"), /Original HTTP failure/);
    assert.equal(records.at(-1).phase, "status");
  });
  const original = console.error;
  console.error = () => {throw new Error("logger failure");};
  try {
    const bridge = new Bridge({bridge: "http://fixture"}, async () => ({
      ok: true, status: 200, json: async () => ({ok: true}),
    }));
    assert.deepEqual(await bridge.call("state"), {ok: true});
  } finally {console.error = original;}
});

test("bridge keeps the actual five-second abort and original timeout error", async () => {
  await capture(async records => {
    let reason;
    const bridge = new Bridge({bridge: "http://fixture"}, (_url, {signal}) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
        reason = signal.reason; reject(reason);
      }, {once: true})));
    // AbortSignal timers and the diagnostic heartbeat are unref'd; keep this
    // standalone test alive while waiting for the real, unchanged deadline.
    const keepAlive = setInterval(() => {}, 1000);
    const start = performance.now();
    try { await assert.rejects(bridge.call("state"), error => error === reason && error.name === "TimeoutError"); }
    finally { clearInterval(keepAlive); }
    assert.ok(performance.now() - start >= 4900);
    assert.equal(records.at(-1).timeout_aborted, true);
    assert.equal(records.at(-1).phase, "fetch");
    assert.equal(records.at(-1).event, "bridge.failed");
    assert.equal(records.filter(x => x.event === "bridge.abort").length, 1);
    assert.equal(records.find(x => x.event === "bridge.abort").reason, "timeout");
  });
});

test("caller cancellation remains distinct and concurrent requests have unique IDs", async () => {
  await capture(async records => {
    const controller = new AbortController(), reason = new Error("PRIVATE cancellation");
    const bridge = new Bridge({bridge: "http://fixture"}, (_url, {signal}) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once: true})));
    const call = bridge.call("state", "GET", undefined, controller.signal);
    controller.abort(reason);
    await assert.rejects(call, e => e === reason);
    assert.equal(records.at(-1).caller_aborted, true);
    assert.equal(records.at(-1).timeout_aborted, false);
    assert.equal(records.find(x => x.event === "bridge.abort").reason, "caller");
    const successful = new Bridge({bridge: "http://fixture"}, async () => ({
      ok: true, status: 200, json: async () => ({}),
    }));
    await Promise.all([successful.call("state"), successful.call("state")]);
    assert.equal(new Set(records.filter(x => x.event === "bridge.send").map(x => x.request_id)).size, 3);
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE/);
  });
});

test("pre-model hook logs bridge versus OpenCode ancestry phases and rethrows identical errors", async () => {
  await capture(async records => {
    const fetcher = globalThis.fetch, hooks = new Map();
    const failure = new Error("ancestry failure");
    let fetchFailure;
    globalThis.fetch = async () => {
      if (fetchFailure) throw fetchFailure;
      return {ok: true, status: 200, json: async () => ({nativeID: "root"})};
    };
    try {
      await plugin.setup({options: {bridge: "http://fixture"}, location: {directory: "/project"},
        mcp: {transform: async () => {}}, tool: {transform: async () => {}},
        session: {hook: async (name, callback) => hooks.set(name, callback),
          get: async () => {throw failure;}},
      });
      await assert.rejects(hooks.get("context")({sessionID: "child", system: []}), e => e === failure);
      assert.equal(records.find(x => x.event === "hook.failed").phase, "ancestry");
      assert.ok(records.some(x => x.event === "hook.ancestry.end"));
      assert.equal(new Set(records.map(x => x.hook_id)).size, 1);
      const timedOut = new DOMException("PRIVATE", "TimeoutError");
      fetchFailure = timedOut;
      await assert.rejects(hooks.get("generate")({sessionID: "root", system: []}), e => e === timedOut);
      assert.equal(records.filter(x => x.event === "hook.failed").at(-1).phase, "bridge");
      assert.equal(records.at(-1).event, "hook.end");
    } finally {globalThis.fetch = fetcher;}
  });
});
