// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import {Bridge} from "../bridge.js";

test("review keeps its existing proposal after status-poll timeouts", async () => {
  const bridge = new Bridge({}), calls = [];
  let polls = 0;
  bridge.call = async (action, method) => {
    calls.push([action, method]);
    if (action === "review") return {id: "existing"};
    if (method === "DELETE") return {};
    if (++polls <= 2) throw new DOMException("Editor was busy", "TimeoutError");
    assert.ok(!calls.some(([, verb]) => verb === "DELETE"));
    return {status: "accepted", content: "user-reviewed contents"};
  };
  assert.equal(await bridge.review({}), "user-reviewed contents");
  assert.equal(calls.filter(([, verb]) => verb === "POST").length, 1);
  assert.equal(calls.filter(([, verb]) => verb === "GET").length, 3);
  assert.deepEqual(calls.at(-1), ["review/existing", "DELETE"]);
});

test("review rejection remains final after an earlier delayed status check", async () => {
  const bridge = new Bridge({}), calls = [];
  let polls = 0;
  bridge.call = async (action, method) => {
    calls.push([action, method]);
    if (action === "review") return {id: "existing"};
    if (method === "DELETE") return {};
    if (++polls === 1) throw new DOMException("Editor was busy", "TimeoutError");
    return {status: "rejected", reason: "User declined"};
  };
  await assert.rejects(bridge.review({}), /User declined/);
  assert.equal(polls, 2);
  assert.deepEqual(calls.at(-1), ["review/existing", "DELETE"]);
});

test("creation timeouts and non-timeout status failures are never retried", async () => {
  for (const creation of [true, false]) {
    const bridge = new Bridge({}), calls = [];
    const failure = creation ? new DOMException("Creation timed out", "TimeoutError")
      : new Error("Unknown review");
    bridge.call = async (action, method) => {
      calls.push([action, method]);
      if (action === "review") {
        if (creation) throw failure;
        return {id: "existing"};
      }
      if (method === "DELETE") return {};
      throw failure;
    };
    await assert.rejects(bridge.review({}), error => error === failure);
    assert.equal(calls.filter(([, verb]) => verb === "POST").length, 1);
    assert.equal(calls.filter(([, verb]) => verb === "GET").length, creation ? 0 : 1);
  }
});

test("caller cancellation ends a delayed review without another poll", async () => {
  const bridge = new Bridge({}), controller = new AbortController(), calls = [];
  const failure = new DOMException("Cancelled by caller", "AbortError");
  bridge.call = async (action, method) => {
    calls.push([action, method]);
    if (action === "review") return {id: "existing"};
    if (method === "DELETE") return {};
    controller.abort(failure);
    throw failure;
  };
  await assert.rejects(bridge.review({}, controller.signal), error => error === failure);
  assert.equal(calls.filter(([, verb]) => verb === "GET").length, 1);
  assert.deepEqual(calls.at(-1), ["review/existing", "DELETE"]);
});

test("a real five-second status deadline leaves review open until its decision", async () => {
  const calls = [], controller = new AbortController();
  let polls = 0;
  const original = console.error;
  console.error = () => {};
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const bridge = new Bridge({bridge: "http://fixture"}, async (url, {method, signal}) => {
      calls.push([url, method]);
      if (url.endsWith("/review")) return {ok: true, json: async () => ({id: "existing"})};
      if (method === "DELETE") return {ok: true, json: async () => ({})};
      if (++polls === 1) return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {once: true});
      });
      assert.ok(!calls.some(([, verb]) => verb === "DELETE"));
      return {ok: true, json: async () => ({status: "accepted", content: "reviewed"})};
    });
    assert.equal(await bridge.review({}, controller.signal), "reviewed");
    assert.equal(polls, 2);
    assert.equal(calls.filter(([, verb]) => verb === "POST").length, 1);
    assert.equal(calls.at(-1)[1], "DELETE");
  } finally {
    clearInterval(keepAlive);
    console.error = original;
  }
});
