const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');

function fixture() {
    let nextFrame = 0, reads = 0, markdown = 0, media = 0, rebuilds = 0;
    const frames = new Map(), observers = [];
    class Element {
        constructor(cls = '') {
            this.cls = cls;
            this.children = [];
            this.style = { setProperty(name, value) { this[name] = value; } };
            this.dataset = {};
            this.isConnected = true;
            this.clientWidth = 500;
            this.clientHeight = 200;
        }
        createDiv(options = {}) { const child = new Element(options.cls); this.children.push(child); return child; }
        addEventListener() {}
        empty() { throw new Error('Resize must preserve card DOM'); }
    }
    class Observer {
        constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
        observe(target) { this.targets.push(target); }
        disconnect() { this.disconnected = true; }
    }
    const context = {
        performance: { now: () => performance.now() },
        ResizeObserver: Observer,
        IntersectionObserver: Observer,
        requestAnimationFrame(callback) { const id = nextFrame++; frames.set(id, callback); return id; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    const { CardGalleryView: View } = loadSource('src/views/CardGalleryView.js', {
        obsidian: { ItemView: class {}, MarkdownRenderer: { renderMarkdown() { markdown++; } } },
        globals: context,
        mocks: {
            'src/gallery/gallery-group-labels.js': {
                bindGalleryGroupLabelHover: () => ({ destroy() {} }),
                resolveGroupLabelHoverArea: () => null,
                normalizeCanvasGroupLabel: () => ''
            },
            'src/gallery/gallery-path.js': { resolveGalleryFolder: () => ({ configured: false, valid: true, path: '' }) }
        }
    });
    const view = new View(null, { textZoom: 8, groupZoom: 8, mediaZoom: 3 });
    view.app = { vault: { read() { reads++; throw new Error('Unexpected vault read'); } } };
    view.gridContainer = new Element();
    view.containerEl = new Element();
    view._galleryGridEl = view.gridContainer;
    view.paneWidthPx = 500;
    view.cardRenderers = new WeakMap();
    view.lazyObserver = new Observer(() => {});
    view.registerGalleryCard = (card, descriptor) => view.renderedGalleryCards.set(descriptor.key, card);
    view.renderMedia = () => { media++; };
    view.renderGallery = () => { rebuilds++; };
    view.installGalleryKeyboardHandler = () => {};
    return {
        view, Element, frames, observers, clock:context.performance,
        counts: () => ({ reads, markdown, media, rebuilds }),
        frame() { const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(); },
        resize(width) { view.gridContainer.clientWidth = width; view.scheduleGalleryLayout(); this.frame(); },
        mount(card) { card.dataset.mounted = 'true'; view.cardRenderers.get(card)(); },
    };
}

const descriptor = { key: 'card', target: {} };

test('observer notifications coalesce, preserve cards, and skip unchanged/hidden widths', () => {
    const f = fixture(), v = f.view;
    v.mountGallery(v.gridContainer);
    const paneObserver = v.paneObserver;
    assert.equal(paneObserver.targets.length, 2);
    const card = new f.Element();
    let layouts = 0;
    v.registerGalleryCardLayout(card, () => layouts++);
    v.renderedGalleryCards.set('card', card);
    v.selectedGalleryCardKeys.add('card');
    v._galleryCardSpecIndex = 120;
    const before = f.counts();
    v.gridContainer.clientWidth = 300;
    paneObserver.callback(); paneObserver.callback(); paneObserver.callback();
    assert.equal(f.frames.size, 1);
    f.frame();
    assert.equal(layouts, 2);
    assert.equal(v.paneWidthPx, 300);
    assert.equal(v.renderedGalleryCards.get('card'), card);
    assert.ok(v.selectedGalleryCardKeys.has('card'));
    assert.equal(v._galleryCardSpecIndex, 120);
    f.resize(300); f.resize(0);
    assert.equal(layouts, 2);
    assert.deepEqual(f.counts(), before);
});

test('text resizes using cached height and preserves rendered Markdown', () => {
    const f = fixture(), v = f.view, grid = v.gridContainer;
    v.renderTextCard(grid, { width: 1000, height: 100, text: 'Preview' }, 'a.canvas', descriptor);
    const card = grid.children[0];
    f.mount(card);
    f.frame(); // Initial natural heights are measured together after mounting.
    const body = card.children[0], node = body.children[0];
    assert.equal(node.style.transform, 'scale(0.4)');
    assert.equal(body.style.height, '80px');
    const preview = card._ro.targets[0];
    Object.defineProperty(preview, 'clientHeight', { get() { throw new Error('Resize must not measure each text card'); } });
    f.resize(102);
    assert.equal(node.style.transform, 'scale(0.1)');
    assert.equal(card.style.gridColumnEnd, 'span 102');
    assert.equal(body.style.height, '20px');
    f.resize(500);
    assert.equal(node.style.transform, 'scale(0.4)');
    assert.equal(card.children[0], body);
    assert.equal(f.counts().markdown, 1);
});

test('late content height updates persist through resize and lazy remount', () => {
    const f = fixture(), v = f.view, grid = v.gridContainer;
    v.renderTextCard(grid, { width: 1000, height: 100, text: 'Preview' }, 'a.canvas', descriptor);
    const card = grid.children[0]; f.mount(card);
    const preview = card._ro.targets[0];
    preview.clientHeight = 400; card._ro.callback();
    f.resize(102);
    assert.equal(card.style.gridRowEnd, 'span 42');
    card.dataset.mounted = '';
    card._ro.disconnect();
    f.resize(500);
    assert.equal(card.style.gridRowEnd, 'span 162');
    f.mount(card);
    assert.equal(card.children.at(-1).children[0].style.transform, 'scale(0.4)');
});

test('group spans and newly created cards use the current width', () => {
    const f = fixture(), v = f.view, grid = v.gridContainer;
    v.renderMinimapCard(grid, { width: 1000, height: 500 }, [], 'a.canvas', descriptor);
    const first = grid.children[0];
    f.resize(100);
    assert.equal(first.style.gridColumnEnd, 'span 100');
    v.renderId = 1;
    v.renderMinimapCard(grid, { width: 1000, height: 500 }, [], 'a.canvas', { ...descriptor, key: 'second' });
    assert.equal(grid.children[1].style.gridColumnEnd, 'span 100');
    f.resize(500);
    assert.equal(first.style.gridColumnEnd, 'span 400');
    assert.equal(grid.children[1].style.gridColumnEnd, 'span 400');
});

for (const kind of ['standalone', 'canvas']) {
    test(`${kind} media completing during resize uses latest width and keeps content`, async () => {
        const f = fixture(), v = f.view, grid = v.gridContainer;
        let resolve;
        v.getMediaRatio = () => new Promise(r => resolve = r);
        const file = { name: 'image.png' };
        const pending = kind === 'standalone'
            ? v.renderStandaloneFileCard(grid, file, descriptor)
            : v.renderFileCard(grid, { file: 'image.png' }, 'a.canvas', file, descriptor);
        f.resize(100);
        resolve({ ratio: 1, isMedia: true }); await pending;
        const card = grid.children[0];
        assert.equal(card.style.gridColumnEnd, 'span 100');
        f.mount(card);
        const body = card.children[0];
        f.resize(500);
        assert.equal(card.style.gridColumnEnd, 'span 224');
        assert.equal(card.children[0], body);
        assert.equal(f.counts().media, 1);
    });

    test(`${kind} stale media completion is discarded`, async () => {
        const f = fixture(), v = f.view, grid = v.gridContainer;
        let resolve;
        v.getMediaRatio = () => new Promise(r => resolve = r);
        const file = { name: 'image.png' };
        const pending = kind === 'standalone'
            ? v.renderStandaloneFileCard(grid, file, descriptor)
            : v.renderFileCard(grid, { file: 'image.png' }, 'a.canvas', file, descriptor);
        v._galleryGridEl = new f.Element();
        resolve({ ratio: 1, isMedia: true }); await pending;
        assert.equal(v.galleryCardLayouts.size, 0);
        assert.equal(v.cardRenderers.get(grid.children[0]), undefined);
        assert.equal(v.lazyObserver.targets.length, 0);
    });
}

test('scrollbar correction updates in place; teardown cancels work and disconnects card observers', () => {
    const f = fixture(), v = f.view;
    v.renderTextCard(v.gridContainer, { width: 1000, text: 'Preview' }, 'a.canvas', descriptor);
    const card = v.gridContainer.children[0]; f.mount(card);
    const ro = card._ro;
    f.resize(485);
    assert.equal(v.paneWidthPx, 485);
    assert.equal(f.counts().rebuilds, 0);
    v.scheduleGalleryLayout();
    assert.equal(f.frames.size, 1);
    v.teardownGalleryHost(v.gridContainer);
    assert.equal(f.frames.size, 0);
    assert.equal(v.galleryCardLayouts.size, 0);
    assert.ok(ro.disconnected);
    assert.equal(card._ro, undefined);
    f.frame();
    assert.equal(v.gridContainer, null);
});

test('full render schedules scrollbar layout correction without rereading the catalog', async () => {
    const f = fixture(), v = f.view;
    let catalogs = 0, fileScans = 0;
    v.app.vault.getFiles = () => { fileScans++; return []; };
    v.gridContainer.empty = () => { v.gridContainer.children = []; };
    v.attachGalleryGridInteractions = grid => { v._galleryGridEl = grid; };
    v.commitGalleryCardCatalog = () => catalogs++;
    v.startVirtualGallery = (grid, records) => { assert.equal(records.length, 0); };
    // Use the actual full-render implementation rather than the resize safety spy.
    await Object.getPrototypeOf(v).renderGallery.call(v);
    assert.equal(catalogs, 1);
    assert.equal(fileScans, 1);
    assert.equal(f.frames.size, 1);
    v.gridContainer.clientWidth = 485;
    f.frame();
    assert.equal(v.paneWidthPx, 485);
    assert.equal(catalogs, 1);
    assert.equal(fileScans, 1);
});

test('text measurements read all heights before writes and drop detached or torn-down cards', () => {
    const f = fixture(), v = f.view, events = [];
    const a = new f.Element(), b = new f.Element(), detached = new f.Element();
    for (const [card, id] of [[a, 'a'], [b, 'b'], [detached, 'gone']]) {
        v.queueGalleryTextMeasurement(card, () => { events.push(`read ${id}`); return 123; }, height => events.push(`write ${id} ${height}`));
    }
    detached.isConnected = false;
    assert.equal(f.frames.size, 1); f.frame();
    assert.deepEqual(events, ['read a', 'read b', 'write a 123', 'write b 123']);
    v.queueGalleryTextMeasurement(a, () => { throw new Error('cancelled'); }, () => {});
    v.clearGalleryCardLayouts(); f.frame();
});

test('minimap work shares one frame budget across cards and pauses detached cards', () => {
    const f = fixture(), v = f.view; let work = 0;
    f.clock.now = () => work * 2;
    const a = new f.Element(), b = new f.Element(); let aSteps = 0, bSteps = 0;
    v.queueGalleryChildWork(a, () => { work++; return ++aSteps < 2; });
    v.queueGalleryChildWork(b, () => { work++; return ++bSteps < 2; });
    assert.equal(f.frames.size, 1); f.frame();
    assert.equal(aSteps, 2); assert.equal(bSteps, 0);
    assert.equal(a._galleryChildTimer, null);
    b.isConnected = false; f.frame();
    assert.equal(bSteps, 0); assert.equal(b._galleryChildTimer, null);
    assert.equal(v._galleryChildWork.size, 0);
});
