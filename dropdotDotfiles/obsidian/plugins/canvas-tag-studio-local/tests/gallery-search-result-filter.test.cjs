const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateEntryQuery, parseQueryLanguage } = require('../src/domain/services/query-language.js');
const { projectGallerySearchHits } = require('../src/domain/services/full-graph-entry-search.js');
const { isGallerySearchMatch, splitGallerySearchPolarity } = require('../src/domain/services/gallery/gallery-search-result-filter.js');

const VAULT_FILE = '__tagstudio_vault_file__';

test('excluded search hits leave every other gallery card visible, including cards without entries', () => {
  const excluded = new Map([['School.canvas', new Set(['tagged-node'])]]);

  assert.equal(isGallerySearchMatch(excluded, 'exclude', 'School.canvas', 'tagged-node'), false);
  assert.equal(isGallerySearchMatch(excluded, 'exclude', 'School.canvas', 'untagged-node'), true);
  assert.equal(isGallerySearchMatch(excluded, 'exclude', 'Files.canvas', 'untagged-file-node'), true);
  assert.equal(isGallerySearchMatch(new Map(), 'exclude', 'School.canvas', 'unindexed-node'), true);
});

test('search hits match exact canvas and standalone file identities', () => {
  const hits = new Map([['School.canvas', new Set(['same-id'])], [VAULT_FILE, new Set(['note.md'])]]);

  assert.equal(isGallerySearchMatch(hits, 'include', 'School.canvas', 'same-id'), true);
  assert.equal(isGallerySearchMatch(hits, 'include', 'Files.canvas', 'same-id'), false);
  assert.equal(isGallerySearchMatch(hits, 'include', VAULT_FILE, 'same-id'), false);
  assert.equal(isGallerySearchMatch(hits, 'include', VAULT_FILE, 'note.md'), true);
  assert.equal(isGallerySearchMatch(hits, 'include', 'Files.canvas', 'note.md'), false);
  assert.equal(isGallerySearchMatch(null, 'include', 'School.canvas', 'anything'), true);
});

test('Gallery discards legacy Canvas Entry search hits with blank or placeholder paths', () => {
  const entries = [
    { id: 'blank', canvas_path: '', node_id: 'same-id', node_type: 'text' },
    { id: 'sentinel', canvas_path: VAULT_FILE, node_id: 'same-id', node_type: 'group' },
    { id: 'bound', canvas_path: 'School.canvas', node_id: 'same-id', node_type: 'group' },
    { id: 'file', canvas_path: VAULT_FILE, node_id: 'note.md', node_type: 'file' }
  ];
  const rawHits = entries.map(({ id, canvas_path, node_id }) => ({ entry_id: id, canvas_path, node_id }));
  assert.deepEqual(projectGallerySearchHits(rawHits, { entries }), rawHits.slice(2));
});

test('a negated tag query excludes matching cards but keeps unmatched and unindexed gallery cards', () => {
  const data = {
    entries: [
      { id: 'tagged-entry', canvas_path: 'School.canvas', node_id: 'tagged-node' },
      { id: 'untagged-entry', canvas_path: 'School.canvas', node_id: 'untagged-node' }
    ],
    tags: [{ id: 'tagged', name: 'tagged' }],
    tag_entries: [{ entry_id: 'tagged-entry', tag_id: 'tagged' }],
    full_graph: { nodes: [], edges: [] }
  };
  const { ast, mode } = splitGallerySearchPolarity(parseQueryLanguage('-:Tag{name:tagged}'));
  const hits = new Map();
  for (const entry of evaluateEntryQuery(data, ast, { projectLabeledNodes: true })) {
    const path = entry.canvas_path;
    if (!hits.has(path)) hits.set(path, new Set());
    hits.get(path).add(entry.node_id);
  }

  assert.equal(mode, 'exclude');
  assert.equal(isGallerySearchMatch(hits, mode, 'School.canvas', 'tagged-node'), false);
  assert.equal(isGallerySearchMatch(hits, mode, 'School.canvas', 'untagged-node'), true);
  assert.equal(isGallerySearchMatch(hits, mode, 'School.canvas', 'unindexed-node'), true);
});
