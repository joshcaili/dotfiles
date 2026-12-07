const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { loadSource } = require('./helpers/load-source.cjs');
const { CanvasNodeDates } = loadSource('src/plugin/canvas-node-dates.js', { obsidian: { setIcon() {} } });
const { nodeDates, newCardDates, withoutLastOpened, preserveLastOpened, normalizeModifiedDate, sortedModifiedDates } = require('../src/domain/canvas-node-dates.js');
const { canvasSemanticFingerprint } = require('../src/domain/canvas-semantic-fingerprint.js');
const { createScopedPatch, applyScopedPatch } = require('../src/domain/services/graph/graph-clipboard-patch.js');
const { renderCanvasNodeDates } = require('../src/ui/canvas-node-dates.js');
const { readCanvasSidebarRoot } = require('../src/graph/views/canvas-sidebar-root.js');
const clone = value => JSON.parse(JSON.stringify(value));

function fixture(t, enabled = true) {
  const dom = new JSDOM('<main></main>');
  const files = new Map();
  const leaves = [];
  let clock = 100;
  const plugin = { app: { workspace: { getLeavesOfType: () => leaves }, vault: {
    getAbstractFileByPath: path => files.get(path)?.file || null,
    async process(file, callback) {
      const entry = files.get(file.path);
      const updated = callback(entry.raw);
      if (entry.fail) throw new Error('Disk write failed');
      entry.raw = updated;
    }
  } }, getSidebarRefreshViews: () => [] };
  const service = plugin.canvasNodeDates = new CanvasNodeDates(plugin, enabled, () => clock++);
  function makeCanvas(path = 'board.canvas') {
    let nextNodeId = 0;
    const canvas = {
      nodes: new Map(), edges: [], selection: new Set(), readonly: false, history: { data: [], current: -1 }, saves: 0,
      view: { file: { path }, requestSave() { canvas.saves++; }, async save() { if (canvas.fail) throw new Error('Disk write failed'); } },
      getData() { return { nodes: [...this.nodes.values()].map(node => clone(node.getData())), edges: clone(this.edges) }; },
      requestSave() { this.pushHistory(this.getData()); this.view.requestSave(); },
      pushHistory(data) { this.history.data.push(data); this.history.current++; },
      addNode(node) { this.nodes.set(String(node.id), node); },
      createTextNode({ pos, text = '', save = true, focus = true }) {
        const node = makeNode({ id: `new-card-${++nextNodeId}`, type: 'text', ...pos, width: 250, height: 60, text });
        this.addNode(node);
        if (save) this.requestSave();
        if (focus) { this.selectOnly(node); node.startEditing(); }
        return node;
      },
      setReadonly(readonly) { this.readonly = readonly; },
      updateSelection(update) { update(); },
      selectOnly(node) { this.updateSelection(() => { this.selection.clear(); this.selection.add(node); }); },
      markMoved() { return 'moved'; },
      setDragging(value) { this.isDragging = value; return value; },
      cloneData(data) { data.nodes.forEach(node => { node.id += '-copy'; }); return data; },
      importData(data, clear) {
        const ids = new Set();
        for (const row of data.nodes) {
          let node = this.nodes.get(String(row.id));
          if (!node) { node = makeNode(row); this.addNode(node); }
          node.setData(row); this.markMoved(node); ids.add(String(row.id));
        }
        if (clear) for (const id of this.nodes.keys()) if (!ids.has(id)) this.nodes.delete(id);
        this.edges = [...(clear ? [] : this.edges), ...clone(data.edges || [])];
      }
    };
    leaves.push({ view: { canvas } });
    return canvas;
  }
  function makeNode(row) {
    let data = clone(row);
    const node = { id: row.id, nodeEl: dom.window.document.createElement('div'),
      getData: () => clone(data), setData: value => { data = clone(value); },
      startEditing() { this.editing = true; }
    };
    return node;
  }
  t.after(() => { service.dispose(); dom.window.close(); });
  return { service, plugin, dom, files, leaves, makeCanvas, makeNode };
}

function mountCanvasToolbar(canvas, doc) {
  const wrapper = canvas.wrapperEl = doc.createElement('div');
  wrapper.tabIndex = -1;
  const toolbar = canvas.canvasControlsEl = wrapper.appendChild(doc.createElement('div'));
  toolbar.className = 'canvas-controls';
  doc.body.appendChild(wrapper);
  return toolbar;
}

