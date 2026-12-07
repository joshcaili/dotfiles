const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { loadSource, pluginMethods } = require('./helpers/load-source.cjs');
const iconAdapter = { setIcon(el, name) { el.dataset.icon = name; } };
const { registerCanvasTagStatus } = loadSource('src/plugin/canvas-tag-status.js', { obsidian: iconAdapter });

test('status rendering preserves two-argument calls and cleanup is repeatable', () => {
  const { renderCanvasTagStatus, clearCanvasTagStatus } = loadSource('src/ui/canvas-tag-status.js', { obsidian: iconAdapter });
  const dom = new JSDOM('<div></div>');
  try {
    const host = dom.window.document.querySelector('div');
    renderCanvasTagStatus(host, true, true);
    assert.equal(host.querySelectorAll('.tagstudio-canvas-ignore-icon').length, 1);
    renderCanvasTagStatus(host, true);
    assert.equal(host.classList.contains('tagstudio-canvas-tagged'), true);
    assert.equal(host.children.length, 0);
    renderCanvasTagStatus(host, false);
    assert.equal(host.classList.contains('tagstudio-canvas-tagged'), false);
    clearCanvasTagStatus(host); clearCanvasTagStatus(host);
    assert.equal(host.children.length, 0);
  } finally { dom.window.close(); }
});

function fixture() {
  const windows = [], leaves = [], events = new Map(), cleanups = [], tags = new Map();
  const workspace = {
    getLeavesOfType: () => leaves,
    on(name, callback) { events.set(name, callback); return { name }; },
    onLayoutReady(callback) { callback(); }
  };
  const plugin = {
    app: { workspace, vault: { on: () => ({}) } }, db: { enabled: true },
    registerEvent() {}, register(cleanup) { cleanups.push(cleanup); },
    getEntryDetails: (path, id) => ({ tags: (tags.get(`${path}:${id}`) || []).map(name => ({ name })) })
  };
  function leaf(path) {
    const dom = new JSDOM('<div class="canvas-wrapper"></div>', { pretendToBeVisual: true });
    const frames = new Map(); let next = 0;
    dom.window.requestAnimationFrame = callback => { frames.set(++next, callback); return next; };
    dom.window.cancelAnimationFrame = id => frames.delete(id);
    windows.push(dom);
    const el = dom.window.document.querySelector('div');
    const canvas = { nodes: new Map() };
    const result = { view: { file: { path }, containerEl: el, canvas }, frames };
    leaves.push(result);
    result.add = id => {
      const nodeEl = dom.window.document.createElement('div');
      nodeEl.className = 'canvas-node'; el.appendChild(nodeEl);
      const node = { id, nodeEl }; canvas.nodes.set(id, node);
      if (!plugin.db.data.entries.some(e => e.canvas_path === path && e.node_id === id)) plugin.db.data.entries.push({ id: `${path}:${id}`, canvas_path: path, node_id: id });
      return node;
    };
    return result;
  }
  plugin.db.data = { entries: [], tags: [], tag_entries: [], full_graph: { edges: [] } };
  const originalSet = tags.set.bind(tags);
  tags.set = (key, names) => {
    originalSet(key, names);
    const data = plugin.db.data;
    data.tags = []; data.tag_entries = [];
    for (const [target, values] of tags) {
      for (const [i, name] of values.entries()) {
        const id = `${target}:${i}`;
        data.tags.push({ id, name }); data.tag_entries.push({ entry_id: target, tag_id: id });
      }
    }
    return tags;
  };
  const controller = registerCanvasTagStatus(plugin);
  const flush = async () => {
    await Promise.resolve();
    for (const leaf of leaves) {
      const callbacks = [...leaf.frames.values()]; leaf.frames.clear(); callbacks.forEach(callback => callback());
    }
    await Promise.resolve();
  };
  return { plugin, tags, leaves, leaf, controller, flush, events,
    close() { cleanups.forEach(cleanup => cleanup()); windows.forEach(dom => dom.window.close()); } };
}

