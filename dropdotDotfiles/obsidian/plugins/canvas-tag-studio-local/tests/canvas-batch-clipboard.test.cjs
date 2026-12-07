const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
const { captureCanvasBatch, prepareCanvasBatchCut, prepareCanvasBatchPaste } = loadSource('src/domain/services/graph/canvas-batch-clipboard.js');
const broker = loadSource('src/domain/services/system-graph-clipboard.js');

function fixture() {
  const nodes = ['a', 'b'].map((id, i) => ({ id, type: 'text', text: id, x: i * 200, y: 0, width: 100, height: 100 }));
  const data = { entries: nodes.map(node => ({ id: `entry-${node.id}`, canvas_path: 'source.canvas', node_id: node.id })),
    tags: [{ id: 'tag', name: 'Only tag', properties: { value: 42 } }],
    tag_entries: [{ entry_id: 'entry-a', tag_id: 'tag', relationType: 'owns', properties: {} }],
    tag_parents: [], fields: [], tag_entry_attribute_flags: [], tag_aliases: [], full_graph: { nodes: [], edges: [] } };
  const snapshot = captureCanvasBatch(data, 'source.canvas', nodes,
    [{ id: 'edge', fromNode: 'a', toNode: 'b' }, { id: 'outside', fromNode: 'a', toNode: 'outside' }],
    new Map(nodes.map(node => [node.id, `entry-${node.id}`])));
  return { data, snapshot };
}
function envelope(snapshot) {
  return { version: 2, vaultId: 'vault', sessionId: 'session', payloadId: 'payload', kind: 'canvas-batch', mode: 'cut', snapshot };
}

test('batch preparation keeps inputs immutable and preserves the only tag through Entry rebinding', () => {
  const { data, snapshot } = fixture(), before = structuredClone(data);
  const detached = prepareCanvasBatchCut(data, snapshot);
  assert.deepEqual(data, before);
  assert.deepEqual(detached.tags, before.tags); assert.equal(detached.tag_entries.length, 0);
  assert.deepEqual(snapshot.edges.map(edge => edge.id), ['edge']);
  const moved = prepareCanvasBatchPaste(detached, snapshot, 'dest.canvas');
  assert.deepEqual(moved.tags, before.tags); assert.deepEqual(moved.tag_entries, before.tag_entries);
  assert.ok(moved.entries.every(entry => entry.canvas_path === 'dest.canvas'));
  assert.ok(detached.entries.every(entry => entry.canvas_path === 'source.canvas'));
});

test('stale source attachments and Entry bindings reject the whole batch without mutation', () => {
  const { data, snapshot } = fixture();
  const changed = structuredClone(data); changed.entries[1].canvas_path = 'elsewhere.canvas';
  assert.throws(() => prepareCanvasBatchCut(changed, snapshot), /binding changed/);
  const changedTag = structuredClone(data); changedTag.tags[0].name = 'new value';
  assert.throws(() => prepareCanvasBatchCut(changedTag, snapshot), /attachments changed/);
  const detached = prepareCanvasBatchCut(data, snapshot);
  detached.entries.push({ id: 'conflict', canvas_path: 'dest.canvas', node_id: 'b' });
  const before = structuredClone(detached);
  assert.throws(() => prepareCanvasBatchPaste(detached, snapshot, 'dest.canvas'), /already belongs/);
  assert.deepEqual(detached, before);
});

test('batch envelopes validate card bindings, tags, and internal edge endpoints', () => {
  const { snapshot } = fixture(), body = envelope(snapshot);
  assert.equal(broker.validate(body, 'vault'), body);
  const edits = [
    value => { value.snapshot.items[1].node.id = 'a'; },
    value => { value.snapshot.items[0].node.x = null; },
    value => { value.snapshot.items[0].attachments.entry.node_id = 'wrong'; },
    value => { value.snapshot.items[0].attachments.entry.canvas_path = 'elsewhere.canvas'; },
    value => { value.snapshot.items[0].attachments.includeRoot = true; },
    value => { value.snapshot.edges[0].toNode = 'outside'; },
    value => { value.snapshot.tags = []; },
    value => { value.snapshot.ids.push('missing'); },
    value => { value.snapshot.items[1].attachments = value.snapshot.items[0].attachments; }
  ];
  for (const edit of edits) {
    const invalid = structuredClone(body); edit(invalid);
    assert.throws(() => broker.validate(invalid, 'vault'));
  }
  assert.throws(() => broker.validate(body, 'another-vault'), /another vault/);
});

test('legacy Entry paths cannot bind Canvas attachment batches', () => {
  for (const path of ['', '__tagstudio_vault_file__']) {
    const { data, snapshot } = fixture();
    data.entries[0].canvas_path = snapshot.items[0].attachments.entry.canvas_path = path;
    data.entries[0].node_type = snapshot.items[0].attachments.entry.node_type = 'text';
    assert.throws(() => broker.validate(envelope(snapshot), 'vault'));
    assert.throws(() => prepareCanvasBatchCut(data, snapshot), /binding changed/);
    assert.throws(() => prepareCanvasBatchPaste(data, snapshot, 'dest.canvas'), /binding changed/);
  }
});
