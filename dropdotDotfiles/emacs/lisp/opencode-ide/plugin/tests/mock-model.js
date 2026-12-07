// SPDX-License-Identifier: GPL-3.0-or-later
// Test-only provider. Loaded from an isolated project, never from normal plugin exports.
const usage = {inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 4, text: 4, reasoning: 0}};
const finishReason = {unified: "stop", raw: "stop"};
const language = {
  specificationVersion: "v3", provider: "emacs-fixture", modelId: "fixture", supportedUrls: {},
  async doGenerate() {return {content: [{type: "text", text: "Native test conversation"}], usage, finishReason, warnings: []};},
  async doStream(options) {
    const prompt = JSON.stringify(options.prompt);
    const write = prompt.includes("review-write") && !options.prompt.some(m => m.role === "tool");
    const output = [
      {type: "stream-start", warnings: []},
      {type: "text-start", id: "text"},
      {type: "text-delta", id: "text", delta: "Native "},
      {type: "text-delta", id: "text", delta: "stream λ🙂"},
      {type: "text-end", id: "text"},
      ...(write ? [{type: "tool-call", toolCallId: "fixture-write", toolName: "write",
        input: JSON.stringify({path: "reviewed.txt", content: "reviewed by native frontend\n"})}] : []),
      {type: "finish", usage, finishReason: write ? {unified: "tool-calls", raw: "tool_calls"} : finishReason},
    ];
    return {stream: new ReadableStream({async start(controller) {
      for (const part of output) {
        if (options.abortSignal?.aborted) {controller.error(options.abortSignal.reason); return;}
        controller.enqueue(part);
        await new Promise(resolve => setTimeout(resolve, 650));
      }
      controller.close();
    }}), request: {body: {fixture: true}}, response: {headers: {}}};
  },
};
export default {
  id: "emacs.ide.mock-model",
  async setup(ctx) {
    await ctx.provider.transform(editor => editor.add({
      info: {id: "emacs-fixture", name: "Emacs fixture", activation: "enabled", package: "aisdk:@ai-sdk/openai",
        settings: {apiKey: "fixture", baseURL: "http://127.0.0.1:9"}},
      models: [{id: "fixture", modelID: "fixture", providerID: "emacs-fixture", name: "Emacs fixture",
        capabilities: {tools: true, input: ["text"], output: ["text"]}, variants: [{id: "high"}], time: {released: Date.now()},
        cost: [{input: 0, output: 0, cache: {read: 0, write: 0}}], status: "active", enabled: true,
        limit: {context: 128000, output: 8192}}],
    }));
    await ctx.aisdk.hook("sdk", event => {
      if (event.package === "@ai-sdk/openai") event.sdk = {model: () => language};
    });
    await ctx.aisdk.hook("language", event => {
      if (event.model.providerID === "emacs-fixture") event.language = language;
    });
  },
};
