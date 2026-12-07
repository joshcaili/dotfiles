const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { sortGalleryRecords, normalizeGallerySortMode } = require('../src/gallery/gallery-sort.js');
const { normalizeGallerySettings } = require('../src/plugin/saved-preview-gallery-commands.js');
const { OrderedGalleryPacker } = require('../src/gallery/gallery-layout.js');
const { CanvasNodeDates } = require('../src/plugin/canvas-node-dates.js');
const { loadSource } = require('./helpers/load-source.cjs');
const vault = { getAbstractFileByPath: () => ({ basename: 'Canvas', stat: { ctime: 10, mtime: 70 } }) };
function records() {
    return [
        { key: 'file10', file: { path: '10.png', basename: 'File 10', stat: { ctime: 30, mtime: 40 } } },
        { key: 'text', node: { text: '\nFile 2\nrest' }, filePath: 'source.canvas' },
        { key: 'house', file: { path: 'icon.png', basename: 'icon', stat: { ctime: 20, mtime: 90 } } },
        { key: 'group', node: { label: 'A group' }, filePath: 'source.canvas' }
    ];
}
const entries = [{ name: 'House', avatar: { imagePath: 'icon.png' } }];
test('name sorting handles House names, group labels, text and natural file names in both directions', () => {
    const rows = records();
    sortGalleryRecords(rows, { mode: 'name', vault, entries });
    assert.deepEqual(rows.map(r => r.key), ['group', 'text', 'file10', 'house']);
    sortGalleryRecords(rows, { mode: 'name', reverse: true, vault, entries });
    assert.deepEqual(rows.map(r => r.key), ['house', 'file10', 'text', 'group']);
});
test('created and added use Canvas node creation even for linked media on the same canvas', () => {
    const rows = records();
    rows.find(row => row.key === 'text').node.canvasFilterMeta = { createdAt: 50 };
    rows.push({
        key: 'media', filePath: 'source.canvas', node: { type: 'file', canvasFilterMeta: { createdAt: 0 } },
        file: { path: 'linked.png', stat: { ctime: 500 } }
    });
    const addedAt = { text: 1, media: 900, group: 500, house: 20, file10: 30 };
    for (const mode of ['created', 'added']) {
        assert.equal(sortGalleryRecords(rows, { mode, vault, addedAt }), false);
        assert.deepEqual(rows.map(row => row.key), ['text', 'file10', 'house', 'media', 'group']);
        sortGalleryRecords(rows, { mode, reverse: true, vault, addedAt });
        assert.deepEqual(rows.map(row => row.key), ['media', 'house', 'file10', 'text', 'group']);
    }
    assert.deepEqual(addedAt, { text: 1, media: 900, group: 500, house: 20, file10: 30 });
});
test('modified sorts by the newest valid date or time on the card and by mtime on standalone files', () => {
    const midnight = new Date('2026-11-10T00:00:00').getTime();
    const rows = [
        { key: 'legacy', filePath: 'source.canvas', node: { type: 'file' }, file: { stat: { mtime: midnight + 90000000 } } },
        { key: 'group', filePath: 'source.canvas', node: { type: 'group', canvasFilterMeta: { modifiedDates: ['2026-11-10'] } } },
        { key: 'text', filePath: 'source.canvas', node: { type: 'text', canvasFilterMeta: {
            modifiedDates: ['2026-11-10T23:30:00-12:00', '2026-11-11T00:00:00+14:00', '2099-02-30']
        } } },
        { key: 'file', file: { stat: { mtime: midnight - 1 } } },
        { key: 'missing', file: {} }
    ];
    sortGalleryRecords(rows, { mode: 'modified', vault });
    assert.deepEqual(rows.map(row => row.key), ['text', 'group', 'file', 'legacy', 'missing']);
    assert.equal(rows[0].sortData.modified, Date.parse('2026-11-11T11:30:00Z'));
    sortGalleryRecords(rows, { mode: 'modified', reverse: true, vault });
    assert.deepEqual(rows.map(row => row.key), ['file', 'group', 'text', 'legacy', 'missing']);
});
test('saving a card modification date refreshes Gallery order, including after removing the newest date', async t => {
    const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
    const { CardGalleryView } = loadSource('src/views/CardGalleryView.js', {
        globals: { ResizeObserver: class { observe() {} } }
    });
    const file = { path: 'source.canvas', extension: 'canvas', stat: { mtime: 100 } };
    let contents = JSON.stringify({ nodes: [
        { id: 'a', type: 'text', text: 'A', canvasFilterMeta: { modifiedDates: ['2026-01-01'] } },
        { id: 'b', type: 'text', text: 'B', canvasFilterMeta: { modifiedDates: ['2026-02-01'] } }
    ] });
    const events = new Map();
    const vault = {
        getFiles: () => [file],
        getAbstractFileByPath: path => path === file.path ? file : null,
        cachedRead: async () => contents,
        on(name, callback) { events.set(name, callback); },
        async process(target, change) {
            contents = change(contents);
            events.get('modify')(target);
        }
    };
    let order, refresh;
    const plugin = {
        gallerySortMode: 'modified', gallerySettings: {}, app: { vault, workspace: { getLeavesOfType: () => [] } },
        scheduleGalleryRefresh() { refresh = view.renderGallery(); }
    };
    const service = new CanvasNodeDates(plugin, true);
    t.after(() => service.dispose());
    const view = new CardGalleryView({}, plugin);
    Object.assign(view, {
        app: plugin.app, registerEvent() {}, installGalleryKeyboardHandler() {}, attachGalleryGridInteractions() {},
        scheduleGalleryLayout() {}, startVirtualGallery(_grid, rows) { order = rows.map(row => row.node.id); }
    });
    const host = dom.window.document.querySelector('main');
    host.empty = () => host.replaceChildren();
    host.createDiv = () => host.appendChild(host.ownerDocument.createElement('div'));
    view.mountGallery(host);
    t.after(() => { view._groupLabelHover.destroy(); dom.window.close(); });
    await view.renderGallery();
    assert.deepEqual(order, ['b', 'a']);
    await service.changeModifiedDate(file.path, 'a', '2026-03-01');
    await refresh;
    assert.deepEqual(order, ['a', 'b']);
    await service.changeModifiedDate(file.path, 'a', '2026-03-01', true);
    await refresh;
    assert.deepEqual(order, ['b', 'a']);
});
test('standalone last added survives modification and reload, with creation time used for existing files', () => {
    const rows = records(), addedAt = {};
    assert.equal(sortGalleryRecords(rows, { mode: 'added', vault, addedAt, initial: true, now: 100 }), true);
    assert.equal(addedAt.file10, 30);
    assert.deepEqual(Object.keys(addedAt).sort(), ['file10', 'house']);
    const restored = JSON.parse(JSON.stringify(addedAt));
    rows[0].file.stat.mtime = 999;
    assert.equal(sortGalleryRecords(rows, { mode: 'added', vault, addedAt: restored, now: 200 }), false);
    rows.push({ key: 'new', file: { basename: 'Old imported file', stat: { ctime: 1 } } });
    sortGalleryRecords(rows, { mode: 'added', vault, addedAt: restored, now: 300 });
    assert.equal(rows[0].key, 'new');
    assert.equal(restored.new, 300);
    assert.equal(restored.file10, 30);
});
test('settings normalization preserves sort choices and tolerates invalid values', () => {
    assert.equal(normalizeGallerySortMode('invalid'), 'default');
    const settings = normalizeGallerySettings({ gallerySortMode: 'modified', gallerySortReverse: true });
    assert.equal(settings.gallerySortMode, 'modified');
    assert.equal(settings.gallerySortReverse, true);
    assert.equal(normalizeGallerySettings({ gallerySortMode: null }).gallerySortMode, 'default');
});
test('ordered shelves retain mixed aspect ratios and leave holes without backfilling earlier rows', () => {
    const packer = new OrderedGalleryPacker(500);
    const sizes = [[300, 200], [200, 50], [100, 100], [200, 300], [250, 40], [900, 20]];
    const placed = sizes.map(([w, h]) => packer.place(w, h));
    assert.deepEqual(placed, [
        { x: 0, y: 0, width: 300, height: 200 },
        { x: 300, y: 0, width: 200, height: 50 },
        { x: 0, y: 200, width: 100, height: 100 },
        { x: 100, y: 200, width: 200, height: 300 },
        { x: 0, y: 500, width: 250, height: 40 },
        { x: 0, y: 540, width: 500, height: 20 }
    ]);
    assert.equal(packer.height, 560);
});
