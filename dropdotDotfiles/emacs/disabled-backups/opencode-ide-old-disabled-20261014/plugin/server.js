// SPDX-License-Identifier: GPL-3.0-or-later
import {Bridge, contextText, belongsToInstance} from "./bridge.js";
import {createReviewer} from "./review.js";

export default {
  id: "emacs.ide.server",
  async setup(ctx) {
    const bridge = new Bridge(ctx.options);
    const review = createReviewer(bridge, ctx.location.directory);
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
        editor.update(tool.id, item => {
          item.execute = (input, context) => review(tool.name, input, context, original);
        });
      }
    });
    const inject = async event => {
      const state = await bridge.call("state");
      if (!await belongsToInstance(ctx, event.sessionID, state.nativeID)) return;
      const text = contextText(state);
      if (text) event.system.push({type: "text", text});
      if (state.systemPrompt) event.system.push({type: "text", text: state.systemPrompt});
      event.system.push({type: "text", text: "You are working in Emacs. Use emacs-ide MCP tools for open buffers, xref, imenu, tree-sitter, project information and editor diagnostics."});
    };
    for (const name of ["context", "compaction", "generate"]) await ctx.session.hook(name, inject);
  },
};
