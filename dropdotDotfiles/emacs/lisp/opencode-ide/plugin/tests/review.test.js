import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, writeFile, readFile, rm, symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {prepare, editPreview, reviewedInput, assertUnchanged, createReviewer} from "../review.js";
import * as Patch from "../vendor/patch.js";
import {Bridge, contextText, belongsToInstance} from "../bridge.js";
import plugin from "../server.js";

async function fixture(t, content = "one\ntwo\n") {
  const dir = await mkdtemp(path.join(tmpdir(), "emacs-ide-test-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await writeFile(path.join(dir, "a.txt"), content);
  return dir;
}

test("edit matches exact text, duplicates, Unicode and trailing whitespace like v2", () => {
  assert.equal(editPreview("a a", {path: "a", oldString: "a", newString: "b", replaceAll: true}).after, "b b");
  assert.throws(() => editPreview("a a", {oldString: "a", newString: "b"}), /not unique/);
  assert.throws(() => editPreview("a", {oldString: "x", newString: "b"}), /Could not find/);
  assert.equal(editPreview("“hi”", {oldString: '"hi"', newString: "ok"}).after, "ok");
  assert.equal(editPreview("hi  \n", {oldString: "hi\n", newString: "bye\n"}).after, "bye\n");
  assert.equal(editPreview("\uFEFFa\r\nb\r\n", {oldString: "a\nb", newString: "c\nd"}).after, "\uFEFFc\r\nd\r\n");
});

test("write prepares existing and absent files without mutation", async t => {
  const dir = await fixture(t);
  const p = await prepare("write", {path: "a.txt", content: "next"}, dir);
  assert.equal(p.changes[0].before, "one\ntwo\n");
  assert.equal(await readFile(path.join(dir, "a.txt"), "utf8"), "one\ntwo\n");
  const n = await prepare("write", {path: "new.txt", content: "new"}, dir);
  assert.equal(n.changes[0].kind, "add");
});

test("edited Buffer B becomes a full-source native edit", async t => {
  const dir = await fixture(t);
  const input = {path: "a.txt", oldString: "one", newString: "ONE"};
  const p = await prepare("edit", input, dir);
  const adapted = reviewedInput("edit", input, p, ["manual\ntwo\n"]);
  assert.equal(editPreview(p.changes[0].before, adapted).after, "manual\ntwo\n");
  assert.equal(reviewedInput("edit", input, p, [p.changes[0].after]), input);
});

test("patch adds, updates, deletes and moves using native derivation", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "delete.txt"), "gone\n");
  const input = {patchText: "*** Begin Patch\n*** Update File: a.txt\n*** Move to: renamed.txt\n@@\n-one\n+ONE\n*** Add File: new.txt\n+new\n*** Delete File: delete.txt\n*** End Patch"};
  const p = await prepare("patch", input, dir);
  assert.deepEqual(p.changes.map(c => c.kind), ["update", "add", "delete"]);
  assert.equal(p.changes[0].after, "ONE\ntwo\n");
  assert.equal(p.snapshots.size, 4);
  const accepted = ["manual\ntwo\n", "new\n", ""];
  const rebuilt = Patch.parse(reviewedInput("patch", input, p, accepted).patchText);
  assert.ok(!rebuilt.error);
  assert.equal(Patch.derive("a.txt", rebuilt.success[0].chunks, "one\ntwo\n").content, accepted[0]);
  assert.equal(rebuilt.success[0].movePath, path.join(dir, "renamed.txt"));
});

test("snapshots detect external writes and file creation", async t => {
  const dir = await fixture(t);
  const p = await prepare("write", {path: "a.txt", content: "next"}, dir);
  await writeFile(path.join(dir, "a.txt"), "other");
  await assert.rejects(assertUnchanged(p.snapshots), /changed during/);
  const n = await prepare("write", {path: "new.txt", content: "new"}, dir);
  await writeFile(path.join(dir, "new.txt"), "other");
  await assert.rejects(assertUnchanged(n.snapshots), /changed during/);
});

