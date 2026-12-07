const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateEntryQuery } = require('../src/domain/services/query-language.js');

const query = ':Entry{} -"()"*-> {} <-hasInstance- {} <-parentof- {name:plastic}';
const edge = (source_id, target_id, relation_type) => ({
  id: `${source_id}:${relation_type}:${target_id}`, source_id, target_id, relation_type
});
function fixture() {
  return {
    entries: ['root', 'matched', 'sibling', 'child', 'isolated'].map(id => ({
      id, name: id, canvas_path: 'example.canvas', node_id: id
    })),
    tags: ['project', 'instance', 'Array', 'plastic', 'apple'].map(name => ({ id: name, name })),
    full_graph: { nodes: [], edges: [
      edge('root', 'matched', 'contains'), edge('root', 'sibling', 'contains'),
      edge('matched', 'child', 'contains'),
      edge('matched', 'project', '()'), edge('project', 'instance', '()'),
      edge('Array', 'instance', 'hasInstance'), edge('plastic', 'Array', 'parentof'),
      edge('instance', 'apple', '()')
    ] }
  };
}
const ids = (data, text = query, options = { projectLabeledNodes: true }) =>
  evaluateEntryQuery(data, text, options).map(entry => entry.id).sort();

test('Entry-led path returns only its starting card, not its component or lineage', () => {
  const data = fixture();
  assert.deepEqual(ids(data), ['matched']);
  assert.deepEqual(ids(data, query, {}), ['matched']);
  assert.deepEqual(ids(data, query.replace(':Entry{}', ':entry{name:matched}')), ['matched']);
  assert.deepEqual(ids(data, query.replace(':Entry{}', ':Entry{name:child}')), []);
});

test('an ancestor path cannot substitute for an unrelated descendant card', () => {
  const data = fixture();
  data.full_graph.edges.push(edge('root', 'project', '()'));
  assert.deepEqual(ids(data), ['matched', 'root']);
});

test('OR unions anchored paths and NOT excludes their matching cards', () => {
  const data = fixture();
  assert.deepEqual(ids(data, `${query} or :Entry{name:isolated}`), ['isolated', 'matched']);
  assert.deepEqual(ids(data, `-(${query})`), ['child', 'isolated', 'root', 'sibling']);
  assert.deepEqual(ids(data, `${query} and :Entry{name:child}`), []);
});

test('paths retain relationship direction, repeated hops, and cycle handling', () => {
  const data = fixture();
  assert.deepEqual(ids(data, query.replace('-"()"*->', '-"()"->')), []);
  assert.deepEqual(ids(data, query.replace('<-hasInstance-', '-hasInstance->')), []);
  assert.deepEqual(ids(data, query.replace('name:plastic', 'name:missing')), []);
  data.full_graph.edges.push(edge('instance', 'project', '()'));
  assert.deepEqual(ids(data), ['matched']);
});