test('Fork card creates and saves a fresh text card with only the source creation date', t => {
  const f = fixture(t), canvas = f.makeCanvas();
  const doc = f.dom.window.document;
  const toolbar = mountCanvasToolbar(canvas, doc);
  const createdAt = 1692399999007;
  const sourceData = { id: 'source', type: 'text', text: '[[Private note]] #tag', color: '4',
    x: 20, y: -30, width: 410, height: 360,
    canvasFilterMeta: { createdAt, lastOpenedAt: createdAt + 5, modifiedDates: ['2024-02-29'], tags: ['tag'] } };
  const edge = { id: 'edge', fromNode: sourceData.id, toNode: 'linked', fromSide: 'right', toSide: 'left' };
  canvas.importData({ nodes: [sourceData, { id: 'linked', type: 'text' }], edges: [edge] }, true);
  let saved, pendingHistory;
  canvas.view.requestSave = () => { canvas.saves++; saved = JSON.stringify(canvas.getData()); };
  canvas.requestSave = () => { pendingHistory = canvas.getData(); canvas.view.requestSave(); };
  canvas.requestPushHistory = { run() {
    if (pendingHistory) canvas.pushHistory(pendingHistory);
    pendingHistory = null;
  } };
  canvas.pushHistory(canvas.getData());
  f.service.reconcile();
  canvas.selectOnly(canvas.nodes.get(sourceData.id));

  const button = toolbar.querySelector('button[aria-label="Fork card"]');
  assert.equal(button.disabled, false);
  button.click();

  const [fork] = canvas.selection;
  const expected = { id: fork.id, type: 'text', x: 478, y: -30, width: 250, height: 60, text: '',
    canvasFilterMeta: { createdAt, modifiedDates: [] } };
  assert.notEqual(fork.id, sourceData.id);
  assert.deepEqual(fork.getData(), expected);
  assert.equal(fork.editing, undefined);
  assert.equal(doc.activeElement, canvas.wrapperEl);
  assert.deepEqual(canvas.nodes.get(sourceData.id).getData(), sourceData);
  assert.deepEqual(canvas.getData().edges, [edge]);
  assert.equal(canvas.saves, 1);
  assert.equal(canvas.history.current, 1);
  assert.deepEqual(canvas.history.data[1].nodes.find(node => node.id === fork.id), expected);

  const reopened = JSON.parse(saved);
  canvas.importData(canvas.history.data[0], true);
  assert.equal(canvas.nodes.has(fork.id), false);
  canvas.importData(canvas.history.data[1], true);
  assert.deepEqual(canvas.nodes.get(fork.id).getData(), expected);
  const ordinary = canvas.createTextNode({ pos: { x: 0, y: 0 }, focus: false });
  assert.equal(nodeDates(ordinary.getData()).createdAt, 101);

  f.leaves.length = 0;
  f.service.reconcile();
  const reopenedCanvas = f.makeCanvas();
  reopenedCanvas.importData(reopened, true);
  f.service.reconcile();
  assert.deepEqual(reopenedCanvas.nodes.get(fork.id).getData(), expected);
});

test('Fork card follows its Canvas selection, date edits, and toolbar lifecycle', async t => {
  const f = fixture(t), canvas = f.makeCanvas(), other = f.makeCanvas('other.canvas');
  const doc = f.dom.window.document;
  const toolbar = mountCanvasToolbar(canvas, doc), otherToolbar = mountCanvasToolbar(other, doc);
  const selector = 'button[aria-label="Fork card"]';
  canvas.importData({ nodes: [{ id: 'legacy', type: 'file', file: 'note.md', x: 0, y: 0, width: 100 }] }, true);
  f.service.reconcile();
  const button = toolbar.querySelector(selector), otherButton = otherToolbar.querySelector(selector);
  assert.equal(button.disabled, true);
  const source = canvas.nodes.get('legacy');
  canvas.selectOnly(source);
  assert.equal(button.disabled, true);
  await f.service.recordDate('board.canvas', ['legacy'], 'createdAt', '1970-01-01T00:00:00Z');
  assert.equal(button.disabled, false);
  assert.equal(otherButton.disabled, true);

  const edge = { id: 'edge' };
  canvas.updateSelection(() => canvas.selection.add(edge));
  assert.equal(button.disabled, true);
  canvas.selectOnly(edge);
  assert.equal(button.disabled, true);
  canvas.selectOnly(source);
  canvas.setReadonly(true);
  assert.equal(button.disabled, true);
  button.click();
  assert.equal(canvas.nodes.size, 1);
  canvas.setReadonly(false);
  assert.equal(button.disabled, false);

  const replacement = mountCanvasToolbar(canvas, doc);
  f.service.reconcile();
  f.service.reconcile();
  assert.equal(toolbar.querySelector(selector), null);
  assert.deepEqual([...replacement.querySelectorAll(selector)], [button]);
  button.click();
  const [fork] = canvas.selection;
  assert.equal(fork.getData().type, 'text');
  assert.equal(nodeDates(fork.getData()).createdAt, 0);

  f.leaves.shift();
  f.service.reconcile();
  assert.equal(replacement.querySelector(selector), null);
  assert.equal(otherToolbar.querySelector(selector), otherButton);
  button.click();
  assert.equal(canvas.nodes.size, 2);
  f.service.dispose();
  assert.equal(otherToolbar.querySelector(selector), null);
});

test('legacy nodes stay undated on load; new cards and clones get independent dates', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  f.plugin.db = { enabled: true, data: { entries: [] } };
  f.plugin.ensureEntryForNode = () => assert.fail('Native card dates do not require an Entry');
  f.plugin.canvasNodeIndex = { getNodeTitle: node => node.text };
  canvas.importData({ nodes: [{ id: 'old', type: 'text', text: 'old' }] }, true);
  f.service.reconcile();
  assert.equal(nodeDates(canvas.nodes.get('old').getData()).createdAt, null);
  const card = f.makeNode({ id: 'new', type: 'text', text: 'new' });
  canvas.addNode(card);
  assert.equal(nodeDates(card.getData()).createdAt, 100);
  await f.service.changeModifiedDate('board.canvas', 'new', '2024-02-29');
  await f.service.markOpened('board.canvas', 'new');
  const record = JSON.parse(JSON.stringify(canvas.getData())).nodes.find(node => node.id === card.id);
  assert.deepEqual(record.canvasFilterMeta, { createdAt: 100, modifiedDates: ['2024-02-29'], lastOpenedAt: 101 });
  const { canvasCard, entryId } = readCanvasSidebarRoot(f.plugin, 'board.canvas', record);
  assert.equal(canvasCard.node, record);
  assert.equal(entryId, null);
  assert.deepEqual(f.plugin.db.data.entries, []);
  const copy = canvas.cloneData({ nodes: [card.getData()], edges: [] });
  canvas.importData(copy, false);
  const dates = nodeDates(canvas.nodes.get('new-copy').getData());
  assert.equal(dates.createdAt, 102);
  assert.deepEqual(dates.modifiedDates, []);
  assert.equal(dates.lastOpenedAt, null);
  assert.deepEqual(nodeDates(card.getData()).modifiedDates, ['2024-02-29']);
});