test('border state reflects current tags across leaves and undo/redo-style refreshes without idle work', async () => {
  const f = fixture();
  try {
    const a = f.leaf('a.canvas'), b = f.leaf('b.canvas');
    const one = a.add('one'), two = b.add('one');
    f.controller.reconcile(); await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    f.tags.set('a.canvas:one', ['first', 'second']);
    f.controller.reconcile(); f.controller.reconcile();
    assert.equal(a.frames.size, 1);
    await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), true);
    assert.equal(two.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    assert.equal(one.nodeEl.children.length, 0);
    assert.equal(a.frames.size, 0);
    f.tags.set('a.canvas:one', []); f.controller.reconcile(); await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    f.tags.set('a.canvas:one', ['first']); f.controller.reconcile(); await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), true);
    f.plugin.db.enabled = false; f.controller.reconcile(); await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    assert.equal(one.nodeEl.isConnected, true);
  } finally { f.close(); }
});

test('persisted native tag links reach the border through the real entry reader', async () => {
  const { InlineTagStudioCompatDb } = loadSource('src/domain/db/InlineTagStudioCompatDb.js');
  const f = fixture();
  try {
    const db = new InlineTagStudioCompatDb({}, 'test');
    db.data = db._defaultData();
    db.data.entries = [{ id: 7, canvas_path: 'a.canvas', node_id: 'one', node_type: 'text', name: '' }];
    db.data.tags = [{ id: 'native', name: 'Saved tag' }, { id: 'graph', name: 'Graph tag' }];
    f.plugin.db = db;
    Object.assign(f.plugin, pluginMethods(['getEntryDetails', 'nodeHasAnyTags']));
    const a = f.leaf('a.canvas'), node = a.add('one');
    f.controller.reconcile(); await f.flush();
    assert.equal(node.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);

    // Ladybug projects native tagged relationships separately from graph edges.
    db.data.tag_entries = [{ entry_id: '7', tag_id: 'native', direction: 'incoming', relationType: 'custom label' }];
    f.controller.reconcile(); await f.flush();
    assert.deepEqual(Array.from(db.getEntryDetails('a.canvas', 'one').tags, tag => tag.id), ['native']);
    assert.equal(node.nodeEl.classList.contains('tagstudio-canvas-tagged'), true);

    // Preserve graph-backed links and deduplicate a link present in both stores.
    db.data.full_graph.edges = [
      { source_id: '7', target_id: 'native', relation_type: '()' },
      { source_id: 'graph', target_id: '7', relation_type: 'related' }
    ];
    assert.deepEqual(Array.from(db.getEntryDetails('a.canvas', 'one').tags, tag => tag.id), ['native', 'graph']);
    db.data.tags[0].name = 'Ignore';
    f.controller.reconcile(); await f.flush();
    assert.equal(node.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    assert.equal(node.nodeEl.querySelectorAll('.tagstudio-canvas-ignore-icon').length, 1);
    db.data.tag_entries = []; db.data.full_graph.edges = [];
    f.controller.reconcile(); await f.flush();
    assert.equal(node.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    assert.equal(node.nodeEl.children.length, 0);
  } finally { f.close(); }
});

test('DOM replacement, new nodes, leaf closure and unload release status classes and scheduled work', async () => {
  const f = fixture();
  try {
    const a = f.leaf('a.canvas'), b = f.leaf('b.canvas');
    const old = a.add('old'); b.add('other');
    f.controller.reconcile(); await f.flush();
    const fresh = a.add('new'); await f.flush();
    assert.equal(f.controller.records.get(a.view.canvas).nodes.has(fresh.nodeEl), true);
    const replacement = old.nodeEl.cloneNode(false);
    old.nodeEl.replaceWith(replacement); old.nodeEl = replacement;
    await f.flush();
    assert.equal(f.controller.records.get(a.view.canvas).nodes.has(replacement), true);
    assert.equal(f.controller.records.get(a.view.canvas).nodes.size, 2);
    a.view.canvas.nodes.delete('new'); fresh.nodeEl.remove(); await f.flush();
    assert.equal(f.controller.records.get(a.view.canvas).nodes.size, 1);
    f.leaves.pop(); f.controller.reconcile(); await f.flush();
    assert.equal(b.view.containerEl.querySelectorAll('.tagstudio-canvas-tagged').length, 0);
    assert.equal(f.controller.records.size, 1);
    f.controller.reconcile(); f.controller.dispose();
    assert.equal(a.frames.size, 0);
    assert.equal(a.view.containerEl.querySelectorAll('.tagstudio-canvas-tagged').length, 0);
    assert.equal(f.controller.records.size, 0);
    f.events.get('layout-change')();
    assert.equal(f.controller.records.size, 0);
  } finally { f.close(); }
});


test('ignore overrides all other tags, updates in place, and settles without idle work', async () => {
  const f = fixture();
  try {
    const a = f.leaf('a.canvas'), b = f.leaf('b.canvas');
    const one = a.add('one'), two = b.add('one');
    f.tags.set('b.canvas:one', ['ordinary']);
    for (const names of [['ignore'], ['ordinary', ' Ignore '], ['IGNORE', 'other']]) {
      f.tags.set('a.canvas:one', names);
      f.controller.reconcile(); await f.flush(); await f.flush();
      assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
      const icon = one.nodeEl.querySelector('.tagstudio-canvas-ignore-icon');
      assert.ok(icon);
      assert.equal(icon.dataset.icon, 'tag');
      assert.match(icon.title, /ignore/);
      f.controller.reconcile(); await f.flush(); await f.flush();
      assert.equal(one.nodeEl.querySelector('.tagstudio-canvas-ignore-icon'), icon);
      assert.equal(a.frames.size, 0);
      assert.equal(two.nodeEl.classList.contains('tagstudio-canvas-tagged'), true);
    }
    for (const names of [['ignored'], ['ordinary'], [], ['ignore'], ['ordinary']]) {
      f.tags.set('a.canvas:one', names);
      f.controller.reconcile(); await f.flush(); await f.flush();
      assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), names.length > 0 && !names.includes('ignore'));
      assert.equal(one.nodeEl.querySelectorAll('.tagstudio-canvas-ignore-icon').length, names.includes('ignore') ? 1 : 0);
    }
    f.tags.set('a.canvas:one', ['ignore']); f.controller.reconcile(); await f.flush();
    const old = one.nodeEl, replacement = old.cloneNode(false);
    old.replaceWith(replacement); one.nodeEl = replacement; await f.flush(); await f.flush();
    assert.equal(old.querySelector('.tagstudio-canvas-ignore-icon'), null);
    assert.equal(replacement.querySelectorAll('.tagstudio-canvas-ignore-icon').length, 1);
    f.plugin.db.enabled = false; f.controller.reconcile(); await f.flush();
    assert.equal(replacement.querySelector('.tagstudio-canvas-ignore-icon'), null);
    f.plugin.db.enabled = true; f.controller.reconcile(); await f.flush();
    f.leaves.shift(); f.controller.reconcile();
    assert.equal(replacement.querySelector('.tagstudio-canvas-ignore-icon'), null);
    f.tags.set('b.canvas:one', ['ignore']); f.controller.reconcile(); await f.flush();
    f.controller.dispose();
    assert.equal(two.nodeEl.children.length, 0);
    assert.equal(b.frames.size, 0);
  } finally { f.close(); }
});


