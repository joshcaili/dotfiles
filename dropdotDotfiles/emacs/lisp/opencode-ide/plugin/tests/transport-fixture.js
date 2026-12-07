// SPDX-License-Identifier: GPL-3.0-or-later
// Scripted v2 HTTP/SSE fixture. It never launches OpenCode or a model provider.
import http from "node:http";
import {readFileSync} from "node:fs";
const fixture = name => JSON.parse(readFileSync(new URL(`../../tests/fixtures/v2.0.27/${name}`, import.meta.url), "utf8"));
export function createFixture({events} = {}) {
  let streams = 0, created = 0;
  const inputs = new Map();
  const forms = new Map();
  const sessions = new Map([["ses_root", {id: "ses_root", title: "Fixture", location: {directory: "/tmp/"}, time: {created: 1, updated: 1}, projectID: "prj_fixture", cost: 0, tokens: {input: 0, output: 0, reasoning: 0, cache: {read: 0, write: 0}}}]]);
  return http.createServer(async (request, response) => {
    const auth = request.headers.authorization;
    if (!["Basic Zml4dHVyZQ==", "Basic b3BlbmNvZGU6Zml4dHVyZQ=="].includes(auth)) {
      response.writeHead(401).end('{"_tag":"UnauthorizedError","message":"Authentication required"}'); return;
    }
    const url = new URL(request.url, "http://fixture");
    const json = (value, status = 200) => response.writeHead(status, {"Content-Type": "application/json"}).end(JSON.stringify(value));
    if (url.pathname === "/api/model") {
      json({location: {directory: url.searchParams.get("location[directory]") ?? "/tmp/"}, data: [{
        id: "test-model", modelID: "test-model", providerID: "fixture", name: "Test model",
        capabilities: {tools: true, input: ["text"], output: ["text"]}, variants: [{id: "high"}],
        time: {released: 0}, cost: [], enabled: true, status: "active", limit: {context: 200000, output: 32000}
      }, {id: "test-model", providerID: "other", name: "Test model", variants: [{id: "fast"}], limit: {context: 100000, output: 10000}}]}); return;
    }
    if (url.pathname === "/api/agent") {json({data: [{id: "primary", name: "Primary", mode: "primary", hidden: false}, {id: "child", name: "Child", mode: "subagent", hidden: false}]}); return;}
    if (url.pathname === "/api/skill") {json({data: [{id: "sk_test", name: "test", path: "/tmp/SKILL.md", content: "Fixture skill"}]}); return;}
    if (url.pathname === "/api/command") {json({data: [{name: "model"}, {name: "test"}]}); return;}
    if (url.pathname === "/api/event") {
      response.writeHead(200, {"Content-Type": "text/event-stream"});
      const current = ++streams;
      response.write(`data: ${JSON.stringify({id: `evt_connected_${current}`, type: "server.connected", data: {}})}\n\n: heartbeat\n\n`);
      const timer = setTimeout(() => {
        const script = events ?? [{id: `evt_event-${current}`, type: "session.text.delta", created: current,
          data: {sessionID: "ses_root", assistantMessageID: "msg_transport", ordinal: 0, delta: "λ🙂"}}];
        for (const event of script) response.write(`data: ${JSON.stringify(event)}\n\n`);
        response.end();
      }, 50);
      response.on("close", () => clearTimeout(timer)); return;
    }
    if (url.pathname === "/empty") {json({data: []}); return;}
    if (url.pathname === "/missing") {json({_tag: "MessageNotFoundError", message: "missing"}, 404); return;}
    if (url.pathname === "/slow") {
      const timer = setTimeout(() => json({late: true}), 500);
      response.on("close", () => clearTimeout(timer)); return;
    }
    let bytes = "";
    for await (const chunk of request) bytes += chunk;
    const body = bytes ? JSON.parse(bytes) : undefined;
    const components = url.pathname.split("/").map(decodeURIComponent);
    const id = components[3], operation = components[4], item = components[5];
    if (url.pathname === "/api/session/active") {json({data: {}}); return;}
    if (url.pathname === "/api/session") {
      if (request.method === "POST") {
        const info = {id: `ses_created_${++created}`, location: body.location, parentID: body.parentID, title: body.title, time: {created: created, updated: created}, projectID: "prj_fixture", cost: 0, tokens: {input: 0, output: 0, reasoning: 0, cache: {read: 0, write: 0}}};
        sessions.set(info.id, info); json({data: info});
      } else {
        const cursor = url.searchParams.get("cursor");
        const page = cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString()) : {offset: 0, search: url.searchParams.get("search") ?? ""};
        const search = page.search;
        const items = [...sessions.values()].filter(item => (item.title ?? "").includes(search));
        const offset = page.offset, limit = Number(url.searchParams.get("limit") ?? 50);
        json({data: items.slice(offset, offset + limit), cursor: offset + limit < items.length ? {next: Buffer.from(JSON.stringify({offset: offset + limit, search})).toString("base64url")} : {}});
      }
      return;
    }
    if (components[1] === "api" && components[2] === "session") {
      if (["model", "agent"].includes(operation) && request.method === "POST") {
        const info = sessions.get(id);
        if (!info) {json({_tag: "SessionNotFoundError", message: "missing"}, 404); return;}
        info[operation] = body[operation]; response.writeHead(204).end(); return;
      }
      if (operation === "command") {
        if ("id" in body || "metadata" in body) {json({_tag: "InvalidRequestError", message: "Command contract excludes admission metadata"}, 400); return;}
        response.writeHead(204).end(); return;
      }
      if (operation === "prompt") {
        const old = inputs.get(body.id);
        if (old && old.sessionID !== id) {json({_tag: "ConflictError", resource: body.id}, 409); return;}
        const input = old ?? {id: body.id, sessionID: id, time: {created: Date.now()}, type: "user", delivery: body.delivery ?? "steer", payload: {...body}};
        inputs.set(body.id, input); json({data: input}); return;
      }
      if (operation === "message") {
        const message = item ? fixture("history.json").find(m => m.id === item) : fixture("history.json");
        if (!message) {json({_tag: "MessageNotFoundError", message: "missing"}, 404); return;}
        json(item ? {data: message} : {data: message, cursor: {}}); return;
      }
      if (operation === "inbox") {
        if (request.method === "DELETE") {inputs.delete(item); response.writeHead(204).end();}
        else json({data: [...inputs.values()].filter(input => input.sessionID === id)});
        return;
      }
      if (operation === "interrupt") {json({interrupted: true}); return;}
      if (["permission", "form"].includes(operation)) {
        if (operation === "form" && request.method === "POST" && !item) {
          const form = {id: `frm_${forms.size + 1}`, sessionID: id, ...body, state: {status: "pending"}};
          forms.set(form.id, form); json({data: form});
        } else if (operation === "form" && item) {
          const form = forms.get(item);
          if (!form) {json({_tag: "FormNotFoundError", message: "missing"}, 404); return;}
          if (request.method === "GET") json({data: form});
          else {form.state = request.method === "DELETE" ? {status: "cancelled"} : {status: "answered", answer: body.answer}; response.writeHead(204).end();}
        } else if (request.method === "GET") json({data: operation === "form" ? [...forms.values()].filter(form => form.sessionID === id && form.state.status === "pending") : []});
        else response.writeHead(204).end(); return;
      }
      if (operation === "diff") {json({data: [{file: "a.el", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+hello\n"}]}); return;}
      const info = sessions.get(id);
      if (!info) {json({_tag: "SessionNotFoundError", message: "missing"}, 404); return;}
      if (request.method === "PATCH") {Object.assign(info, body); response.writeHead(204).end();}
      else json({data: info});
      return;
    }
    json({data: body ?? {ok: true}});
  });
}
if (process.argv[2] === "serve") {
  const server = createFixture();
  server.listen(0, "127.0.0.1", () => process.stdout.write(`http://127.0.0.1:${server.address().port}\n`));
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {
    server.closeAllConnections(); server.close(() => process.exit(0));
  });
}
