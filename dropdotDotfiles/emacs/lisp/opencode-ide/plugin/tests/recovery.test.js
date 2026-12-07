import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, writeFile, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {prepare, createReviewer} from "../review.js";
import {installRecovery} from "../recovery.js";

async function saved(t, tool = "edit", input = {path: "a", oldString: "one", newString: "ONE"}) {
  const directory = await mkdtemp(path.join(tmpdir(), "review-recovery-"));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await writeFile(path.join(directory, "a"), "one\n");
  const plan = await prepare(tool, input, directory);
  return {version: 1, id: "saved", directory, sessionID: "root", messageID: "msg_original",
    toolID: "original", agent: "build", tool, input, changes: plan.changes,
    snapshots: [...plan.snapshots.values()], accepted: [], status: "pending"};
}

test("complete operation registration is required before review or execution", async t => {
  const record = await saved(t);
  let registered;
  const bridge = {call: async (action, method, body) => {
    if (action === "state") return {useDiff: true};
    if (action === "recovery") { registered = body; throw new Error("journal unavailable"); }
  }, review: async () => assert.fail("review opened")};
  await assert.rejects(createReviewer(bridge, record.directory)(record.tool, record.input,
    {sessionID: "root"}, async () => assert.fail("executed")), /journal unavailable/);
  assert.equal(registered.snapshots[0].exists, true);
  assert.equal(registered.changes[0].before, "one\n");
});

test("recovery uses edited Buffer B and native execution without model generation", async t => {
  const record = await saved(t), progress = [];
  record.drafts = {0: {text: "manual\n", view: {point: 4, aligned: false}}};
  const bridge = {call: async (action, _method, body) => {
    if (action === "state") return {useDiff: false}; // recovery must still review
    if (action === "recovery-progress") progress.push(body.status);
  }, review: async item => {
    assert.equal(item.after, "manual\n");
    assert.equal(item.operationID, "saved"); assert.equal(item.fileIndex, 0);
    assert.equal(item.view.point, 4); return item.after;
  }};
  let executions = 0;
  await createReviewer(bridge, record.directory).resume(record, {}, async input => {
    executions++; assert.equal(input.newString, "manual\n");
  });
  assert.equal(executions, 1);
  assert.deepEqual(progress, ["pending", "applying", "applied"]);
});

test("multi-file recovery skips accepted files and retains sequential patch semantics", async t => {
  const input = {patchText: "*** Begin Patch\n*** Update File: a\n@@\n-one\n+ONE\n*** Add File: b\n+new\n*** Delete File: a\n*** End Patch"};
  const record = await saved(t, "patch", input);
  record.accepted = ["edited\n"];
  const indices = [];
  const bridge = {call: async () => ({useDiff: true}), review: async item => {
    indices.push(item.fileIndex); return item.after;
  }};
  let executions = 0;
  await createReviewer(bridge, record.directory).resume(record, {}, async input => {
    executions++; assert.match(input.patchText, /edited/);
  });
  assert.deepEqual(indices, [1, 2]); assert.equal(executions, 1);
});

test("conflicting, unsaved and uncertain operations never replay", async t => {
  for (const mode of ["disk", "unsaved", "uncertain"]) {
    const record = await saved(t), statuses = [];
    if (mode === "disk") await writeFile(path.join(record.directory, "a"), "external");
    if (mode === "uncertain") record.status = "applying";
    const bridge = {call: async action => {
      if (action === "check" && mode === "unsaved") throw new Error("Unsaved Emacs buffer");
      return {useDiff: true};
    }, review: async () => assert.fail("opened a conflicting review")};
    const call = bridge.call;
    bridge.call = async (action, method, body) => {
      if (action === "recovery-progress") statuses.push(body.status);
      return call(action, method, body);
    };
    await assert.rejects(createReviewer(bridge, record.directory).resume(record, {},
      async () => assert.fail("executed")));
    assert.ok(statuses.includes(mode === "uncertain" ? "failed" : "conflicting"));
  }
});

test("rejection stops the complete multi-file operation and native failures are uncertain", async t => {
  const record = await saved(t), statuses = [];
  const bridge = {call: async (action, _method, data) => {
    if (action === "recovery-progress") statuses.push(data.status);
    return {useDiff: true};
  }, review: async () => { throw new Error("Edit rejected"); }};
  const run = createReviewer(bridge, record.directory);
  await assert.rejects(run.resume(record, {}, async () => assert.fail("executed")), /rejected/);
  assert.equal(statuses.at(-1), "rejected");
  bridge.review = async item => item.after;
  await assert.rejects(run.resume(record, {}, async () => { throw new Error("partial native failure"); }));
  assert.equal(statuses.at(-1), "uncertain");
  assert.equal(await readFile(path.join(record.directory, "a"), "utf8"), "one\n");
});

test("recovery RPC returns promptly, deduplicates, rejects other chats and cancels independently", async t => {
  const record = await saved(t);
  let handlers, resolve, starts = 0, signal;
  const review = {resume: (_record, context) => {
    starts++; signal = context.signal; return new Promise(r => {resolve = r;});
  }};
  const ctx = {rpc: {register: async (_definition, methods) => {handlers = methods;}},
    session: {get: async () => ({data: {}})}};
  let owner = "root";
  const bridge = {call: async action => action === "state" ? {nativeID: owner} : record};
  await installRecovery(ctx, bridge, review, new Map([["edit", async () => {}]]), {define: x => x});
  const responses = await Promise.all([handlers.start({operationID: "saved"}), handlers.start({operationID: "saved"})]);
  assert.ok(responses.every(response => response.status === "started"));
  assert.equal(starts, 1);
  await handlers.cancel({operationID: "saved"}); assert.equal(signal.aborted, true);
  resolve(); await new Promise(r => setImmediate(r));
  owner = "other";
  await assert.rejects(handlers.start({operationID: "saved"}), /another conversation/);
});

test("recovered rename checks the destination snapshot before opening a review", async t => {
  const input = {patchText: "*** Begin Patch\n*** Update File: a\n*** Move to: moved\n@@\n-one\n+ONE\n*** End Patch"};
  const record = await saved(t, "patch", input);
  assert.equal(record.snapshots.length, 2);
  await writeFile(path.join(record.directory, "moved"), "external destination");
  const bridge = {call: async () => ({useDiff: true}),
    review: async () => assert.fail("opened review despite destination conflict")};
  await assert.rejects(createReviewer(bridge, record.directory).resume(record, {},
    async () => assert.fail("overwrote external destination")), /changed during/);
});

test("recovered and live operations share the serialized mutation queue", async t => {
  const record = await saved(t), events = [];
  let release;
  const bridge = {call: async () => ({useDiff: true}), review: async item => {
    events.push(item.operationID === "saved" ? "saved-review" : "live-review");
    if (item.operationID === "saved") await new Promise(resolve => {release = resolve;});
    return item.after;
  }};
  const run = createReviewer(bridge, record.directory);
  const recovering = run.resume(record, {}, async () => {events.push("saved-execute");});
  const live = run("write", {path: "b", content: "new"}, {}, async () => {events.push("live-execute");});
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["saved-review"]);
  release(); await Promise.all([recovering, live]);
  assert.deepEqual(events, ["saved-review", "saved-execute", "live-review", "live-execute"]);
});
