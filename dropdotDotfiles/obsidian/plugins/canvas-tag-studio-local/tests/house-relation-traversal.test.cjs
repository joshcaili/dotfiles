const test = require('node:test');
const assert = require('node:assert/strict');
const { buildHouseGraphData } = require('../src/domain/house-graph-data.js');
const { focusedRelationPredicate } = require('../src/domain/focused-relation-filter.js');

function colorGraph() {
  const nodes = ['entry:card', 'entry:empty', 'white-instance', 'white-preset', 'color',
    'blue-preset', 'unrelated-instance', 'unrelated-detail', 'local-detail']
    .map(id => ({ id, entityType: id.startsWith('entry:') ? 'entry' : 'tag',
      hasPreset: ['white-preset', 'color', 'blue-preset'].includes(id) }));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = [
    ['entry:card', 'white-instance', '()'],
    ['white-preset', 'white-instance', 'hasInstance'],
    ['color', 'white-preset', 'parentof'],
    ['color', 'blue-preset', 'parentof'],
    ['blue-preset', 'unrelated-instance', 'hasInstance'],
    ['unrelated-instance', 'unrelated-detail', 'contains'],
    ['white-instance', 'local-detail', 'contains']
  ].map(([source, target, relationType]) => ({ source: byId.get(source), target: byId.get(target), relationType }));
  return { nodes, edges };
}
const configuredRelationLabels = ['hasInstance', 'parentof'];
const nodeIds = graph => graph.nodes.map(node => node.id).sort();

function indirectColorGraph() {
  const graph = colorGraph();
  const racket = { id: 'racket', entityType: 'tag' };
  const black = { id: 'black-instance', entityType: 'tag' };
  const blackPreset = { id: 'black-preset', entityType: 'tag', hasPreset: true };
  const white = graph.nodes.find(node => node.id === 'white-instance');
  const color = graph.nodes.find(node => node.id === 'color');
  graph.nodes.push(racket, black, blackPreset);
  graph.edges[0].target = racket;
  graph.edges.push(
    { source: racket, target: white, relationType: '()' },
    { source: racket, target: black, relationType: '()' },
    { source: blackPreset, target: black, relationType: 'hasInstance' },
    { source: color, target: blackPreset, relationType: 'parentof' }
  );
  return graph;
}

test('standard configured relations reach instances attached through another tag', () => {
  const graph = indirectColorGraph();
  const result = buildHouseGraphData({ graph, entryId: 'card', graphMode: 'is_a', configuredRelationLabels });
  for (const id of ['white-instance', 'white-preset', 'black-instance', 'black-preset', 'color']) {
    assert.ok(result.nodes.some(node => node.id === id), `missing ${id}`);
  }
  assert.ok(result.edges.every(edge => configuredRelationLabels.includes(edge.relationType)));
  assert.ok(!result.nodes.some(node => node.id === 'racket' || node.id === 'unrelated-detail'));
});

test('focused configured relations reach indirect instances without restoring other instances', () => {
  const graph = indirectColorGraph();
  const matches = focusedRelationPredicate({ graph, focusedNodeId: 'entry:card', configuredRelationLabels });
  const result = buildHouseGraphData({
    graph: { nodes: graph.nodes, edges: graph.edges.filter(matches) }, membershipGraph: graph,
    entryId: 'card', graphMode: 'is_a', focusedConfiguredRelations: true, configuredRelationLabels
  });
  assert.deepEqual(nodeIds(result), ['black-instance', 'black-preset', 'color', 'white-instance', 'white-preset']);
  assert.deepEqual(result.edges.map(edge => edge.relationType).sort(), ['hasInstance', 'hasInstance', 'parentof', 'parentof']);
  const other = buildHouseGraphData({ graph, entryId: 'card', graphMode: 'other_relations', configuredRelationLabels });
  assert.deepEqual(nodeIds(other), ['black-instance', 'entry:card', 'local-detail', 'racket', 'white-instance']);
  assert.ok(other.edges.every(edge => !configuredRelationLabels.includes(edge.relationType)));
});

test('Other relations cannot cross hidden instance and color hierarchy links', () => {
  const graph = colorGraph();
  const result = buildHouseGraphData({ graph, entryId: 'card', graphMode: 'other_relations', configuredRelationLabels });
  assert.deepEqual(nodeIds(result), ['entry:card', 'local-detail', 'white-instance']);
  assert.deepEqual(result.edges.map(edge => edge.relationType).sort(), ['()', 'contains']);
  const empty = buildHouseGraphData({ graph, entryId: 'empty', graphMode: 'other_relations', configuredRelationLabels });
  assert.deepEqual(nodeIds(empty), ['entry:empty']);
  assert.deepEqual(empty.edges, []);
});

test('hidden direct entry membership still seeds allowed tag relations', () => {
  const graph = colorGraph();
  graph.edges[0].relationType = 'parentof';
  const result = buildHouseGraphData({ graph, entryId: 'card', graphMode: 'other_relations', configuredRelationLabels });
  assert.deepEqual(nodeIds(result), ['entry:card', 'local-detail', 'white-instance']);
  assert.deepEqual(result.edges.map(edge => edge.relationType), ['contains']);
});

test('configured traversal and focused relevance filtering retain their intended behavior', () => {
  const graph = colorGraph();
  const standard = buildHouseGraphData({ graph, entryId: 'card', graphMode: 'is_a', showGalleryEntry: true, configuredRelationLabels });
  assert.ok(standard.nodes.some(node => node.id === 'color'));
  assert.ok(!standard.nodes.some(node => node.id === 'unrelated-detail'));
  assert.ok(!standard.nodes.some(node => node.id === 'local-detail'));
  const matches = focusedRelationPredicate({ graph, focusedNodeId: 'entry:card', configuredRelationLabels });
  const focused = buildHouseGraphData({
    graph: { nodes: graph.nodes, edges: graph.edges.filter(matches) }, membershipGraph: graph,
    entryId: 'card', graphMode: 'is_a', focusedConfiguredRelations: true, configuredRelationLabels
  });
  assert.deepEqual(nodeIds(focused), ['color', 'white-instance', 'white-preset']);
  assert.deepEqual(focused.edges.map(edge => edge.relationType).sort(), ['hasInstance', 'parentof']);
});
