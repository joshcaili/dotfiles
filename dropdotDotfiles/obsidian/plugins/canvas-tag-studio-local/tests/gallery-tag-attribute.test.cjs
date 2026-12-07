const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateEntryQuery } = require('../src/domain/services/query-language.js');
const { connectedEntryToGalleryHit } = require('../src/domain/services/full-graph-entry-search.js');

const targetId = 'f7725470-916f-4161-b041-8dd92fc7b21b';
const data = {
  entries: [targetId, 'parent', 'sibling', 'direct', 'descendant', 'other-value'].map(id => ({
    id, name: '', canvas_path: '__tagstudio_vault_file__', node_type: 'folder', node_id: '',
    properties: { node_file: `House/nested/${id}`, avatar: `icons/${id}.png` }
  })),
  tags: ['orange', 'drainClogSnakeAuger', 'dark-orange', 'plastic', 'unrelated', 'shared'].map(id => ({ id, name: id })),
  tag_entries: [
    { entry_id: targetId, tag_id: 'drainClogSnakeAuger' },
    { entry_id: 'direct', tag_id: 'orange' },
    { entry_id: 'descendant', tag_id: 'dark-orange' },
    { entry_id: 'sibling', tag_id: 'unrelated' },
    { entry_id: 'other-value', tag_id: 'plastic' }
  ],
  full_graph: { nodes: [], edges: [
    ['parent', targetId, 'contains'], ['parent', 'sibling', 'contains'],
    ['drainClogSnakeAuger', 'orange', '()'], ['orange', 'dark-orange', 'parentof'],
    ['drainClogSnakeAuger', 'shared', '()'], ['unrelated', 'shared', '()'],
    ['drainClogSnakeAuger', 'plastic', '()']
  ].map(([source_id, target_id, relation_type], i) => ({ id: String(i), source_id, target_id, relation_type })) }
};
const ids = query => evaluateEntryQuery(data, query, { projectLabeledNodes: true }).map(e => e.id).sort();

test('a named tag value matches an Entry whose subject leads to that value', () => {
  assert.deepEqual(ids(':Tag{name:orange}'), ['descendant', 'direct', targetId].sort());
  const entry = evaluateEntryQuery(data, ':Tag{name:orange}', { projectLabeledNodes: true }).find(e => e.id === targetId);
  assert.equal(connectedEntryToGalleryHit(entry, { housePath: 'House', iconsPath: 'icons' }).node_id, `icons/${targetId}.png`);
});
test('attribute matching never crosses an Entry or turns into another attribute branch', () => {
  assert(!ids(':Tag{name:orange}').includes('parent'));
  assert(!ids(':Tag{name:orange}').includes('sibling'));
  assert(!ids(':Tag{name:orange}').includes('other-value'));
});
test('negation excludes the same attribute matches and cycles terminate', () => {
  assert.deepEqual(ids('-:Tag{name:orange}'), ['other-value', 'parent', 'sibling']);
  const cyclic = structuredClone(data);
  cyclic.full_graph.edges.push({ id: 'cycle', source_id: 'orange', target_id: 'drainClogSnakeAuger', relation_type: '()' });
  assert(evaluateEntryQuery(cyclic, ':Tag{name:orange}', { projectLabeledNodes: true }).some(e => e.id === targetId));
});

test('gallery folder searches include descendants and exclude ancestors and sibling branches', () => {
  const folderData = {
    entries: ['root-card', 'japanese-card', 'math-card', 'cpp-card'].map(id => ({ id, name: id })),
    tags: [
      ['uni', 'Uni'], ['japanese', 'Uni/• 0  Japanese'], ['math', 'Uni/MathDownloadedFromOnline'],
      ['math124', 'Uni/MathDownloadedFromOnline/Math 124'], ['cpp', 'Uni/03.CPP'],
      ['cs', 'Uni/• 05 Computer Science']
    ].map(([id, folder]) => ({ id, name: folder.split('/').at(-1), properties: { uniCanvasFolderPath: folder } })),
    tag_parents: [['uni', 'japanese'], ['uni', 'math'], ['math', 'math124'], ['uni', 'cpp'], ['uni', 'cs']]
      .map(([parent_id, child_id]) => ({ parent_id, child_id, relationType: 'is_a' })),
    tag_entries: [['root-card', 'uni'], ['japanese-card', 'japanese'], ['math-card', 'math124'], ['cpp-card', 'cpp']]
      .map(([entry_id, tag_id]) => ({ entry_id, tag_id }))
  };
  const gallery = query => evaluateEntryQuery(folderData, query, { projectLabeledNodes: true }).map(entry => entry.id).sort();
  assert.deepEqual(gallery(':Tag{name:"• 0  Japanese"}'), ['japanese-card']);
  assert.deepEqual(gallery(':Tag{name:MathDownloadedFromOnline}'), ['math-card']);
  assert.deepEqual(gallery(':Tag{name:Uni}'), ['cpp-card', 'japanese-card', 'math-card', 'root-card']);
  assert.deepEqual(gallery(':Tag{name:"• 05 Computer Science"}'), []);
  assert.deepEqual(gallery(':Tag{name:Uni} AND NOT :Tag{name:"• 0  Japanese"}'), ['cpp-card', 'math-card', 'root-card']);
  assert.deepEqual(gallery('"• 0  Japanese"'), ['japanese-card']);
  assert.deepEqual(gallery('{name:"• 0  Japanese"}'), ['japanese-card']);
});