test('manual dates validate, deduplicate and remove without changing automatic fields', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [newCardDates({ id: 'a', type: 'text', other: true }, 1)] }, true);
  f.service.reconcile();
  await Promise.all(['2024-02-29', '2025-10-02', '2024-02-29'].map(date => f.service.changeModifiedDate('board.canvas', 'a', date)));
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()), { createdAt: 1, lastOpenedAt: null, modifiedDates: ['2025-10-02', '2024-02-29'] });
  await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', '2025-02-29'), /valid date/);
  await f.service.changeModifiedDate('board.canvas', 'a', '2024-02-29', true);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, ['2025-10-02']);
  assert.equal(canvas.nodes.get('a').getData().other, true);
});

test('manual timestamps support pasted local times and offsets alongside legacy dates', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [{ id: 'a', type: 'text', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2024-02-29'] } }] }, true);
  f.service.reconcile();
  await f.service.changeModifiedDate('board.canvas', 'a', ' 2026-11-08 14:30:15 ');
  const local = new Date('2026-11-08T14:30:15').toISOString();
  await f.service.changeModifiedDate('board.canvas', 'a', '2025-02-28T19:30:00-05:00');
  await f.service.changeModifiedDate('board.canvas', 'a', '2025-03-01T00:30:00Z');
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()), {
    createdAt: 1, lastOpenedAt: 2, modifiedDates: [local, '2025-03-01T00:30:00.000Z', '2024-02-29']
  });
  for (const invalid of ['2025-02-29 14:30', '2026-11-08 24:00', '2026-11-08 12:60', '2026-11-08T12:00:60Z', 'not a date']) {
    await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', invalid), /valid date/);
  }
  await f.service.changeModifiedDate('board.canvas', 'a', '2025-02-28T19:30:00-05:00', true);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, [local, '2024-02-29']);
});

test('numeric date formats normalize with month-first ambiguity and strict validation', () => {
  for (const [input, expected] of [
    ['2026-11-10_00-59-38', new Date('2026-11-10T00:59:38').toISOString()],
    [' 2026/1/9 ', '2026-01-09'],
    ['2026.11.10', '2026-11-10'],
    ['11/10/2026', '2026-11-10'],
    ['10-11-2026', '2026-10-11'],
    ['25/12/2026', '2026-12-25'],
    ['29.2.2024', '2024-02-29'],
    ['2/29/2024', '2024-02-29'],
    ['1/9/2026 12:30', new Date('2026-01-09T12:30:00').toISOString()],
    ['9/1/2026_12-30', new Date('2026-09-01T12:30:00').toISOString()],
    ['25/12/2026T12-30-45.12+0530', '2026-12-25T07:00:45.120Z'],
    ['2026-11-10_00-59-38.001Z', '2026-11-10T00:59:38.001Z']
  ]) assert.equal(normalizeModifiedDate(input), expected, input);
  for (const input of [
    '29/2/2025', '2/29/2025', '2026/4/31', '13/13/2026', '2026/11-10',
    '11-10/2026', '11/10/26', '2026-11-10_24-00', '2026-11-10_00-60-00',
    '2026-11-10_00-00-60', '2026-11-10_00:59-38', '2026-11-10_',
    '2026-11-10T12:00:00+25:00', 'November 10, 2026'
  ]) assert.equal(normalizeModifiedDate(input), null, input);
  assert.deepEqual(sortedModifiedDates(['2026-11-10', '11/10/2026', '2026.11.10']), ['2026-11-10']);
  assert.deepEqual(sortedModifiedDates(['2026-11-10_00-59-38Z', '11/10/2026T00:59:38+00:00']), ['2026-11-10T00:59:38.000Z']);
});

test('alternate date formats add, deduplicate and remove through the date service', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [newCardDates({ id: 'a', type: 'text' }, 1)] }, true);
  f.service.reconcile();
  for (const value of ['2026-11-10', '11/10/2026', '2026.11.10']) {
    await f.service.changeModifiedDate('board.canvas', 'a', value);
  }
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, ['2026-11-10']);
  await f.service.changeModifiedDate('board.canvas', 'a', '2026/11/10', true);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, []);
});