test('content churn and pan do not rescan tags or redraw unchanged card decorations', async () => {
  const f = fixture();
  try {
    const a = f.leaf('a.canvas'), one = a.add('one');
    f.tags.set('a.canvas:one', ['ignore']);
    let scans = 0;
    const rows = f.plugin.db.data.tag_entries;
    Object.defineProperty(f.plugin.db.data, 'tag_entries', { get() { scans++; return rows; } });
    f.plugin.getEntryDetails = () => { throw new Error('Per-card entry scans must not run'); };
    f.controller.reconcile(); f.controller.reconcile(); await f.flush();
    assert.equal(scans, 1);
    const badge = one.nodeEl.firstElementChild;
    const mutations = [];
    const observer = new one.nodeEl.ownerDocument.defaultView.MutationObserver(changes => mutations.push(...changes));
    observer.observe(one.nodeEl, { attributes: true, childList: true });
    f.controller.reconcile(false); await f.flush();
    assert.equal(scans, 1);
    assert.equal(mutations.length, 0);
    const content = one.nodeEl.ownerDocument.createElement('div'); one.nodeEl.appendChild(content);
    await Promise.resolve();
    assert.equal(a.frames.size, 0);
    content.innerHTML = '<span>rendered Markdown</span>'; await Promise.resolve();
    assert.equal(a.frames.size, 0);
    a.add('new'); await f.flush();
    assert.equal(scans, 1);
    assert.equal(one.nodeEl.firstElementChild, badge);
    // In-place tag rename / undo invalidates once, without rebuilding per card.
    f.plugin.db.data.tags[0].name = 'ordinary';
    f.controller.reconcile(); await f.flush();
    assert.equal(scans, 2);
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), true);
    assert.equal(one.nodeEl.querySelector('.tagstudio-canvas-ignore-icon'), null);
    // Projection replacement is also detected during host mounting.
    f.plugin.db.data = { entries: [], tags: [], tag_entries: [], full_graph: { edges: [] } };
    a.add('replacement'); await f.flush();
    assert.equal(one.nodeEl.classList.contains('tagstudio-canvas-tagged'), false);
    observer.disconnect();
  } finally { f.close(); }
});

