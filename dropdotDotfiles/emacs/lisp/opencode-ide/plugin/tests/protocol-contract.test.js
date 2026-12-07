// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createFixture} from "./transport-fixture.js";
test("inline form contract retains constraints and pending answers until acknowledgement", async t => {
  const server = createFixture();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body) => fetch(root + path, {method: body ? "POST" : "GET", headers: {Authorization: "Basic b3BlbmNvZGU6Zml4dHVyZQ==", "Content-Type": "application/json"}, body: body ? JSON.stringify(body) : undefined});
  const fields = [{key: "choice", type: "multiselect", options: [{value: "a", label: "Alpha"}], default: ["a"]},
    {key: "n", type: "integer", minimum: 1, maximum: 5, when: [{key: "choice", op: "eq", value: "a"}]},
    {key: "secret", type: "string", hidden: true, default: "retained"}];
  const created = (await (await call("/api/session/ses_root/form", {title: "Question", fields})).json()).data;
  const pending = (await (await call("/api/session/ses_root/form")).json()).data;
  assert.deepEqual(pending[0].fields, fields);
  assert.equal((await call(`/api/session/ses_root/form/${created.id}/reply`, {answer: {choice: ["a"], n: 3, secret: "retained"}})).status, 204);
  assert.equal((await (await call("/api/session/ses_root/form")).json()).data.length, 0);
  assert.deepEqual((await (await call(`/api/session/ses_root/form/${created.id}`)).json()).data.state.answer, {choice: ["a"], n: 3, secret: "retained"});
});
test("workflow catalogs, model variants, command contract and history pagination", async t => {
  const server = createFixture();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body) => fetch(root + path, {method: body ? "POST" : "GET", headers: {Authorization: "Basic b3BlbmNvZGU6Zml4dHVyZQ==", "Content-Type": "application/json"}, body: body ? JSON.stringify(body) : undefined});
  const models = (await (await call("/api/model?location%5Bdirectory%5D=%2Ftmp")).json()).data;
  assert.equal(models[0].name, models[1].name);
  assert.notEqual(models[0].providerID, models[1].providerID);
  assert.equal((await call("/api/session/ses_root/model", {model: {id: "test-model", providerID: "other", variant: "fast"}})).status, 204);
  assert.deepEqual((await (await call("/api/session/ses_root")).json()).data.model, {id: "test-model", providerID: "other", variant: "fast"});
  assert.equal((await call("/api/session/ses_root/command", {name: "test", text: "arguments", skills: [{id: "sk_test", mention: {start: 0, end: 5, text: "$test"}}]})).status, 204);
  assert.equal((await call("/api/session/ses_root/command", {name: "test", text: "arguments", id: "msg_bad"})).status, 400);
  for (const title of ["Find one", "Find two", "Other"]) await call("/api/session", {title, location: {directory: "/tmp/"}});
  const page = await (await call("/api/session?search=Find&limit=1")).json();
  assert.equal(page.data.length, 1); assert.equal(typeof page.cursor.next, "string");
  const next = await (await call(`/api/session?limit=1&cursor=${encodeURIComponent(page.cursor.next)}`)).json();
  assert.equal(next.data[0].title, "Find two");
});
const fixture = name => JSON.parse(readFileSync(new URL(`../../tests/fixtures/v2.0.27/${name}`, import.meta.url), "utf8"));
test("shared fixtures carry v2 identities, ordinals and separate completion boundaries", () => {
  const events = fixture("events.json");
  assert.equal(new Set(events.map(e => e.id)).size, events.length);
  for (const e of events) {
    assert.match(e.id, /^evt_/); assert.match(e.data.sessionID ?? e.data.form?.sessionID, /^ses_/);
    if (e.durable) {assert.equal(e.durable.aggregateID, "ses_root"); assert.ok(Number.isInteger(e.durable.seq));}
    if (/session\.(text|reasoning)\./.test(e.type)) {assert.ok(Number.isInteger(e.data.ordinal)); assert.match(e.data.assistantMessageID, /^msg_/);}
    if (/session\.tool\./.test(e.type)) assert.equal(typeof e.data.id, "string");
  }
  assert.ok(events.some(e => e.type === "session.step.streamed"));
  assert.ok(events.some(e => e.type === "session.execution.succeeded"));
  assert.ok(fixture("history.json").some(m => m.type === "idle" && m.outcome === "succeeded"));
});
test("scripted REST preserves first admission, rejects other owners and supports cancellation", async t => {
  const server = createFixture();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, method = "GET", body) => fetch(base + path, {method, headers: {Authorization: "Basic b3BlbmNvZGU6Zml4dHVyZQ==", "Content-Type": "application/json"}, body: body && JSON.stringify(body)});
  const first = await (await call("/api/session/ses_root/prompt", "POST", {id: "msg_frozen", text: "first", delivery: "steer"})).json();
  const retry = await (await call("/api/session/ses_root/prompt", "POST", {id: "msg_frozen", text: "changed", delivery: "queue"})).json();
  assert.deepEqual(retry, first);
  assert.equal((await call("/api/session/ses_other/prompt", "POST", {id: "msg_frozen", text: "x"})).status, 409);
  assert.equal((await call("/api/session/ses_root/inbox/msg_frozen", "DELETE")).status, 204);
  assert.deepEqual(await (await call("/api/session/ses_root/inbox")).json(), {data: []});
  assert.equal((await call("/api/session/ses_root/permission/per_1/reply", "POST", {decision: "reject"})).status, 204);
  await call("/api/session/ses_root/form", "POST", {title: "Cancel", fields: [{key: "answer", type: "boolean"}]});
  assert.equal((await call("/api/session/ses_root/form/frm_1", "DELETE")).status, 204);
  const created = await (await call("/api/session", "POST", {location: {directory: "/project/"}})).json();
  await call(`/api/session/${created.data.id}`, "PATCH", {title: "renamed"});
  assert.equal((await (await call(`/api/session/${created.data.id}`)).json()).data.title, "renamed");
});
test("UX fixture returns scoped model capacity and durable inbox enqueue order", async t => {
  const server = createFixture();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body) => fetch(base + path, {method: body ? "POST" : "GET",
    headers: {Authorization: "Basic b3BlbmNvZGU6Zml4dHVyZQ==", "Content-Type": "application/json"},
    body: body && JSON.stringify(body)});
  const catalog = await (await call("/api/model?location%5Bdirectory%5D=%2Fproject%20name")).json();
  assert.equal(catalog.location.directory, "/project name");
  assert.equal(catalog.data[0].limit.context, 200000);
  const origin = {filePath: "/project name/a.el", text: "selected"};
  await call("/api/session/ses_root/prompt", {id: "msg_z", text: "first", delivery: "queue", metadata: {opencodeIde: {origin}}});
  await call("/api/session/ses_root/prompt", {id: "msg_a", text: "second", delivery: "steer"});
  await call("/api/session/ses_root/prompt", {id: "msg_z", text: "duplicate", delivery: "steer"});
  const inbox = await (await call("/api/session/ses_root/inbox")).json();
  assert.deepEqual(inbox.data.map(item => item.id), ["msg_z", "msg_a"]);
  assert.equal(inbox.data[0].delivery, "queue");
  assert.deepEqual(inbox.data[0].payload.metadata.opencodeIde.origin, origin);
});