test('record date commands use the sidebar editor to save input across selected cards', async t => {
  const f = fixture(t), canvas = f.makeCanvas(), mirror = f.makeCanvas(), notices = [];
  const rows = [
    { id: 'a', type: 'text' },
    { id: 'b', type: 'text', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2024-02-29'], custom: true } }
  ];
  for (const view of [canvas, mirror]) view.importData({ nodes: rows }, true);
  const closed = { file: { path: 'closed.canvas', extension: 'canvas' }, raw: JSON.stringify({ nodes: rows }) };
  f.files.set(closed.file.path, closed);
  f.service.reconcile();
  const commands = new Map();
  const a = { canvasPath: 'board.canvas', nodeId: 'a' };
  const standalone = { canvasPath: '__tagstudio_vault_file__', nodeId: 'note.md' };
  const Plugin = loadSource('src/main.js').default;
  let targets = [];
  let activeView = { getViewType: () => 'canvas' };
  f.plugin.getTagCommandTargets = Plugin.prototype.getTagCommandTargets;
  f.plugin.getSelectedNodeIds = Plugin.prototype.getSelectedNodeIds;
  f.plugin.app.workspace.getActiveViewOfType = () => activeView;
  f.plugin.getActiveCanvasContext = () => activeView.getViewType() === 'canvas'
    ? { canvas, file: canvas.view.file, nodeIndex: canvas.nodes } : null;
  f.plugin.isIgnoredVaultPath = () => false;
  f.plugin.isIgnoredCanvasNode = () => false;
  f.plugin.getSidebarPdfTagPath = () => null;
  canvas.selection = new Set([...canvas.nodes.values(), { id: 'edge' }]);
  f.plugin.addCommand = command => commands.set(command.id, command);
  const { registerCanvasNodeDateCommands } = loadSource('src/plugin/commands/canvas-node-date-commands.js', {
    mocks: { 'src/ui/CanvasNodeDateEditor.js': { openCanvasNodeDateEditor: (plugin, options) => {
      assert.equal(plugin, f.plugin);
      return options;
    } } }
  });
  registerCanvasNodeDateCommands(f.plugin, class { constructor(message) { notices.push(message); } });
  const modified = commands.get('canvas-record-modified-date-time');
  const created = commands.get('canvas-record-created-date-time');
  assert.equal(created.name, 'Canvas: Record created date and time');
  const dates = (view, id) => nodeDates(view.nodes.get(id).getData());
  const firstEditor = await modified.callback();
  assert.equal(firstEditor.value, null);
  assert.equal(firstEditor.label, 'modified date and time');
  await firstEditor.save(' ');
  assert.equal(canvas.history.data.length, 0);
  await firstEditor.save('2023-11-10_00-59-38Z');
  const firstStamp = '2023-11-10T00:59:38.000Z';
  assert.deepEqual(dates(canvas, 'a'), { createdAt: null, lastOpenedAt: null, modifiedDates: [firstStamp] });
  assert.deepEqual(dates(canvas, 'b').modifiedDates, ['2024-02-29', firstStamp]);
  activeView = { getViewType: () => 'tagstudio-preview-gallery-view', getSelectedTagTargets: () => targets };
  for (const command of [modified, created]) {
    for (const selection of [[], [standalone]]) {
      targets = selection;
      await command.callback();
      assert.match(notices.at(-1), /at least one Canvas card/);
    }
  }
  const galleryTargets = [a, { ...a, nodeId: 'b' }, a, ...rows.map(({ id }) => ({ canvasPath: 'closed.canvas', nodeId: id })), standalone];
  targets = galleryTargets;
  const modifiedEditor = await modified.callback();
  targets = [a];
  await modifiedEditor.save('1/9/2024 12:30-05:00');
  assert.match(notices.at(-1), /recorded for 4 Canvas cards/);
  const stamp = '2024-01-09T17:30:00.000Z';
  for (const view of [canvas, mirror]) {
    assert.ok(dates(view, 'a').modifiedDates.includes(stamp));
    assert.deepEqual(dates(view, 'b').modifiedDates, ['2024-02-29', stamp, firstStamp]);
    assert.equal(view.history.data.length, 2);
  }
  assert.deepEqual(JSON.parse(closed.raw).nodes.map(row => nodeDates(row).modifiedDates), [[stamp], ['2024-02-29', stamp]]);
  targets = galleryTargets;
  const createdEditor = await created.callback();
  assert.equal(createdEditor.value, null);
  assert.equal(createdEditor.label, 'created date and time');
  await assert.rejects(createdEditor.save('2/29/2025'), /valid date/);
  await createdEditor.save('11/12/2026');
  const creation = new Date('2026-11-12T00:00:00').getTime();
  const expected = { createdAt: creation, lastOpenedAt: 2, modifiedDates: ['2024-02-29', stamp, firstStamp] };
  for (const view of [canvas, mirror]) {
    assert.equal(dates(view, 'a').createdAt, creation);
    assert.deepEqual(dates(view, 'b'), expected);
    assert.equal(view.history.data.length, 3);
  }
  assert.deepEqual(nodeDates(JSON.parse(closed.raw).nodes[1]), { ...expected, modifiedDates: ['2024-02-29', stamp] });
  assert.equal(JSON.parse(closed.raw).nodes[1].canvasFilterMeta.custom, true);

  canvas.fail = true;
  const retryEditor = await created.callback();
  const retryDate = '2026-11-15T10:00:00Z';
  await assert.rejects(retryEditor.save(retryDate), /2 of 4 Canvas cards.*Disk write failed/);
  for (const view of [canvas, mirror]) {
    assert.equal(dates(view, 'a').createdAt, creation);
    assert.deepEqual(dates(view, 'b'), expected);
    assert.equal(view.history.data.length, 3);
  }
  const updatedCreation = Date.parse(retryDate);
  assert.deepEqual(JSON.parse(closed.raw).nodes.map(row => nodeDates(row).createdAt), [updatedCreation, updatedCreation]);
  canvas.fail = false;
  await retryEditor.save(retryDate);
  assert.equal(dates(canvas, 'a').createdAt, updatedCreation);
  assert.equal(dates(canvas, 'b').createdAt, updatedCreation);
});

test('access updates survive history replay without an undo step or semantic refresh', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [{ id: 'a', type: 'text', text: 'initial' }] }, true);
  f.service.reconcile();
  canvas.pushHistory(canvas.getData());
  const fingerprint = canvasSemanticFingerprint(canvas.getData());
  const snapshot = clone(canvas.getData());
  const historyEntry = canvas.history.data[0];
  canvas.nodes.get('a').startEditing();
  await f.service.pending.get(f.service.key('board.canvas', 'a'));
  assert.equal(canvas.history.data.length, 1);
  assert.equal(canvas.history.data[0], historyEntry);
  assert.equal(canvasSemanticFingerprint(canvas.getData()), fingerprint);
  assert.equal(nodeDates(canvas.nodes.get('a').getData()).lastOpenedAt, 100);
  canvas.importData(snapshot, true);
  assert.equal(nodeDates(canvas.nodes.get('a').getData()).lastOpenedAt, 100);
  assert.equal(nodeDates(canvas.nodes.get('a').getData()).createdAt, null);
  canvas.pushHistory(snapshot);
  assert.equal(nodeDates(canvas.history.data[1].nodes[0]).lastOpenedAt, 100);
});