test("snapshots detect a symlink retarget even with identical bytes", async t => {
  const dir = await fixture(t, "same");
  await writeFile(path.join(dir, "b.txt"), "same");
  await symlink("a.txt", path.join(dir, "link"));
  const p = await prepare("write", {path: "link", content: "next"}, dir);
  await rm(path.join(dir, "link")); await symlink("b.txt", path.join(dir, "link"));
  await assert.rejects(assertUnchanged(p.snapshots), /changed during/);
});

test("all patch reviews finish before invoking the native tool", async t => {
  const dir = await fixture(t);
  let reviews = 0, calls = 0;
  const bridge = {call: async () => ({useDiff: true}), review: async change => {reviews++; assert.equal(calls, 0); return change.after;}};
  const review = createReviewer(bridge, dir);
  const input = {patchText: "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** Add File: b.txt\n+new\n*** End Patch"};
  await review("patch", input, {}, async () => {calls++; assert.equal(reviews, 2); return {content: "ok"};});
  assert.equal(calls, 1);
});

test("rejection, disconnect, abort and unsaved-buffer conflict never execute", async t => {
  const dir = await fixture(t);
  for (const mode of ["reject", "disconnect", "unsaved", "abort"]) {
    let executions = 0;
    const controller = new AbortController();
    const bridge = {
      call: async action => {if (mode === "disconnect" || (mode === "unsaved" && action === "check")) throw new Error(mode); return {useDiff: true};},
      review: async () => {if (mode === "abort") {controller.abort(); controller.signal.throwIfAborted();} throw new Error("reject");},
    };
    await assert.rejects(createReviewer(bridge, dir)("write", {path: "a.txt", content: "next"}, {signal: controller.signal}, async () => executions++));
    assert.equal(executions, 0);
  }
});

test("editing the file during review stops application", async t => {
  const dir = await fixture(t);
  const bridge = {call: async () => ({useDiff: true}), review: async item => {await writeFile(item.path, "external"); return item.after;}};
  await assert.rejects(createReviewer(bridge, dir)("write", {path: "a.txt", content: "next"}, {}, async () => assert.fail("executed")), /changed during/);
});

test("turning off IDE diffs retains native execution and buffer checks", async t => {
  const dir = await fixture(t);
  const checks = [];
  const bridge = {call: async action => {checks.push(action); return {useDiff: false};}, review: async () => assert.fail("reviewed")};
  const result = await createReviewer(bridge, dir)("write", {path: "a.txt", content: "next"}, {}, async input => input.content);
  assert.equal(result, "next"); assert.deepEqual(checks, ["state", "review-status", "check", "review-status", "applied"]);
});

test("context contains only the current file or selection", () => {
  assert.equal(contextText({context: {}}), "");
  assert.match(contextText({context: {filePath: "/a"}}), /content has not been attached/);
  assert.match(contextText({context: {filePath: "/a", text: "selected", selection: {start: {line: 1}, end: {line: 2}}}}), /selected/);
});

test("session routing includes descendants and excludes unrelated sessions", async () => {
  const ctx = {session: {get: async ({sessionID}) => ({data: {parentID: sessionID === "child" ? "root" : undefined}})}};
  assert.equal(await belongsToInstance(ctx, "root", "root"), true);
  assert.equal(await belongsToInstance(ctx, "child", "root"), true);
  assert.equal(await belongsToInstance(ctx, "other", "root"), false);
});

test("bridge checks HTTP failures and cancels an abandoned review", async () => {
  const calls = [];
  const bridge = new Bridge({bridge: "http://local/ide/id", token: "test"}, async (url, options) => {
    calls.push([url, options]);
    return {ok: true, json: async () => url.endsWith("/review") ? {id: "r"} : {status: "rejected", reason: "no"}};
  });
  await assert.rejects(bridge.review({path: "/a"}), /no/);
  assert.equal(calls.at(-1)[1].method, "DELETE");
  assert.equal(calls[0][1].headers.authorization, "Bearer test");
  const broken = new Bridge({bridge: "http://local", token: "t"}, async () => ({ok: false, json: async () => ({error: "disconnected"})}));
  await assert.rejects(broken.call("state"), /disconnected/);
});

