// SPDX-License-Identifier: GPL-3.0-or-later
import {Bridge, contextText, belongsToInstance} from "./bridge.js";
import {createReviewer} from "./review.js";
import {installRecovery} from "./recovery.js";
import {timing, timingID} from "./timing.js";

const progressInstructions = new Map([
  ["off", "Skip routine process narration; still report blockers, required questions, and final results. Keep the final summary concise."],
  ["detailed", "Explain each significant action, its purpose, findings, and validation results as work proceeds; avoid repetitive updates."],
]);

export default {
  id: "emacs.ide.server",
  async setup(ctx) {
    const bridge = new Bridge(ctx.options);
    const review = createReviewer(bridge, ctx.location.directory);
    const executors = new Map();
    await ctx.mcp.transform(editor => {
      editor.set("emacs-ide", {
        type: "remote", url: ctx.options.mcp, oauth: false, codemode: false,
        headers: {Authorization: `Bearer ${ctx.options.token}`},
      });
    });
    await ctx.tool.transform(editor => {
      for (const tool of editor.list()) {
        if (!["edit", "write", "patch"].includes(tool.name)) continue;
        const original = tool.execute;
        executors.set(tool.name, original);
        editor.update(tool.id, item => {
          item.execute = (input, context) => review(tool.name, input, context, original);
        });
      }
    });
    if (ctx.rpc) {
      const {Rpc} = await import("@opencode/plugin/rpc");
      await installRecovery(ctx, bridge, review, executors, Rpc);
    }
    const inject = async (name, event) => {
      const fields = {hook_id: timingID(), hook: name, session_id: event.sessionID};
      const started = performance.now();
      let phase = "bridge";
      timing("hook.start", fields);
      try {
        const state = await bridge.call("state", "GET", undefined, undefined, fields);
        phase = "ancestry";
        timing("hook.state", {...fields, elapsed_ms: performance.now() - started});
        if (!await belongsToInstance(ctx, event.sessionID, state.familyID || state.nativeID,
          fields)) return;
        phase = "inject";
        const text = contextText(state);
        if (text) event.system.push({type: "text", text: `Current editor focus (may differ from an admitted prompt's recorded origin):\n${text}`});
        if (state.systemPrompt) event.system.push({type: "text", text: state.systemPrompt});
        const progress = progressInstructions.get(state.progressLevels?.["*"] ?? state.progressLevels?.[event.sessionID]);
        if (progress) event.system.push({type: "text", text: progress});
        event.system.push({type: "text", text: "You are working in Emacs. Use emacs-ide MCP tools for open buffers, xref, imenu, tree-sitter, project information and editor diagnostics."});
        if (state.useDiff) event.system.push({type: "text", text:
          "Emacs editable diff review is enabled. For user-requested file creation or changes, use the native write, edit, or patch tools; use patch for deletions and renames. These tools prepare an editable Ediff proposal before applying changes. Do not bypass review using shell redirection, sed/perl in-place edits, Python/Node scripts, executeCode, or other evaluation tools to edit buffers or files. Use read-only Emacs inspection tools to read unsaved text. Shell remains available for ordinary inspection, builds, tests, and other commands under OpenCode permissions. If a reviewed edit is rejected, interrupted, or fails, report that outcome and resolve it with the user; do not apply the change through another tool. If the mutation tools are unavailable, report that limitation instead of writing through a fallback."
        });
      } catch (error) {
        timing("hook.failed", {...fields, phase, error_name: error?.name,
          elapsed_ms: performance.now() - started});
        throw error;
      } finally { timing("hook.end", {...fields, phase, elapsed_ms: performance.now() - started}); }
    };
    for (const name of ["context", "compaction", "generate"])
      await ctx.session.hook(name, event => inject(name, event));
    await ctx.session.hook("prompt", async event => {
      const state = await bridge.call("state");
      if (!await belongsToInstance(ctx, event.sessionID, state.familyID || state.nativeID)) return;
      const metadata = event.metadata?.opencodeIde;
      const instanceID = ctx.options.bridge?.split("/").at(-1);
      if (metadata && metadata.instanceID !== instanceID) throw new Error("Prompt origin belongs to another editor instance");
      if (metadata?.materialized) return;
      const origin = metadata ? metadata.origin : state.context;
      const displayText = event.prompt.text;
      const text = contextText({context: origin});
      event.metadata = {...event.metadata, opencodeIde: {
        version: 1, instanceID, origin: structuredClone(origin ?? {}), displayText, materialized: true,
      }};
      if (text) event.prompt.text = `${displayText}\n\n<emacs-prompt-origin>\n${text}\n</emacs-prompt-origin>`;
    });

  },
};
