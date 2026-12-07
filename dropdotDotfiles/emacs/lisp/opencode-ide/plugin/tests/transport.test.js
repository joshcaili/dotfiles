// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import {createFixture} from "./transport-fixture.js";
test("transport fixture emits v2 SSE frames and supports empty data, errors and reconnect", async t => {
  const server = createFixture();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {server.closeAllConnections(); server.close();});
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = {Authorization: "Basic Zml4dHVyZQ=="};
  assert.equal((await fetch(url + "/empty")).status, 401);
  assert.deepEqual(await (await fetch(url + "/empty", {headers})).json(), {data: []});
  assert.equal((await fetch(url + "/missing", {headers})).status, 404);
  for (let i = 1; i <= 2; i++) {
    const response = await fetch(url + "/api/event", {headers});
    const reader = response.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /server.connected/);
    let tail = "";
    for (;;) {const next = await reader.read(); if (next.done) break; tail += new TextDecoder().decode(next.value);}
    assert.match(tail, /λ🙂/);
    assert.match(tail, new RegExp(`event-${i}`));
  }
});