test('resizing records access while position changes and repeated geometry notifications do not', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  const original = canvas.markMoved;
  canvas.importData({ nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 100,
    canvasFilterMeta: { createdAt: 1, modifiedDates: ['2024-02-29'] } }] }, true);
  f.service.reconcile();
  canvas.pushHistory(canvas.getData());
  const node = canvas.nodes.get('a');
  node.setData({ ...node.getData(), x: 50, y: 75 });
  assert.equal(canvas.markMoved(node), 'moved');
  assert.equal(nodeDates(node.getData()).lastOpenedAt, null);
  node.setData({ ...node.getData(), width: 300 });
  canvas.markMoved(node);
  await f.service.pending.get(f.service.key('board.canvas', 'a'));
  assert.deepEqual(nodeDates(node.getData()), { createdAt: 1, lastOpenedAt: 100, modifiedDates: ['2024-02-29'] });
  assert.equal(canvas.history.data.length, 1);
  canvas.markMoved(node);
  assert.equal(f.service.pending.size, 0);
  node.setData({ ...node.getData(), height: 150 });
  canvas.markMoved(node);
  await f.service.pending.get(f.service.key('board.canvas', 'a'));
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 101);
  f.service.dispose();
  assert.equal(canvas.markMoved, original);
});

test('geometry imports and read-only changes refresh size baselines without recording access', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  const card = { id: 'a', type: 'text', width: 200, height: 100 };
  canvas.importData({ nodes: [card] }, true); f.service.reconcile();
  canvas.importData({ nodes: [{ ...card, width: 300 }] }, true);
  const node = canvas.nodes.get('a');
  canvas.markMoved(node);
  assert.equal(f.service.pending.size, 0);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, null);
  canvas.readonly = true;
  node.setData({ ...node.getData(), width: 400 }); canvas.markMoved(node);
  canvas.readonly = false; canvas.markMoved(node);
  assert.equal(f.service.pending.size, 0);
  node.setData({ ...node.getData(), width: 500 }); canvas.markMoved(node);
  await f.service.pending.get(f.service.key('board.canvas', 'a'));
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  canvas.importData({ nodes: [card] }, true);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  assert.equal(f.service.pending.size, 0);
});

test('resize drags record one timestamp at completion and imports discard pending gestures', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  const card = { id: 'a', type: 'text', width: 200, height: 100 };
  canvas.importData({ nodes: [card] }, true); f.service.reconcile();
  const node = canvas.nodes.get('a');
  assert.equal(canvas.setDragging(true), true);
  for (const width of [210, 220, 230]) {
    node.setData({ ...node.getData(), width }); canvas.markMoved(node);
    await new Promise(setImmediate);
    assert.equal(f.service.pending.size, 0);
    assert.equal(nodeDates(node.getData()).lastOpenedAt, null);
  }
  assert.equal(canvas.setDragging(false), false);
  await f.service.pending.get(f.service.key('board.canvas', 'a'));
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  canvas.setDragging(true);
  node.setData({ ...node.getData(), height: 120 }); canvas.markMoved(node);
  canvas.importData({ nodes: [card] }, true);
  canvas.setDragging(false);
  assert.equal(f.service.pending.size, 0);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
});

test('a resize never schedules a save from another tab with the old card size', async t => {
  const f = fixture(t), first = f.makeCanvas(), second = f.makeCanvas();
  const data = { nodes: [{ id: 'a', type: 'text', width: 200, height: 150 }] };
  const writes = [];
  for (const canvas of [first, second]) {
    canvas.importData(data, true);
    canvas.pushHistory(canvas.getData());
    canvas.view.requestSave = () => writes.push(canvas.getData());
    // Advanced Canvas also requests a save when setData changes metadata.
    const card = canvas.nodes.get('a'), setData = card.setData;
    card.setData = value => { setData(value); canvas.view.requestSave(); };
  }
  f.service.reconcile();
  const card = second.nodes.get('a');
  second.setDragging(true);
  card.setData({ ...card.getData(), width: 360 });
  second.markMoved(card);
  second.setDragging(false);
  await f.service.pending.get(f.service.key('board.canvas', 'a'));

  assert.ok(writes.length > 1);
  assert.deepEqual([...new Set(writes.map(data => data.nodes[0].width))], [360]);
  assert.equal(nodeDates(writes.at(-1).nodes[0]).lastOpenedAt, 100);
  assert.equal(nodeDates(first.history.data[0].nodes[0]).lastOpenedAt, 100);
  assert.equal(second.history.data.length, 1);
});

test('opening the card editor cannot save another tab’s older text', async t => {
  const f = fixture(t), first = f.makeCanvas(), second = f.makeCanvas();
  const writes = [];
  for (const [canvas, text] of [[first, 'Older text'], [second, 'Current text']]) {
    canvas.importData({ nodes: [{ id: 'a', type: 'text', text }] }, true);
    canvas.view.requestSave = () => writes.push(canvas.getData().nodes[0]);
  }
  f.service.reconcile();
  const card = second.nodes.get('a');
  card.startEditing();
  card.setData({ ...card.getData(), text: 'Current text with a draft' });
  await f.service.pending.get(f.service.key('board.canvas', 'a'));

  assert.deepEqual(writes.map(node => node.text), ['Current text with a draft']);
  assert.equal(nodeDates(writes[0]).lastOpenedAt, 100);
});

