const assert = require("node:assert/strict");
const test = require("node:test");
const { cutEntryIds, emptiedCanvasEntries, emptyCanvasEntryIds } = require("../src/domain/services/graph/canvas-entry-lifecycle.js");
const { validateClipboardPatch } = require("../src/domain/services/graph/graph-clipboard-data.js");

const card = (id, nodeId = "card") => ({ id, canvas_path: "Test.canvas", node_id: nodeId, node_type: "text", name: "" });

test("automatic cleanup preserves ambiguous Canvas card bindings", () => {
  const entry = card("first");
  const duplicate = { ...card("second"), node_type: "unrecognized" };
  const before = { entries: [entry, duplicate], tag_entries: [{ entry_id: entry.id, tag_id: "tag" }] };
  const after = { entries: [entry, duplicate], tag_entries: [] };

  assert.deepEqual([...emptiedCanvasEntries(before, after)], []);
  assert.deepEqual([...emptiedCanvasEntries(before, { ...after, entries: [entry] })], [entry.id]);
});

test("stored legacy graph and scoped relationships protect a Canvas Entry", () => {
  const entry = card("saved");
  const data = { entries: [entry], _metaProperties: {
    __tagstudio_full_graph_state: { edges: [{ source_id: "tag:other", target_id: "entry:saved" }] }
  } };
  assert.equal(emptyCanvasEntryIds(data, [entry]).size, 0);
  assert.deepEqual([...emptiedCanvasEntries(data, { entries: [entry] })], [entry.id]);

  const withScopedRelationship = { entries: [entry], tag_compositions: [{
    entry_id: "entry:saved", subject_id: "subject", attribute_id: "attribute"
  }] };
  assert.equal(emptyCanvasEntryIds(withScopedRelationship, [entry]).size, 0);
  assert.throws(() => validateClipboardPatch(withScopedRelationship, { ...withScopedRelationship, entries: [] }),
    /newer Canvas Entry reference/);
  assert.throws(() => validateClipboardPatch(data, { ...data, entries: [] }), /newer Canvas Entry reference/);
});

test("graph history rejects newly competing Canvas card bindings", () => {
  const original = card("original");
  const replacement = card("replacement");
  const before = { entries: [replacement] };
  const competing = { entries: [original, replacement] };

  assert.throws(() => validateClipboardPatch(before, competing), /newer Canvas card binding/);
  assert.doesNotThrow(() => validateClipboardPatch(competing, { entries: [original, { ...replacement, name: "Updated" }] }));
  assert.doesNotThrow(() => validateClipboardPatch(before, { entries: [original] }));
  assert.doesNotThrow(() => validateClipboardPatch(before, { entries: [replacement, { ...original, canvas_path: "Other.canvas" }] }));
});

test("pending cuts protect the Canvas Entries from which they detached graph data", () => {
  const entry = card("saved");
  const before = { entries: [entry], tag_entries: [{ entry_id: entry.id, tag_id: "tag", direction: "incoming" }] };
  const after = { entries: [entry], tag_entries: [] };
  const protectedIds = cutEntryIds([
    { kind: "tag", snapshot: { sourceId: "tag" }, detachedCanvasEntryIds: ["saved"] },
    { kind: "branch", snapshot: { sourceEntryId: "branch-card" } },
    { kind: "canvas-batch", snapshot: { items: [{ attachments: { sourceId: "native-card" } }, { attachments: null }] } }
  ]);
  assert.deepEqual([...protectedIds], ["saved", "branch-card", "native-card"]);
  assert.deepEqual([...emptiedCanvasEntries(before, after, protectedIds)], []);
  assert.deepEqual([...emptiedCanvasEntries(before, after)], [entry.id]);
});