test("server plugin registers MCP, context hook, and only mutation wrappers", async () => {
  const updated = [], hooks = [], mcp = [];
  const tools = ["edit", "write", "patch", "shell"].map(name => ({id: name, name, execute: async () => ({content: "ok"})}));
  const ctx = {options: {mcp: "http://mcp", token: "test"}, location: {directory: "/tmp"},
    mcp: {transform: async cb => cb({set: (...args) => mcp.push(args)})},
    tool: {transform: async cb => cb({list: () => tools, update: (id, fn) => {updated.push(id); fn(tools.find(t => t.id === id));}})},
    session: {hook: async (name, fn) => hooks.push([name, fn])}};
  await plugin.setup(ctx);
  assert.deepEqual(updated, ["edit", "write", "patch"]);
  assert.equal(mcp[0][1].headers.Authorization, "Bearer test");
  assert.equal(hooks[0][0], "context");
});

test("model context hooks inject selections and custom instructions only into the bound family", async () => {
  const originalFetch = globalThis.fetch;
  const hooks = new Map();
  const state = {nativeID: "root", systemPrompt: "custom instruction", context: {
    filePath: "/project/a", text: "selected", selection: {start: {line: 2}, end: {line: 3}},
  }};
  globalThis.fetch = async () => ({ok: true, json: async () => state});
  try {
    await plugin.setup({options: {bridge: "http://fixture", token: "t"}, location: {directory: "/tmp"},
      mcp: {transform: async () => {}}, tool: {transform: async () => {}},
      session: {hook: async (name, callback) => hooks.set(name, callback), get: async () => ({data: {}})},
    });
    const bound = {sessionID: "root", system: []};
    await hooks.get("context")(bound);
    assert.match(bound.system[0].text, /selected/);
    assert.equal(bound.system[1].text, "custom instruction");
    const other = {sessionID: "other", system: []};
    await hooks.get("context")(other);
    assert.deepEqual(other.system, []);
    assert.ok(hooks.has("compaction") && hooks.has("generate"));
  } finally { globalThis.fetch = originalFetch; }
});

test("review-enabled model hooks require reviewed tools and forbid fallback writes", async () => {
  const originalFetch = globalThis.fetch;
  const hooks = new Map();
  const state = {nativeID: "root", useDiff: true};
  globalThis.fetch = async () => ({ok: true, json: async () => state});
  try {
    await plugin.setup({options: {bridge: "http://fixture", token: "t"}, location: {directory: "/tmp"},
      mcp: {transform: async () => {}}, tool: {transform: async () => {}},
      session: {hook: async (name, callback) => hooks.set(name, callback), get: async () => ({data: {}})},
    });
    for (const hook of ["context", "compaction", "generate"]) {
      const event = {sessionID: "root", system: []};
      await hooks.get(hook)(event);
      const instructions = event.system.map(part => part.text).join("\n");
      assert.match(instructions, /native write, edit, or patch/);
      assert.match(instructions, /executeCode/);
      assert.match(instructions, /shell redirection/);
      assert.match(instructions, /do not apply the change through another tool/i);
    }
    const unrelated = {sessionID: "unrelated", system: []};
    await hooks.get("generate")(unrelated);
    assert.deepEqual(unrelated.system, []);
    state.useDiff = false;
    const disabled = {sessionID: "root", system: []};
    await hooks.get("generate")(disabled);
    assert.ok(!disabled.system.some(part => part.text.includes("editable diff review is enabled")));
  } finally { globalThis.fetch = originalFetch; }
});