test('cut imports preserve dates and clipboard patches tolerate subsequent card opens', async t => {
  const f = fixture(t), a = f.makeCanvas(), b = f.makeCanvas('other.canvas');
  a.importData({ nodes: [{ id: 'a', type: 'text', canvasFilterMeta: { createdAt: 1, modifiedDates: ['2024-02-29'], lastOpenedAt: 2 } }] }, true);
  f.service.reconcile();
  const before = a.getData();
  a.nodes.delete('a');
  b.importData(before, false);
  await f.service.markOpened('other.canvas', 'a');
  assert.equal(nodeDates(b.nodes.get('a').getData()).createdAt, 1);
  assert.deepEqual(nodeDates(b.nodes.get('a').getData()).modifiedDates, ['2024-02-29']);
  const original = before;
  const edited = clone(before); edited.nodes[0].text = 'edit';
  const patch = createScopedPatch(withoutLastOpened(original), withoutLastOpened(edited));
  const newer = clone(edited); newer.nodes[0].canvasFilterMeta.lastOpenedAt = 999;
  const restored = preserveLastOpened(applyScopedPatch(withoutLastOpened(newer), patch, true), newer);
  assert.equal(restored.nodes[0].text, undefined);
  assert.equal(nodeDates(restored.nodes[0]).lastOpenedAt, 999);
});

test('closed canvases use atomic saves and live save failures restore date data', async t => {
  const f = fixture(t);
  f.files.set('board.canvas', { file: { path: 'board.canvas', extension: 'canvas' }, raw: JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'note.md', unknown: { keep: 1 } }], edges: [], metadata: { keep: true } }) });
  await f.service.changeModifiedDate('board.canvas', 'a', '2024-02-29');
  await f.service.markOpened('board.canvas', 'a');
  const entry = f.files.get('board.canvas'), saved = JSON.parse(entry.raw);
  assert.deepEqual(saved.nodes[0].unknown, { keep: 1 });
  assert.deepEqual(saved.metadata, { keep: true });
  assert.equal(nodeDates(saved.nodes[0]).createdAt, null);
  entry.fail = true;
  await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', '2025-01-01'), /Disk write/);
  assert.equal(entry.raw, JSON.stringify(saved, null, 2));
  const canvas = f.makeCanvas(); canvas.importData(saved, true); f.service.reconcile();
  canvas.pushHistory(canvas.getData()); canvas.fail = true;
  await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', '2025-01-01'), /Disk write/);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()), nodeDates(saved.nodes[0]));
  assert.equal(canvas.history.data.length, 1);
});

test('sidebar add and remove controls preserve input on failure and automatic dates are text', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [{ id: 'a', type: 'text' }] }, true); f.service.reconcile();
  const root = f.dom.window.document.querySelector('main');
  renderCanvasNodeDates(root, f.plugin, 'board.canvas', canvas.nodes.get('a').getData());
  assert.equal(root.querySelectorAll('input').length, 1);
  const input = root.querySelector('input'); input.value = '2024-02-29'; canvas.fail = true;
  assert.equal(input.type, 'text');
  root.querySelector('button[data-date-action="add"]').click(); await new Promise(setImmediate);
  assert.equal(root.querySelector('input').value, '2024-02-29');
  assert.match(root.querySelector('[role="alert"]').textContent, /Disk write/);
  canvas.fail = false;
  root.querySelector('button[data-date-action="add"]').click(); await new Promise(setImmediate);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, ['2024-02-29']);
  root.querySelector('button[aria-label="Remove modified date 2024-02-29"]').click(); await new Promise(setImmediate);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, []);
  assert.match(root.textContent, /Date created Not recorded/);
  root.querySelector('input').value = '2026-11-08 14:30:15';
  root.querySelector('button[data-date-action="add"]').click(); await new Promise(setImmediate);
  assert.deepEqual(nodeDates(canvas.nodes.get('a').getData()).modifiedDates, [new Date('2026-11-08T14:30:15').toISOString()]);
});

test('read-only and older app sessions prevent date writes', async t => {
  const f = fixture(t, false);
  await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', '2024-02-29'), /read-only/);
  assert.equal(await f.service.markOpened('board.canvas', 'a'), undefined);
  f.service.enabled = true;
  const canvas = f.makeCanvas(); canvas.readonly = true;
  await assert.rejects(f.service.changeModifiedDate('board.canvas', 'a', '2024-02-29'), /read-only/);
});

test('file menu opens record only the originating card and hooks detach on unload', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  let fail = false;
  const leaf = { async openFile() { if (fail) throw new Error('Open failed'); } };
  f.plugin.app.workspace.getLeaf = () => leaf;
  f.service.installOpenHooks();
  const originalOpen = leaf.openFile;
  const file = { path: 'note.md' };
  const node = f.makeNode({ id: 'a', type: 'file', file: file.path });
  node.showMenu = menu => menu.addItem(item => item.onClick(() => f.plugin.app.workspace.getLeaf().openFile(file)));
  canvas.addNode(node);
  f.service.reconcile();
  let click;
  const menu = { addItem(build) { build({ onClick(callback) { click = callback; } }); } };
  node.showMenu(menu);
  fail = true;
  await assert.rejects(click(), /Open failed/);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, null);
  fail = false;
  await click(); await new Promise(setImmediate);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  await leaf.openFile(file); await new Promise(setImmediate);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  assert.notEqual(leaf.openFile, originalOpen);
  f.service.dispose();
  assert.equal(leaf.openFile, originalOpen);
});

