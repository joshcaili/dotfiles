const { randomUUID, createHash } = require("crypto");
const { clone, stable, equal } = require("./graph/graph-clipboard-patch.js");
const { connectionRecords, cleanId } = require("./graph/graph-clipboard-data.js");
const { scope, sameScope } = require("./graph/graph-history-service.js");
const { findCanvasEntry } = require("../utils/entry-vault-path.js");
const HEADER = "CANVAS_TAG_STUDIO_CLIPBOARD_V1";
const PREFIX = "CANVAS_TAG_STUDIO_CLIPBOARD_";
const GRAPH = new Set(["full_graph", "full_graph_state"]);
const RELATIONS = new Set([...GRAPH, "tag_parents", "tag_entries", "tag_compositions", "instance_attr", "tag_permanent_attributes", "permanent_attr"]);
const object = value => value && typeof value === "object" && !Array.isArray(value);
function requireValue(ok, message = "Malformed Tag Studio clipboard data.") { if (!ok) throw new Error(message); }
function payloadText(text) {
  if (typeof text !== "string") return null;
  // Use a marker on its own line. The last marker also handles a node whose
  // literal name happens to equal the marker in the readable preview above it.
  const offset = text.lastIndexOf("\n" + PREFIX);
  return offset >= 0 ? text.slice(offset + 1) : text.startsWith(PREFIX) ? text : null;
}
const isClipboardText = text => payloadText(text) !== null;
function previewNames(body) {
  if (body.kind === "canvas-batch") return body.snapshot.items.map(item => previewNames({ kind: "entry",
    native: { node: item.node }, snapshot: item.attachments || { entry: {}, tags: [] } })).join(" · ");
  const clean = value => typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim() : "";
  const title = row => clean(row?.name) || clean(row?.properties?.name) || clean(row?.label);
  const names = [];
  if (body.kind === "entry") {
    const node = body.native?.node;
    const firstLine = typeof node?.text === "string" ? node.text.split(/\r?\n/).find(line => line.trim()) : "";
    const fileName = typeof node?.file === "string" ? node.file.split(/[\\/]/).pop() : "";
    names.push(title(body.snapshot.entry) || clean(node?.label) || clean(firstLine)
      || clean(fileName) || clean(node?.url) || "Entry/card");
  }
  for (const tag of body.snapshot.tags) names.push(title(tag) || "Unnamed node");
  return names.join(" · ");
}
function jsonData(value, depth = 0) {
  requireValue(depth < 100);
  if (value === null || ["string", "boolean"].includes(typeof value)) return;
  if (typeof value === "number") { requireValue(Number.isFinite(value)); return; }
  requireValue(typeof value === "object");
  for (const key of Object.keys(value)) {
    requireValue(!["__proto__", "prototype", "constructor"].includes(key));
    jsonData(value[key], depth + 1);
  }
}
function validate(body, vaultId) {
  jsonData(body);
  requireValue(object(body) && [1, 2].includes(body.version), "Unsupported Tag Studio clipboard version.");
  for (const key of ["payloadId", "vaultId", "sessionId"]) requireValue(typeof body[key] === "string" && body[key].length > 0);
  requireValue(body.vaultId === vaultId, "This Tag Studio clipboard belongs to another vault.");
  if (body.version === 2) return validateCanvasBatch(body, vaultId);
  requireValue(["copy", "cut"].includes(body.mode) && ["tag", "entry", "branch"].includes(body.kind));
  const s = body.snapshot, root = body.sourceRoot;
  requireValue(object(s) && object(root) && typeof root.id === "string" && root.id && ["tag", "entry"].includes(root.type));
  requireValue(s.sourceId === root.id && body.includeRoot === (body.kind === "tag" || body.kind === "entry" && s.includeRoot === true));
  if (s.includeRoot != null) requireValue(body.kind === "entry" && typeof s.includeRoot === "boolean");
  requireValue(body.kind !== "tag" || root.type === "tag");
  requireValue(body.kind !== "entry" || root.type === "entry");
  requireValue(body.kind !== "branch" || s.sourceType === root.type);
  if (s.sourceEntryId != null) requireValue(body.kind === "branch" && root.type === "tag"
    && typeof s.sourceEntryId === "string" && s.sourceEntryId && cleanId(s.sourceEntryId) === s.sourceEntryId);
  for (const key of ["ids", "tags", "records", "nodes"]) requireValue(Array.isArray(s[key]));
  const ids = new Set(s.ids);
  requireValue(ids.size === s.ids.length && s.ids.every(id => typeof id === "string" && id && cleanId(id) === id));
  // Entry roots have their own record; ids/tags continue to describe their
  // Tag descendants so older attachment helpers keep their existing contract.
  requireValue(ids.has(root.id) === (body.kind === "tag"));
  requireValue(s.tags.length === ids.size && new Set(s.tags.map(tag => tag.id)).size === ids.size && s.tags.every(tag => object(tag) && ids.has(tag.id)));
  const endpoints = new Set([...ids, root.id]);
  for (const record of s.records) {
    requireValue(object(record) && RELATIONS.has(record.bucket) && object(record.row));
    requireValue(endpoints.has(record.source) && endpoints.has(record.target) && typeof record.name === "string");
    const data = GRAPH.has(record.bucket) ? { [record.bucket]: { edges: [record.row] } } : { [record.bucket]: [record.row] };
    const actual = connectionRecords(data)[0];
    requireValue(actual && actual.source === record.source && actual.target === record.target && actual.name === record.name);
    if (body.kind !== "tag" && record.row.entry_id != null) requireValue(cleanId(record.row.entry_id) === root.id
      || body.kind === "branch" && ["tag_compositions", "instance_attr"].includes(record.bucket)
        && cleanId(record.row.entry_id) === s.sourceEntryId);
    if (body.kind === "branch") requireValue(record.target !== root.id);
  }
  for (const node of s.nodes) requireValue(object(node) && GRAPH.has(node.bucket) && object(node.row) && ids.has(cleanId(node.row.id)));
  if (s.aliases != null) requireValue(Array.isArray(s.aliases) && s.aliases.every(row => object(row) && ids.has(cleanId(row.tag_id))));
  if (body.kind === "tag") requireValue(Array.isArray(s.incomingNames) && s.incomingNames.every(name => typeof name === "string"));
  else {
    for (const key of ["fields", "flags", "aliases"]) requireValue(Array.isArray(s[key]) && s[key].every(object));
    requireValue(s.fields.every(row => cleanId(row.entry_id) === root.id));
    requireValue(s.flags.every(row => cleanId(row.entry_id) === root.id && ids.has(cleanId(row.tag_id))));
    requireValue(s.aliases.every(row => ids.has(cleanId(row.tag_id))));
    if (body.kind === "entry") requireValue(object(s.entry) && String(s.entry.id) === root.id);
    else requireValue(!s.fields.length && !s.flags.length);
  }
  if (s.relationType != null) requireValue(typeof s.relationType === "string");
  if (s.family != null) for (const key of ["definitions", "materializations"]) requireValue(Array.isArray(s.family[key]) && s.family[key].every(object));
  if (body.kind === "entry" && s.includeRoot) {
    requireValue(Array.isArray(s.rootNodes) && Array.isArray(s.rootRecords));
    for (const node of s.rootNodes) requireValue(object(node) && GRAPH.has(node.bucket) && object(node.row) && cleanId(node.row.id) === root.id);
    for (const record of s.rootRecords) {
      requireValue(object(record) && RELATIONS.has(record.bucket) && object(record.row) && typeof record.name === "string");
      requireValue([record.source, record.target].every(id => typeof id === "string" && id && cleanId(id) === id)
        && (record.source === root.id || record.target === root.id));
      const data = GRAPH.has(record.bucket) ? { [record.bucket]: { edges: [record.row] } } : { [record.bucket]: [record.row] };
      const actual = connectionRecords(data)[0];
      requireValue(actual && actual.source === record.source && actual.target === record.target && actual.name === record.name);
    }
  }
  if (body.native != null) {
    requireValue(body.kind === "entry" && object(body.native) && object(body.native.node));
    requireValue(typeof body.native.nodeId === "string" && body.native.node.id === body.native.nodeId
      && typeof body.native.sourcePath === "string" && ["text", "file", "link", "group"].includes(body.native.node.type));
  }
  return body;
}
function validateCanvasBatch(body, vaultId) {
  requireValue(body.kind === "canvas-batch" && ["copy", "cut"].includes(body.mode));
  const s = body.snapshot;
  requireValue(object(s) && typeof s.sourcePath === "string" && s.sourcePath.length > 0
    && Array.isArray(s.items) && s.items.length > 1 && Array.isArray(s.edges));
  const nodes = new Set(), entries = new Set(), tags = new Map();
  for (const item of s.items) {
    const node = item?.node;
    requireValue(object(node) && typeof node.id === "string" && node.id && !nodes.has(node.id)
      && ["text", "file", "link", "group"].includes(node.type));
    requireValue(["x", "y", "width", "height"].every(key => Number.isFinite(node[key])));
    nodes.add(node.id);
    if (item.attachments === null) continue;
    const a = item.attachments;
    requireValue(object(a) && !a.includeRoot && !entries.has(a.sourceId));
    validate({ version: 1, payloadId: body.payloadId, vaultId, sessionId: body.sessionId, mode: body.mode,
      kind: "entry", sourceRoot: { id: a.sourceId, type: "entry" }, includeRoot: false, snapshot: a }, vaultId);
    requireValue(findCanvasEntry([a.entry], s.sourcePath, node.id));
    entries.add(a.sourceId);
    for (const tag of a.tags) {
      requireValue(!tags.has(tag.id) || equal(tags.get(tag.id), tag));
      tags.set(tag.id, tag);
    }
  }
  const edges = new Set();
  for (const edge of s.edges) {
    requireValue(object(edge) && typeof edge.id === "string" && edge.id && !edges.has(edge.id)
      && nodes.has(edge.fromNode) && nodes.has(edge.toNode));
    edges.add(edge.id);
  }
  requireValue(equal(s.ids, [...tags.keys()]) && equal(s.tags, [...tags.values()]));
  return body;
}
function initialize(plugin) {
  if (plugin._systemGraphClipboard) return plugin._systemGraphClipboard;
  const freshVault = !plugin.clipboardVaultId;
  plugin.clipboardVaultId ||= randomUUID();
  const broker = plugin._systemGraphClipboard = { sessionId: randomUUID(), tickets: new Map(), cache: null, closed: false };
  // Saving is awaited by publish/read. A failed settings write cannot create
  // clipboard text with an origin that would disappear after restarting.
  broker.ready = freshVault && plugin.saveSettings ? Promise.resolve().then(() => plugin.saveSettings()) : Promise.resolve();
  broker.ready.catch(() => {});
  plugin.register?.(() => shutdown(plugin));
  return broker;
}
function transport(plugin) {
  const api = plugin.graphClipboardTransport || globalThis.navigator?.clipboard;
  if (!api?.readText || !api?.writeText) throw new Error("System clipboard access is unavailable.");
  return api;
}
function digest(body) { return createHash("sha256").update(stable(body)).digest("hex"); }
// Compatibility pointer for cleanup/history. Available moves never lock editing.
function syncPending(plugin) {
  const broker = initialize(plugin);
  plugin.pendingSubtreeCut = [...broker.tickets.values()].find(ticket => ticket.state === "pending" && sameScope(ticket.scope, scope(plugin)))?.clipboard || null;
}
function resolve(plugin, clipboard) {
  if (!clipboard?.wire) return clipboard?.mode === "cut" ? { ...clipboard, mode: "copy" } : clipboard;
  const broker = initialize(plugin), ticket = broker.tickets.get(clipboard.wire.payloadId);
  const live = !broker.closed && clipboard.wire.sessionId === broker.sessionId && ticket?.state === "pending"
    && sameScope(ticket.scope, scope(plugin)) && ticket.digest === digest(clipboard.wire);
  const mode = live ? "cut" : "copy";
  return clipboard.mode === mode ? clipboard : { ...clipboard, mode };
}
function publish(plugin, clipboard, event) {
  const broker = initialize(plugin), requestedScope = scope(plugin);
  const perform = () => {
    requireValue(!broker.closed && !plugin._tagStudioUnloading && sameScope(requestedScope, scope(plugin)), "The database changed before the clipboard could be written.");
    const batch = clipboard.kind === "canvas-batch";
    const body = validate({ version: batch ? 2 : 1, payloadId: randomUUID(), vaultId: plugin.clipboardVaultId, sessionId: broker.sessionId,
      mode: clipboard.mode, kind: clipboard.kind, ...(batch ? {} : {
        sourceRoot: { id: clipboard.sourceId, type: clipboard.kind === "entry" ? "entry" : clipboard.snapshot.sourceType || "tag" },
        includeRoot: clipboard.kind === "tag" || clipboard.snapshot.includeRoot === true }),
      snapshot: clone(clipboard.snapshot), ...(clipboard.native ? { native: clone(clipboard.native) } : {}) }, plugin.clipboardVaultId);
    const preview = previewNames(body);
    const text = (preview ? preview + "\n\n" : "") + PREFIX + "V" + body.version + "\n" + JSON.stringify(body);
    const finish = () => {
      requireValue(!broker.closed && !plugin._tagStudioUnloading && sameScope(requestedScope, scope(plugin)), "The database changed while writing the clipboard.");
      clipboard.wire = body;
      broker.cache = { text, clipboard };
      if (body.mode === "cut") broker.tickets.set(body.payloadId, { state: "prepared", digest: digest(body), scope: requestedScope, clipboard });
      return clipboard;
    };
    if (event?.clipboardData) { event.clipboardData.setData("text/plain", text); return finish(); }
    return Promise.resolve(transport(plugin).writeText(text)).then(finish);
  };
  // ClipboardEvent's DataTransfer is writable only during dispatch. The plugin
  // initializes and persists its vault ID before installing these listeners.
  return event?.clipboardData ? perform() : broker.ready.then(perform);
}