test("registered edit, write and patch tools review before execution while shell stays native", async t => {
  const directory = await fixture(t);
  const originalFetch = globalThis.fetch;
  const proposals = new Map(), executions = [];
  const tools = ["edit", "write", "patch", "shell"].map(name => ({id: name, name,
    execute: async (input, context) => {
      if (name !== "shell") assert.ok([...proposals.values()].some(p => p.toolID === context.id));
      executions.push(name);
      return {content: "done"};
    },
  }));
  const shell = tools[3].execute;
  globalThis.fetch = async (url, options) => {
    let result = {};
    if (url.endsWith("/state")) result = {useDiff: true};
    else if (url.endsWith("/review")) {
      const id = "review-" + proposals.size;
      proposals.set(id, JSON.parse(options.body)); result = {id};
    } else if (url.includes("/review/")) {
      result = {status: "accepted", content: proposals.get(url.split("/").at(-1)).after};
    }
    return {ok: true, json: async () => result};
  };
  try {
    await plugin.setup({options: {bridge: "http://fixture", token: "t"}, location: {directory},
      mcp: {transform: async () => {}}, session: {hook: async () => {}},
      tool: {transform: async callback => callback({list: () => tools,
        update: (id, update) => update(tools.find(tool => tool.id === id))})},
    });
    const inputs = [{path: "a.txt", oldString: "one", newString: "ONE"},
      {path: "new.txt", content: "hello world\n"},
      {patchText: "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** End Patch"}];
    for (let i = 0; i < inputs.length; i++) {
      await tools[i].execute(inputs[i], {id: "tool-" + i, sessionID: "root"});
    }
    assert.deepEqual(executions, ["edit", "write", "patch"]);
    assert.equal(proposals.size, 3);
    assert.equal(tools[3].execute, shell);
  } finally { globalThis.fetch = originalFetch; }
});

test("accepting the original edit content is a successful no-op", async t => {
  const dir = await fixture(t);
  const bridge = {call: async () => ({useDiff: true}), review: async item => item.before};
  const result = await createReviewer(bridge, dir)("edit", {path: "a.txt", oldString: "one", newString: "ONE"}, {}, async () => assert.fail("native edit ran"));
  assert.equal(result.output.replacements, 0);
});

test("sidebar notifications include every proposal path without file contents", async t => {
  const dir = await fixture(t);
  const notices = [];
  const bridge = {
    call: async (action, _method, body) => {
      if (action === "review-status") notices.push(body);
      return {useDiff: true};
    },
    review: async item => {
      // Later files have no review ID yet when the first review blocks.
      const proposed = notices[0];
      assert.equal(proposed.status, "proposed");
      assert.equal(proposed.previews.length, 2);
      assert.deepEqual(proposed.previews[0], {
        path: path.join(dir, "a.txt"), destination: path.join(dir, "renamed.txt"),
        before: "one\ntwo\n", after: "ONE\ntwo\n", kind: "update",
        operationID: proposed.operationID, fileIndex: 0,
      });
      assert.equal(proposed.previews[1].before, "");
      assert.equal(proposed.previews[1].after, "new\n");
      return item.after;
    },
  };
  const context = {id: "tool_paths", sessionID: "ses_paths", messageID: "msg_paths"};
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n*** Move to: renamed.txt\n@@\n-one\n+ONE\n*** Add File: new.txt\n+new\n*** End Patch";
  let executions = 0;
  await createReviewer(bridge, dir)("patch", {patchText}, context, async () => { executions++; return "done"; });
  assert.equal(executions, 1);
  assert.deepEqual(notices.map(n => n.status), ["proposed", "applied"]);
  assert.ok(!Object.hasOwn(notices[1], "previews"));
  for (const notice of notices) {
    assert.equal(notice.sessionID, context.sessionID);
    assert.equal(notice.toolID, context.id);
    assert.equal(notice.files.length, 2);
    assert.equal(notice.files[0].destination, path.join(dir, "renamed.txt"));
    assert.equal(notice.files[1].kind, "add");
    assert.ok(notice.files.every(f => !Object.hasOwn(f, "before") && !Object.hasOwn(f, "after")));
  }
});

test("sidebar rejection preserves every path and never reports application", async t => {
  const dir = await fixture(t);
  const notices = [];
  const bridge = {
    call: async (action, _method, body) => { if (action === "review-status") notices.push(body); return {useDiff: true}; },
    review: async () => { throw new Error("Rejected in Emacs"); },
  };
  await assert.rejects(createReviewer(bridge, dir)("write", {path: "new.txt", content: "new"},
    {id: "tool_reject", sessionID: "ses_test"}, async () => assert.fail("executed")), /Rejected/);
  assert.deepEqual(notices.map(n => n.status), ["proposed", "rejected"]);
  assert.equal(notices[1].files[0].path, path.join(dir, "new.txt"));
});

test("optional decoration notification failures never prevent reviewed execution", async t => {
  const dir = await fixture(t);
  const bridge = {
    call: async action => { if (action === "review-status") throw new Error("Optional UI unavailable"); return {useDiff: true}; },
    review: async item => item.after,
  };
  assert.equal(await createReviewer(bridge, dir)("write", {path: "a.txt", content: "new"}, {}, async () => "executed"), "executed");
});

