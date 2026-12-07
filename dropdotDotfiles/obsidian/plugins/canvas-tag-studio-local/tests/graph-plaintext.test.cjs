const test = require('node:test');
const assert = require('node:assert/strict');
const { formatGraphPlaintext } = require('../src/domain/services/graph/graph-plaintext.js');
const edge = (source, target) => ({ source: { id: source }, target: { id: target }, relationType: 'parentof' });

test('vertical copy keeps isolated and duplicate names, labels and presets with stable references', () => {
  const text = formatGraphPlaintext([
    { id: 'a', name: 'Chair', labels: ['Tag'], preset: 'household' },
    { id: 'b', name: 'Chair', labels: ['Object'] },
    { id: 'c', name: 'Lamp\n shade' },
    { id: 'd', name: '', labels: ['Tag'], properties: { secret: 'omit' } }
  ]);
  assert.match(text, /\[1\] Chair\n\n\[2\] Chair\n\n\[3\] Lamp shade\n\n\[4\] Unnamed node/);
  assert.match(text, /Node details\n\[1\] Tag; preset: household/);
  assert.ok(!text.includes('secret'));
  assert.equal(formatGraphPlaintext(), '(empty graph)');
});

test('parent branches down to two children with node-link connectors rather than an outline', () => {
  const text = formatGraphPlaintext([{ id: 'p', name: 'Parent' }, { id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }], [edge('p', 'a'), edge('p', 'b')]);
  const rows = text.split('\n');
  assert.ok(rows.findIndex(row => row.includes('Parent')) < rows.findIndex(row => row.includes('Alpha')));
  assert.equal(rows.filter(row => row.includes('Alpha'))[0], rows.filter(row => row.includes('Beta'))[0]);
  assert.match(text, /┌─+┴─+┐/);
  assert.equal((text.match(/▼/g) || []).length, 2);
  assert.ok(!text.includes('--parentof-->'));
});

test('shared child appears once with both parent links meeting above its arrow', () => {
  const text = formatGraphPlaintext([{ id: 'a', name: 'Parent A' }, { id: 'b', name: 'Parent B' }, { id: 'c', name: 'Child' }], [edge('a', 'c'), edge('b', 'c')]);
  assert.equal((text.match(/Child/g) || []).length, 1);
  assert.match(text, /[├┤┼]/);
  assert.equal((text.match(/▼/g) || []).length, 1);
});

test('cycles, self loops and parallel edges terminate without dropping relation counts', () => {
  const nodes = [{ id: 'z', name: 'Zulu' }, { id: 'a', name: 'Alpha' }];
  const text = formatGraphPlaintext(nodes, [edge('z', 'a'), edge('a', 'z'), edge('a', 'z'), edge('hidden', 'a')]);
  assert.equal((text.match(/Alpha/g) || []).length, 1);
  assert.equal((text.match(/Zulu/g) || []).length, 1);
  assert.match(text, /1 → 2: 2 parallel relations/);
  assert.ok(!text.includes('hidden'));
  assert.match(formatGraphPlaintext([nodes[0]], [edge('z', 'z')]), /▼/);
});
