// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import plugin from "../server.js";
import {mayBindTuiSession} from "../bridge.js";

async function hooksFor(state, run) {
  const fetcher = globalThis.fetch;
  globalThis.fetch = async () => ({ok: true, json: async () => state});
  const hooks = new Map();
  try {
    await plugin.setup({options: {bridge: "http://fixture/ide/editor", token: "fixture"},
      location: {directory: "/project"},
      mcp: {transform: async () => {}}, tool: {transform: async () => {}},
      session: {hook: async (name, callback) => hooks.set(name, callback),
        get: async ({sessionID}) => ({data: sessionID === "child" ? {parentID: "root"} : {}})},
    });
    await run(hooks);
  } finally {globalThis.fetch = fetcher;}
}

test("progress narration is opt-in, conversation-scoped, and refreshed on model calls", async () => {
  const instructions = {
    off: "Skip routine process narration; still report blockers, required questions, and final results. Keep the final summary concise.",
    detailed: "Explain each significant action, its purpose, findings, and validation results as work proceeds; avoid repetitive updates.",
  };
  const state = {nativeID: "root", systemPrompt: "Keep this custom instruction"};
  await hooksFor(state, async hooks => {
    const systemFor = async (hook, sessionID) => {
      const event = {sessionID, system: []};
      await hooks.get(hook)(event);
      return event.system.map(part => part.text);
    };
    const baseline = await systemFor("generate", "root");
    assert.ok(baseline.includes(state.systemPrompt));
    for (const hook of ["context", "compaction", "generate"]) {
      state.progressLevels = {};
      assert.deepEqual(await systemFor(hook, "root"), baseline);
      const inFlight = await systemFor(hook, "root");
      for (const [level, instruction] of Object.entries(instructions)) {
        state.progressLevels.root = level;
        assert.deepEqual(await systemFor(hook, "root"), [baseline[0], instruction, ...baseline.slice(1)]);
        assert.deepEqual(await systemFor(hook, "child"), baseline);
        assert.deepEqual(await systemFor(hook, "unrelated"), []);
        assert.deepEqual(inFlight, baseline);
      }
      state.progressLevels.child = "off";
      assert.ok((await systemFor(hook, "child")).includes(instructions.off));
      assert.ok((await systemFor(hook, "root")).includes(instructions.detailed));
      state.progressLevels.root = "unknown";
      assert.deepEqual(await systemFor(hook, "root"), baseline);
    }
  });
});

test("shared progress applies to all conversations and refreshes on each call", async () => {
  const state = {nativeID: "root", progressLevels: {"*": "off", root: "detailed"}};
  await hooksFor(state, async hooks => {
    for (const hook of ["context", "compaction", "generate"]) {
      for (const sessionID of ["root", "child"]) {
        const event = {sessionID, system: []};
        await hooks.get(hook)(event);
        assert.ok(event.system.some(part => part.text === "Skip routine process narration; still report blockers, required questions, and final results. Keep the final summary concise."));
      }
      const unrelated = {sessionID: "unrelated", system: []};
      await hooks.get(hook)(unrelated);
      assert.deepEqual(unrelated.system, []);
    }
    state.progressLevels["*"] = "detailed";
    const event = {sessionID: "child", system: []};
    await hooks.get("generate")(event);
    assert.ok(event.system.some(part => part.text.startsWith("Explain each significant action")));
  });
});

test("native prompt origin is frozen, displayed separately, and materialized only once", async () => {
  const state = {nativeID: "root", context: {filePath: "/new-focus"}};
  await hooksFor(state, async hooks => {
    const origin = {filePath: "/outside/old.el", text: "unsaved selection", revision: 42,
      selection: {start: {line: 2}, end: {line: 4}}};
    const event = {sessionID: "root", prompt: {text: "explain this"}, metadata: {
      opencodeIde: {instanceID: "editor", version: 1, origin}, otherPlugin: {value: "preserved"},
    }};
    await hooks.get("prompt")(event);
    assert.match(event.prompt.text, /unsaved selection/);
    assert.doesNotMatch(event.prompt.text, /new-focus/);
    assert.equal(event.metadata.opencodeIde.displayText, "explain this");
    assert.equal(event.metadata.otherPlugin.value, "preserved");
    origin.text = "changed after admission";
    assert.equal(event.metadata.opencodeIde.origin.text, "unsaved selection");
    const materialized = event.prompt.text;
    await hooks.get("prompt")(event);
    assert.equal(event.prompt.text, materialized);
  });
});

test("TUI admission snapshots ambient focus, including a descendant", async () => {
  const state = {nativeID: "root", context: {filePath: "/focus.el", cursor: {line: 3, column: 5}}};
  await hooksFor(state, async hooks => {
    const event = {sessionID: "child", prompt: {text: "TUI prompt"}};
    await hooks.get("prompt")(event);
    assert.match(event.prompt.text, /focus.el/);
    assert.match(event.prompt.text, /line 3, column 5/);
    assert.equal(event.metadata.opencodeIde.displayText, "TUI prompt");
    state.context.filePath = "/other.el";
    assert.equal(event.metadata.opencodeIde.origin.filePath, "/focus.el");
  });
});

test("unrelated session prompts stay unchanged and origins cannot cross editor instances", async () => {
  await hooksFor({nativeID: "root"}, async hooks => {
    const other = {sessionID: "unrelated", prompt: {text: "plain"}};
    await hooks.get("prompt")(other);
    assert.equal(other.prompt.text, "plain");
    assert.equal(other.metadata, undefined);
    await assert.rejects(hooks.get("prompt")({sessionID: "root", prompt: {text: "x"},
      metadata: {opencodeIde: {instanceID: "another", origin: {filePath: "/wrong"}}}}), /another editor instance/);
  });
});

test("dismissed context admits a plain prompt with display metadata", async () => {
  await hooksFor({nativeID: "root", context: {}}, async hooks => {
    const event = {sessionID: "root", prompt: {text: "plain"}};
    await hooks.get("prompt")(event);
    assert.equal(event.prompt.text, "plain");
    assert.deepEqual(event.metadata.opencodeIde.origin, {});
  });
});

test("only the interactive TUI owner may change the native conversation binding", () => {
  const route = {type: "session", sessionID: "other"};
  assert.equal(mayBindTuiSession({frontend: "native", nativeID: "root"}, route), false);
  assert.equal(mayBindTuiSession({frontend: "tui", nativeID: "root"}, route), true);
  assert.equal(mayBindTuiSession({frontend: "tui", nativeID: "other"}, route), false);
  assert.equal(mayBindTuiSession({frontend: "tui"}, {type: "home"}), false);
});

test("family root remains context scope when the bound conversation is a child", async () => {
  await hooksFor({familyID: "root", nativeID: "child", context: {filePath: "/project/file.el"}}, async hooks => {
    const root = {sessionID: "root", prompt: {text: "root request"}};
    const child = {sessionID: "child", prompt: {text: "child request"}};
    await hooks.get("prompt")(root);
    await hooks.get("prompt")(child);
    assert.match(root.prompt.text, /file.el/);
    assert.match(child.prompt.text, /file.el/);
  });
});