test('later editor prototype hooks still receive native editing calls', async t => {
  const f = fixture(t), canvas = f.makeCanvas(), node = f.makeNode({ id: 'a', type: 'text' });
  delete node.startEditing;
  const prototype = { startEditing() {} };
  Object.setPrototypeOf(node, prototype);
  canvas.addNode(node); f.service.reconcile();
  let calls = 0;
  prototype.startEditing = function() { calls++; };
  node.startEditing(); await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(nodeDates(node.getData()).lastOpenedAt, 100);
  f.service.dispose();
  assert.equal(Object.hasOwn(node, 'startEditing'), false);
});

test('leaf hooks release closed tabs, preserve descriptors and allow reattachment', t => {
  const f = fixture(t), workspace = f.plugin.app.workspace;
  workspace.iterateAllLeaves = callback => f.leaves.forEach(callback);
  workspace.getLeaf = () => f.leaves.at(-1);
  const own = { openFile() { return true; } };
  const ownDescriptor = Object.getOwnPropertyDescriptor(own, 'openFile');
  const prototype = { openFile() { return true; } };
  const inherited = Object.create(prototype);
  const replaced = { openFile() { return true; } };
  f.leaves.push(own, inherited, replaced);
  f.service.installOpenHooks();
  assert.equal(f.service.leafHooks.size, 3);
  assert.ok(Object.hasOwn(inherited, 'openFile'));
  const retainedWrapper = replaced.openFile;
  const thirdPartyOpen = function() { return retainedWrapper.call(this); };
  replaced.openFile = thirdPartyOpen;
  f.leaves.length = 0;
  f.service.reconcile();
  assert.equal(f.service.leafHooks.size, 0);
  assert.deepEqual(Object.getOwnPropertyDescriptor(own, 'openFile'), ownDescriptor);
  assert.equal(Object.hasOwn(inherited, 'openFile'), false);
  assert.equal(replaced.openFile, thirdPartyOpen);
  assert.equal(replaced.openFile(), true);
  f.leaves.push(own);
  f.service.reconcile();
  assert.equal(f.service.leafHooks.size, 1);
  assert.notEqual(own.openFile, ownDescriptor.value);
  f.service.dispose();
  f.service.dispose();
  assert.deepEqual(Object.getOwnPropertyDescriptor(own, 'openFile'), ownDescriptor);
  assert.equal(f.service.openHooks.cleanups.length, 0);
});

test('leaf churn keeps only live hooks and no per-leaf global cleanup closures', t => {
  const f = fixture(t), workspace = f.plugin.app.workspace;
  workspace.iterateAllLeaves = callback => f.leaves.forEach(callback);
  workspace.getLeaf = () => {
    const leaf = { openFile() {} };
    f.leaves.push(leaf);
    return leaf;
  };
  f.service.installOpenHooks();
  const globalCleanupCount = f.service.openHooks.cleanups.length;
  for (let i = 0; i < 1000; i++) {
    const leaf = workspace.getLeaf();
    assert.equal(f.service.leafHooks.size, 1);
    f.leaves.pop();
    f.service.reconcile();
    assert.equal(f.service.leafHooks.has(leaf), false);
  }
  assert.equal(f.service.leafHooks.size, 0);
  assert.equal(f.service.openHooks.cleanups.length, globalCleanupCount);
});

test('pending opens preserve successful access tracking after their leaf closes', async t => {
  const f = fixture(t), workspace = f.plugin.app.workspace;
  workspace.iterateAllLeaves = callback => f.leaves.forEach(callback);
  const opens = [];
  const leaf = { openFile() { return new Promise((resolve, reject) => opens.push({ resolve, reject })); } };
  const original = leaf.openFile;
  workspace.getLeaf = () => leaf;
  f.leaves.push(leaf);
  f.service.installOpenHooks();
  const marked = [];
  f.service.markOpened = async (path, id) => { marked.push([path, id]); };
  f.service.openSource = { path: 'source.canvas', id: 'card', file: 'note.md' };
  const successful = leaf.openFile({ path: 'note.md' });
  const unsuccessful = leaf.openFile({ path: 'note.md' });
  const failed = leaf.openFile({ path: 'note.md' });
  f.service.openSource = null;
  f.leaves.pop();
  f.service.reconcile();
  assert.equal(leaf.openFile, original);
  opens[0].resolve(true); opens[1].resolve(false); opens[2].reject(new Error('Open failed'));
  await assert.rejects(failed, /Open failed/);
  assert.equal(await successful, true);
  assert.equal(await unsuccessful, false);
  assert.deepEqual(marked, [['source.canvas', 'card']]);
});