test("final reconciliation reopens edited earlier approvals before native execution", async t => {
  const dir = await fixture(t), indices = [];
  let rounds = 0, executions = 0;
  const bridge = {call: async action => {
    if (action === "state") return {useDiff: true, hunkReview: true};
    if (action === "review-finalize") {
      rounds++;
      return rounds === 1
        ? {ready: false, pending: [0], contents: ["manual\ntwo\n", "new\n"], decisions: [null, "accepted"]}
        : {ready: true, pending: [], contents: ["manual\ntwo\n", "new\n"], decisions: [null, "accepted"]};
    }
  }, review: async item => { indices.push(item.fileIndex); assert.equal(executions, 0); return item.after; }};
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** Add File: b.txt\n+new\n*** End Patch";
  await createReviewer(bridge, dir)("patch", {patchText}, {}, async input => {
    executions++;
    assert.match(input.patchText, /manual/);
  });
  assert.deepEqual(indices, [0, 1, 0]);
  assert.equal(executions, 1);
});

test("declining a new file preserves its nonexistence instead of creating an empty file", async t => {
  const dir = await fixture(t);
  const bridge = {call: async action => {
    if (action === "state") return {useDiff: true, hunkReview: true};
    if (action === "review-finalize") return {ready: true, contents: [""], decisions: ["declined"]};
  }, review: async () => ""};
  const result = await createReviewer(bridge, dir)("write", {path: "new.css", content: "new"}, {}, async () => assert.fail("created file"));
  assert.equal(result.output.files.length, 0);
});

test("declining rename and deletion drops their filesystem operations from a mixed patch", async t => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "delete.txt"), "gone\n");
  const input = {patchText: "*** Begin Patch\n*** Update File: a.txt\n*** Move to: renamed.txt\n@@\n-one\n+ONE\n*** Delete File: delete.txt\n*** Add File: new.txt\n+new\n*** End Patch"};
  const plan = await prepare("patch", input, dir);
  const rebuilt = reviewedInput("patch", input, plan, ["one\ntwo\n", "gone\n", "new\n"], ["declined", "declined", "accepted"]);
  const parsed = Patch.parse(rebuilt.patchText);
  assert.equal(parsed.success.length, 1);
  assert.equal(parsed.success[0].type, "add");
  assert.equal(parsed.success[0].path, path.join(dir, "new.txt"));
});

test("advertised hunk review fails closed if finalization is unavailable", async t => {
  const dir = await fixture(t);
  const bridge = {call: async action => action === "state" ? {useDiff: true, hunkReview: true} : undefined,
    review: async item => item.after};
  await assert.rejects(createReviewer(bridge, dir)("write", {path: "a.txt", content: "next"}, {},
    async () => assert.fail("executed without reconciliation")), /finalization is unavailable/);
});

test("declining all ordinary update hunks produces no native file writes", async t => {
  const dir = await fixture(t);
  const bridge = {call: async action => {
    if (action === "state") return {useDiff: true, hunkReview: true};
    if (action === "review-finalize") return {ready: true, contents: ["one\ntwo\n"], decisions: [null]};
  }, review: async item => item.before};
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** End Patch";
  const result = await createReviewer(bridge, dir)("patch", {patchText}, {}, async () => assert.fail("wrote unchanged file"));
  assert.deepEqual(result.output.files, []);
});

test("later updates cannot resurrect an earlier declined change to the same path", async t => {
  const dir = await fixture(t);
  let index = 0;
  const bridge = {call: async action => {
    if (action === "state") return {useDiff: true, hunkReview: true};
    if (action === "review-finalize") return {ready: true, contents: ["one\ntwo\n", "ONE\nTWO\n"], decisions: [null, null]};
  }, review: async item => index++ === 0 ? item.before : item.after};
  const patchText = "*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** Update File: a.txt\n@@\n-two\n+TWO\n*** End Patch";
  await assert.rejects(createReviewer(bridge, dir)("patch", {patchText}, {}, async () => assert.fail("resurrected change")), /Review conflict/);
});
