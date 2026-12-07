const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { loadSource } = require('./helpers/load-source.cjs');

function fixture(t, kind) {
    const dom = new JSDOM('<div id="pane" style="overflow:auto"><div id="grid"></div></div>', { pretendToBeVisual: true });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLElement.prototype.createDiv = function({ cls = '' } = {}) {
        const child = window.document.createElement('div'); child.className = cls; this.append(child); return child;
    };
    const pane = window.document.getElementById('pane'), grid = pane.firstChild;
    Object.defineProperties(pane, { clientHeight: { value: 200 }, clientTop: { value: 0 } });
    Object.defineProperty(grid, 'clientWidth', { value: 500 });
    pane.getBoundingClientRect = () => ({ top: 0 }); grid.getBoundingClientRect = () => ({ top: -pane.scrollTop });
    class Component {
        constructor() { this.children = new Set(); this.unloads = 0; }
        addChild(child) { this.children.add(child); return child; }
        removeChild(child) { this.children.delete(child); child.unload(); return child; }
        unload() { this.unloads++; for (const child of this.children) child.unload(); this.children.clear(); }
    }
    const frames = new Map(); let frameId = 0, target, owner, finish;
    const { CardGalleryView: View } = loadSource('src/views/CardGalleryView.js', {
        obsidian: {
            ItemView: Component, Component,
            MarkdownRenderer: { renderMarkdown(_text, renderedTarget, _path, component) {
                target = renderedTarget; owner = component;
                const image = window.document.createElement('img'); image.src = 'before.png';
                Object.defineProperties(image, { naturalWidth: { value: 4096 }, naturalHeight: { value: 4096 } });
                target.append(image);
                return new Promise(resolve => { finish = resolve; });
            } }
        },
        globals: {
            window, Element: window.Element, getComputedStyle: window.getComputedStyle.bind(window),
            ResizeObserver: class { observe() {} disconnect() {} },
            requestAnimationFrame(callback) { const id = frameId++; frames.set(id, callback); return id; },
            cancelAnimationFrame(id) { frames.delete(id); }
        }
    });
    const view = new View(null, { textZoom: 3, groupZoom: 3 });
    view.app = { metadataCache: { getFirstLinkpathDest() { return null; } } };
    Object.assign(view, { gridContainer: pane, paneWidthPx: 500, cardRenderers: new WeakMap(), lazyObserver: { observe() {}, disconnect() {} } });
    const node = { id: 'card', width: 500, height: 100, x: 0, y: 0, text: 'Delayed Markdown' };
    const record = view.createVirtualGalleryRecord(kind, { key: 'card', target: {} }, node, 'test.canvas', null, kind === 'group' ? [{ ...node, type: 'text' }] : null);
    view.startVirtualGallery(grid, [record]);
    return {
        view, window, pane, record,
        render() {
            for (let i = 0; i < 20; i++) view._virtualGallery.update();
            const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback();
            assert.ok(finish, 'The real card renderer starts its Markdown work');
            return view._virtualGallery.mounted.get('card');
        },
        async finish() {
            const image = window.document.createElement('img'); image.src = 'late.png'; image.srcset = 'late.png 1x';
            const picture = window.document.createElement('picture'), pictureSource = window.document.createElement('source');
            pictureSource.srcset = 'late.png 1x'; picture.append(pictureSource);
            const video = window.document.createElement('video'), videoSource = window.document.createElement('source');
            videoSource.src = 'late.mp4'; video.append(videoSource);
            let paused = 0, releasedBeforeLoad = false, childUnloads = 0;
            video.pause = () => { paused++; };
            video.load = () => { releasedBeforeLoad = !videoSource.hasAttribute('src'); };
            target.append(image, picture, video);
            owner.addChild({ unload() { childUnloads++; } });
            finish(); await Promise.resolve(); await Promise.resolve();
            assert.equal(image.hasAttribute('src'), false);
            assert.equal(image.hasAttribute('srcset'), false);
            assert.equal(pictureSource.hasAttribute('srcset'), false);
            assert.equal(videoSource.hasAttribute('src'), false);
            assert.equal(paused, 1); assert.equal(releasedBeforeLoad, true);
            assert.equal(childUnloads, 1); assert.equal(owner.children.size, 0);
            assert.equal(target.childNodes.length, 0);
        }
    };
}

for (const kind of ['text', 'group']) for (const reason of ['eviction', 'teardown', 'component unload']) {
    test(`late ${kind} Markdown cannot retain media or child components after ${reason}`, async t => {
        const f = fixture(t, kind);
        await f.view._virtualGallery.ready;
        const entry = f.render(), virtual = f.view._virtualGallery;
        if (reason === 'eviction') {
            virtual.detach(entry);
            assert.equal(virtual.cache.has('card'), false, 'The oversized image evicts the pending card');
        } else if (reason === 'teardown') f.view.teardownGalleryHost(f.pane);
        else f.view.removeChild(entry.card._galleryComponent);
        assert.equal(entry.card._galleryComponent._galleryDisposed, true);
        await f.finish();
        assert.equal(entry.card.childNodes.length, 0);
        assert.equal(f.view.children.size, 0);
        virtual.destroy();
    });
}
