const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');
const methods = ['holdGalleryRefreshLayout', 'releaseGalleryRefreshLayout', 'async renderGallery']
    .map(name => source.match(new RegExp('^    ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^    \\}', 'm'))[0]).join(',');
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
    let height = 20000, top = 12000, readGate, layoutGate;
    const clamp = () => { top = Math.min(top, Math.max(0, Math.max(height, parseFloat(style.minHeight) || 0) - 400)); };
    const style = { minHeight: '25px' };
    const host = {
        style, isConnected: true, clientWidth: 600,
        getBoundingClientRect: () => ({ height: Math.max(height, parseFloat(style.minHeight) || 0) }),
        empty() { height = 0; clamp(); },
        createDiv() { return { isConnected: true }; }
    };
    const view = vm.runInNewContext(`({ ${methods} })`, {
        resolveGalleryFolder: () => ({ configured: false, path: '' }), import_obsidian: {}, console,
        require: () => ({ prepareGalleryImageDimensions: async () => { await readGate?.promise; } })
    });
    Object.assign(view, {
        gridContainer: host, plugin: {}, app: { vault: { getFiles: () => [], adapter: {} } },
        clearGalleryCardLayouts() {}, renderedGalleryCards: new Map(), attachGalleryGridInteractions() {}, commitGalleryCardCatalog() {}, scheduleGalleryLayout() {},
        startVirtualGallery() {
            height = 1000; clamp(); // The first packing slice is shorter than the old catalog.
            const ready = layoutGate?.promise.then(() => { height = 20000; clamp(); });
            this._virtualGallery = { ready, destroy() { height = 0; clamp(); } };
        }
    });
    return {
        view, host, get top() { clamp(); return top; }, set top(value) { top = value; clamp(); },
        blockRead() { return readGate = deferred(); }, blockLayout() { return layoutGate = deferred(); },
        clearGates() { readGate = layoutGate = null; }, setHeight(value) { height = value; clamp(); }
    };
}
test('gallery refresh keeps the viewport through reads and partial packing, including user navigation', async () => {
    const f = fixture(), read = f.blockRead(), layout = f.blockLayout();
    const render = f.view.renderGallery();
    assert.equal(f.top, 12000);
    assert.equal(f.host.style.minHeight, '20000px');
    f.top = 12500;
    read.resolve(); await Promise.resolve(); await Promise.resolve();
    assert.equal(f.top, 12500);
    layout.resolve(); await render;
    assert.equal(f.top, 12500);
    assert.equal(f.host.style.minHeight, '25px');
    assert.equal(f.view._galleryRefreshLayout, null);
});
test('superseded refresh cannot release a newer layout hold; shorter results release reserved space', async () => {
    const f = fixture(), oldRead = f.blockRead();
    const oldRender = f.view.renderGallery();
    const newRead = f.blockRead(), layout = f.blockLayout();
    const newRender = f.view.renderGallery();
    oldRead.resolve(); await oldRender;
    assert.equal(f.host.style.minHeight, '20000px');
    assert.equal(f.top, 12000);
    newRead.resolve(); layout.resolve(); await newRender;
    assert.equal(f.top, 12000);
    assert.equal(f.host.style.minHeight, '25px');
    f.clearGates();
    await f.view.renderGallery(); // A final small layout is allowed to clamp naturally.
    f.setHeight(100);
    assert.equal(f.top, 0);
    assert.equal(f.host.style.minHeight, '25px');
});
test('render failure releases the layout reservation', async () => {
    const f = fixture();
    f.view.app.vault.getFiles = () => { throw new Error('Injected catalog failure'); };
    const original = console.error; console.error = () => {};
    try { await f.view.renderGallery(); } finally { console.error = original; }
    assert.equal(f.view._galleryRefreshLayout, null);
    assert.equal(f.host.style.minHeight, '25px');
});
