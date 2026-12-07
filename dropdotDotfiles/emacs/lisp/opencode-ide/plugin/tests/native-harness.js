// Loaded only by the isolated native smoke test; never by normal IDE instances.
import {Rpc} from "@opencode/plugin/rpc";
const definition = Rpc.define({id: "emacs.ide.smoke", events: {}, methods: {run: {
  input: {type: "object"}, output: {type: "object"}, errors: {},
}}});
export default {
  id: "emacs.ide.smoke",
  async setup(ctx) {
    await ctx.rpc.register(definition, {
      run: async (input, rpc) => {
        const tools = await ctx.tool.list();
        const tool = tools.find(item => item.name === input.tool);
        if (!tool) throw new Error(`Tool ${input.tool} missing: ${tools.map(t => t.name).join(",")}`);
        try {
          const result = await tool.execute(input.args, {
            sessionID: input.sessionID, messageID: "msg_smoke", agent: "build", id: "smoke",
            signal: rpc.signal, progress: async () => {},
          });
          return {ok: true, content: result.content};
        } catch (error) { return {ok: false, error: String(error)}; }
      },
    });
  },
};