test('status uses exact canvas bindings for native tags, graph links and imported IDs', () => {
  const { buildCanvasTagStatusIndex } = loadSource('src/domain/canvas-tag-status.js');
  const status = buildCanvasTagStatusIndex({
    entries: [
      { id: 7, canvas_path: 'a.canvas', node_id: 'one' },
      { id: 'graph-entry', canvas_path: 'b.canvas', node_id: 'one' },
      { id: 'legacy', canvas_path: '', node_id: 'old', node_type: 'text' },
      { id: 'legacy-sentinel', canvas_path: '__tagstudio_vault_file__', node_id: 'sentinel', node_type: 'group' },
      { id: 'exact', canvas_path: 'a.canvas', node_id: 'old' }
    ],
    tags: [{ id: 'i', name: ' Ignore ' }, { id: 't', name: 'tag' }],
    tag_entries: [{ entry_id: '007', tag_id: 't' }, { entry_id: 'legacy', tag_id: 'i' }, { entry_id: 'legacy-sentinel', tag_id: 'i' }],
    full_graph: { edges: [{ source_id: 'i', target_id: '7' }, { source_id: 'graph-entry', target_id: 't' }] }
  });
  assert.equal(status('a.canvas', 'one'), 2);
  assert.equal(status('b.canvas', 'one'), 1);
  assert.equal(status('other.canvas', 'one'), 0);
  assert.equal(status('other.canvas', 'old'), 0);
  assert.equal(status('a.canvas', 'old'), 0);
  assert.equal(status('other.canvas', 'sentinel'), 0);
  assert.equal(status('a.canvas', 'missing'), 0);
});


test('plane pan and zoom use inline styles without computed reads, redraws or idle frames', async () => {
  const f = fixture();
  try {
    const a = f.leaf('a.canvas'), node = a.add('one');
    const el = a.view.containerEl, win = el.ownerDocument.defaultView;
    const plane = el.ownerDocument.createElement('div'); plane.className = 'canvas';
    plane.style.transform = 'translate(0px, 0px) scale(0.5)';
    el.appendChild(plane); plane.appendChild(node.nodeEl);
    win.getComputedStyle = () => { throw new Error('Zoom must not force computed style'); };
    f.controller.reconcile(); await f.flush();
    assert.equal(el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom'), '2');
    for (let i = 0; i < 30; i++) {
      plane.style.transform = `translate(${i}px, 0px) scale(0.5)`;
      await Promise.resolve();
      assert.equal(a.frames.size, 0);
      assert.equal(el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom'), '2');
    }
    plane.style.transform = 'translate(0px, 0px) scale(2)'; await Promise.resolve();
    assert.equal(el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom'), '0.5');
    assert.equal(a.frames.size, 0);
    const replacement = plane.cloneNode(false); replacement.style.transform = 'scale(1)';
    plane.replaceWith(replacement); replacement.appendChild(node.nodeEl); await f.flush();
    replacement.style.transform = 'scale(0.25)'; await Promise.resolve();
    assert.equal(el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom'), '4');
    f.controller.dispose();
    replacement.style.transform = 'scale(2)'; await Promise.resolve();
    assert.equal(el.style.getPropertyValue('--tagstudio-canvas-inverse-zoom'), '');
  } finally { f.close(); }
});
