const test = require('node:test');
const assert = require('node:assert/strict');
const { createSharedPropertySchemaController } = require('../src/domain/services/shared-property-schema.js');

function fixture(schema = { type: 'String', list: false }, peers = []) {
  const writes = [], templates = [], notices = [];
  const controller = createSharedPropertySchemaController({
    label: 'Tag', templates: { Tag: { preset: schema } }, rawOrder: { Tag: ['preset'] },
    discoverPeerFields: false, listPeers: () => peers, peerLabel: peer => peer.label,
    peerProperties: peer => peer.properties,
    savePeerProperties: (peer, properties) => { writes.push({ id: peer.id, properties }); return true; },
    persistTemplates: (fields, order) => { templates.push({ fields, order }); return true; },
    notify: message => notices.push(message)
  });
  return { controller, writes, templates, notices };
}

test('editing an empty preset value does not write templates or migrate unrelated null presets', () => {
  const peers = Array.from({ length: 1000 }, (_, id) => ({ id, label: 'Tag', properties: { preset: null } }));
  const f = fixture(undefined, peers);
  assert.equal(f.controller.update({ key: 'preset', value: 'preset', propertyType: 'String', isList: false }, { previousIsList: false }), true);
  assert.equal(f.writes.length, 0);
  assert.equal(f.templates.length, 0);
  assert.ok(peers.every(peer => peer.properties.preset === null));
});

test('actual schema changes still validate and migrate peer values once', () => {
  const f = fixture(undefined, [{ id: 'a', label: 'Tag', properties: { preset: '42' } }]);
  assert.equal(f.controller.update({ key: 'preset', propertyType: 'Integer', isList: false }), true);
  assert.equal(f.templates.length, 1);
  assert.deepEqual(f.writes, [{ id: 'a', properties: { preset: 42 } }]);
  f.controller.update({ key: 'preset', propertyType: 'Integer', isList: false });
  assert.equal(f.writes.length, 1);
  assert.equal(f.templates.length, 1);
});

test('invalid schema changes remain rejected without writes', () => {
  const f = fixture(undefined, [{ id: 'a', label: 'Tag', properties: { preset: 'text' } }]);
  assert.equal(f.controller.update({ key: 'preset', propertyType: 'Integer', isList: false }), false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.templates.length, 0);
  assert.match(f.notices[0], /Cannot change shared property/);
});

test('renames, list promotion and value deletion still migrate peers', () => {
  const peers = [{ id: 'a', label: 'Tag', properties: { preset: 'value' } }];
  const renamed = fixture(undefined, peers);
  renamed.controller.update({ key: 'renamed', propertyType: 'String', isList: false }, { previousKey: 'preset' });
  assert.deepEqual(renamed.writes, [{ id: 'a', properties: { renamed: 'value' } }]);
  const list = fixture(undefined, peers);
  list.controller.update({ key: 'preset', propertyType: 'String', isList: true });
  assert.deepEqual(list.writes, [{ id: 'a', properties: { preset: ['value'] } }]);
  const removed = fixture(undefined, peers);
  removed.controller.update({ key: 'preset' }, { remove: true, deleteValues: true });
  assert.deepEqual(removed.writes, [{ id: 'a', properties: {} }]);
});