test('date replacements are atomic, deduplicate, and reject stale or invalid drafts', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [{ id: 'a', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2026-11-10', '2026-11-11'] } }] }, true);
  f.service.reconcile();
  const dates = () => nodeDates(canvas.nodes.get('a').getData());
  await assert.rejects(f.service.replaceModifiedDate('board.canvas', 'a', '2026-11-10', 'invalid'), /valid date/);
  canvas.fail = true;
  await assert.rejects(f.service.replaceModifiedDate('board.canvas', 'a', '2026-11-10', '2026-11-12'), /Disk write/);
  assert.deepEqual(dates().modifiedDates, ['2026-11-11', '2026-11-10']);
  canvas.fail = false;
  await f.service.replaceModifiedDate('board.canvas', 'a', '2026-11-10', '11/11/2026');
  assert.deepEqual(dates(), { createdAt: 1, lastOpenedAt: 2, modifiedDates: ['2026-11-11'] });
  await assert.rejects(f.service.replaceModifiedDate('board.canvas', 'a', '2026-11-10', '2026-11-12'), /another view/);
  const saves = canvas.saves;
  await f.service.replaceModifiedDate('board.canvas', 'a', '2026-11-11', '2026-11-11');
  assert.equal(canvas.saves, saves);
});

test('manual timestamps persist independently and backward access corrections survive history', async t => {
  const f = fixture(t), canvas = f.makeCanvas();
  canvas.importData({ nodes: [{ id: 'a', canvasFilterMeta: { createdAt: 1, lastOpenedAt: 90, modifiedDates: ['2026-11-10'] } }] }, true);
  f.service.reconcile();
  canvas.pushHistory(canvas.getData());
  f.service.linkMove('board.canvas', 'moved.canvas', 'a');
  const dates = () => nodeDates(canvas.nodes.get('a').getData());
  await f.service.setTimestamp('board.canvas', 'a', 'createdAt', 1, '2026-11-10');
  assert.equal(dates().createdAt, new Date('2026-11-10T00:00:00').getTime());
  canvas.fail = true;
  await assert.rejects(f.service.setTimestamp('board.canvas', 'a', 'lastOpenedAt', 90, '1970-01-01T00:00:00.020Z'), /Disk write/);
  assert.equal(dates().lastOpenedAt, 90);
  assert.equal(f.service.opened.get(f.service.key('board.canvas', 'a')), 90);
  assert.equal(nodeDates(canvas.history.data[0].nodes[0]).lastOpenedAt, 90);
  canvas.fail = false;
  await f.service.setTimestamp('board.canvas', 'a', 'lastOpenedAt', 90, '1970-01-01T00:00:00.020Z');
  for (const path of ['board.canvas', 'moved.canvas']) assert.equal(f.service.opened.get(f.service.key(path, 'a')), 20);
  for (const snapshot of canvas.history.data) assert.equal(nodeDates(snapshot.nodes[0]).lastOpenedAt, 20);
  canvas.importData(canvas.history.data[0], true);
  assert.equal(dates().lastOpenedAt, 20);
  await f.service.markOpened('board.canvas', 'a');
  assert.equal(dates().lastOpenedAt, 100);
  await assert.rejects(f.service.setTimestamp('board.canvas', 'a', 'lastOpenedAt', 20, '2026-11-10'), /another view/);
  assert.deepEqual(dates().modifiedDates, ['2026-11-10']);
});

test('access dates follow a remapped card without affecting the destination card with its old ID', async t => {
  const f = fixture(t), source = f.makeCanvas(), dest = f.makeCanvas('moved.canvas');
  source.importData({ nodes: [{ id: 'a', canvasFilterMeta: { lastOpenedAt: 90 } }] }, true);
  dest.importData({ nodes: [{ id: 'remapped', canvasFilterMeta: { lastOpenedAt: 90 } },
    { id: 'a', canvasFilterMeta: { lastOpenedAt: 50 } }] }, true);
  f.service.reconcile();
  for (const canvas of [source, dest]) canvas.pushHistory(canvas.getData());
  source.importData({ nodes: [] }, true);
  f.service.linkMove('board.canvas', 'moved.canvas', 'a', 'remapped');

  await f.service.markOpened('moved.canvas', 'remapped');
  assert.equal(nodeDates(source.history.data[0].nodes[0]).lastOpenedAt, 100);
  await f.service.setTimestamp('moved.canvas', 'remapped', 'lastOpenedAt', 100, '1970-01-01T00:00:00.020Z');
  assert.equal(nodeDates(source.history.data[0].nodes[0]).lastOpenedAt, 20);
  assert.equal(nodeDates(dest.nodes.get('remapped').getData()).lastOpenedAt, 20);
  assert.equal(nodeDates(dest.nodes.get('a').getData()).lastOpenedAt, 50);
});

test('closed-canvas timestamp edits and replacements preserve metadata and reject stale writes', async t => {
  const f = fixture(t);
  const entry = { file: { path: 'closed.canvas', extension: 'canvas' }, raw: JSON.stringify({ nodes: [{ id: 'a', canvasFilterMeta: { custom: true, modifiedDates: ['2026-11-10'] } }] }) };
  f.files.set('closed.canvas', entry);
  await f.service.setTimestamp('closed.canvas', 'a', 'createdAt', null, '2026-11-10_00-59-38Z');
  await f.service.setTimestamp('closed.canvas', 'a', 'lastOpenedAt', null, '2026-11-10_00-59-38Z');
  await f.service.replaceModifiedDate('closed.canvas', 'a', '2026-11-10', '11/11/2026');
  const node = JSON.parse(entry.raw).nodes[0];
  assert.equal(node.canvasFilterMeta.custom, true);
  assert.deepEqual(nodeDates(node).modifiedDates, ['2026-11-11']);
  assert.equal(nodeDates(node).lastOpenedAt, Date.parse('2026-11-10T00:59:38Z'));
  await assert.rejects(f.service.setTimestamp('closed.canvas', 'a', 'createdAt', null, '2026-11-12'), /another view/);
  f.service.enabled = false;
  await assert.rejects(f.service.replaceModifiedDate('closed.canvas', 'a', '2026-11-11', '2026-11-12'), /read-only/);
  await assert.rejects(f.service.setTimestamp('closed.canvas', 'a', 'createdAt', nodeDates(node).createdAt, '2026-11-12'), /read-only/);
});
