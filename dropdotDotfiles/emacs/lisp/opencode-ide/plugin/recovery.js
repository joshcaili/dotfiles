// SPDX-License-Identifier: GPL-3.0-or-later
import {belongsToInstance} from "./bridge.js";

// Separate from review.js so unit tests can supply Rpc without the OpenCode runtime.
export async function installRecovery(ctx, bridge, review, executors, Rpc) {
  const running = new Map();
  const definition = Rpc.define({id: "emacs.ide.recovery", events: {}, methods: {
    start: {input: {type: "object", required: ["operationID"],
      properties: {operationID: {type: "string"}}}, output: {type: "object"}, errors: {}},
    cancel: {input: {type: "object", required: ["operationID"],
      properties: {operationID: {type: "string"}}}, output: {type: "object"}, errors: {}},
  }});
  await ctx.rpc.register(definition, {
    start: async ({operationID}) => {
      if (running.has(operationID)) return {status: "started"};
      const controller = new AbortController();
      running.set(operationID, controller);
      try {
        const record = await bridge.call(`recovery/${encodeURIComponent(operationID)}`);
        const state = await bridge.call("state");
        if (!await belongsToInstance(ctx, record.sessionID, state.familyID || state.nativeID))
          throw new Error("Saved review belongs to another conversation");
        const execute = executors.get(record.tool);
        if (!execute) throw new Error(`Native recovery tool unavailable: ${record.tool}`);
        if (record.status !== "pending") throw new Error("Saved review requires inspection before retrying");
        // The RPC must return before the user spends time in Ediff. Its request signal
        // must not own this longer-lived operation.
        Promise.resolve().then(() => review.resume(record, {
          sessionID: record.sessionID, messageID: record.messageID,
          id: record.toolID, agent: record.agent, signal: controller.signal,
          progress: async () => {},
        }, execute)).catch(() => {}).finally(() => running.delete(operationID));
        return {status: "started"};
      } catch (error) {
        running.delete(operationID);
        throw error;
      }
    },
    cancel: async ({operationID}) => {
      running.get(operationID)?.abort(new Error("Recovery cancelled"));
      return {status: "cancelled"};
    },
  });
}