function decode(plugin, text) {
  const broker = initialize(plugin);
  requireValue(!broker.closed && !plugin._tagStudioUnloading, "The plugin is shutting down.");
  const payload = payloadText(text);
  if (payload === null) { broker.cache = null; plugin.graphSubtreeClipboard = null; return null; }
  const newline = payload.indexOf("\n");
  const header = payload.slice(0, newline).replace(/\r$/, "");
  requireValue(newline >= 0 && [HEADER, PREFIX + "V2"].includes(header), "Unsupported Tag Studio clipboard version.");
  let body;
  try { body = JSON.parse(payload.slice(newline + 1)); } catch (_) { throw new Error("Malformed Tag Studio clipboard JSON."); }
  validate(body, plugin.clipboardVaultId);
  requireValue(header === PREFIX + "V" + body.version, "Unsupported Tag Studio clipboard version.");
  let clipboard = broker.cache?.text === text ? broker.cache.clipboard : {
    kind: body.kind, mode: "copy", sourceId: body.kind === "canvas-batch" ? body.snapshot.items[0].node.id : body.sourceRoot.id, snapshot: body.snapshot,
    native: body.native, wire: body, scope: scope(plugin), componentIds: new Set(body.snapshot.ids), deferredFinalizers: []
  };
  // A cache is only an optimization. It cannot retain authority across a scope switch.
  if (!sameScope(clipboard.scope, scope(plugin))) clipboard = { ...clipboard, scope: scope(plugin) };
  clipboard = resolve(plugin, clipboard);
  broker.cache = { text, clipboard }; plugin.graphSubtreeClipboard = clipboard;
  return clipboard;
}
async function read(plugin, event) {
  const broker = initialize(plugin), requestedScope = scope(plugin);
  await broker.ready;
  const text = event?.clipboardData ? event.clipboardData.getData("text/plain") : await transport(plugin).readText();
  requireValue(!broker.closed && !plugin._tagStudioUnloading && sameScope(requestedScope, scope(plugin)), "The database changed while reading the clipboard.");
  return decode(plugin, text);
}
function assertPrepared(plugin, clipboard) {
  const ticket = initialize(plugin).tickets.get(clipboard.wire?.payloadId);
  requireValue(ticket && ticket.state === "prepared" && ticket.digest === digest(clipboard.wire) && sameScope(ticket.scope, scope(plugin)), "The cut was not published to the system clipboard.");
  requireValue(equal(clipboard.snapshot, clipboard.wire.snapshot), "The published cut snapshot changed.");
  return ticket;
}
function activate(plugin, clipboard) {
  assertPrepared(plugin, clipboard).state = "pending"; syncPending(plugin);
}
function consume(plugin, clipboard) {
  const ticket = initialize(plugin).tickets.get(clipboard.wire?.payloadId);
  requireValue(resolve(plugin, clipboard)?.mode === "cut" && ticket, "This cut has already been used or is no longer available.");
  ticket.state = "consumed"; syncPending(plugin);
}
function cancel(plugin) {
  for (const ticket of initialize(plugin).tickets.values()) if (ticket.state === "pending") ticket.state = "cancelled";
  syncPending(plugin);
}
function invalidate(plugin) {
  const broker = plugin?._systemGraphClipboard;
  if (!broker) return;
  broker.tickets.clear();
  broker.cache = null; plugin.pendingSubtreeCut = null;
}
function protectedCuts(plugin) {
  const broker = plugin?._systemGraphClipboard;
  if (!broker) return [];
  return [...broker.tickets.values()].filter(ticket => ticket.state === "pending" && sameScope(ticket.scope, scope(plugin))).map(ticket => ticket.clipboard)
    .concat(broker.shutdownProtected || []);
}
function shutdown(plugin) {
  const broker = plugin?._systemGraphClipboard;
  if (!broker || broker.closed) return;
  broker.shutdownProtected = protectedCuts(plugin);
  invalidate(plugin); broker.closed = true;
}
function ticketStates(plugin) { return new Map([...(plugin._systemGraphClipboard?.tickets || [])].map(([id, ticket]) => [id, ticket.state])); }
function ticketChanges(plugin, before) {
  return [...ticketStates(plugin)].filter(([id, state]) => before.get(id) !== state).map(([id, after]) => ({ id, before: before.get(id) || "disabled", after }));
}
function replayTickets(plugin, changes, reverse) {
  const broker = initialize(plugin);
  for (const change of changes) {
    const ticket = broker.tickets.get(change.id);
    if (ticket) ticket.state = reverse ? change.before : change.after;
  }
  syncPending(plugin);
}
module.exports = { HEADER, isClipboardText, initialize, publish, read, decode, validate, resolve, assertPrepared, activate, consume, cancel, invalidate, shutdown, protectedCuts,
  syncPending, ticketStates, ticketChanges, replayTickets, equal };
