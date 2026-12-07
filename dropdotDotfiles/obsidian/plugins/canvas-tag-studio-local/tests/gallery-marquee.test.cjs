const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const selection = require('../src/gallery/gallery-selection.js');
const { GalleryIntervalIndex } = require('../src/gallery/gallery-layout.js');
const { GalleryVirtualizer } = require('../src/gallery/gallery-virtualizer.js');
const source = fs.readFileSync(path.join(__dirname, '../src/views/CardGalleryView.js'), 'utf8');

function fixture(t) {
    const dom = new JSDOM('<div id="grid"><div class="canvas-preview-card"><video></video></div><div class="canvas-preview-card"></div></div>');
    t.after(() => dom.window.close());
    const { window } = dom, grid = window.document.getElementById('grid');
    window.HTMLElement.prototype.createDiv = function(options = {}) {
        const element = window.document.createElement('div');
        element.className = options.cls || '';
        for (const [key, value] of Object.entries(options.attr || {})) element.setAttribute(key, value);
        this.append(element); return element;
    };
    grid.getBoundingClientRect = () => ({ left: 30, top: -500 });
    const captures = [];
    grid.setPointerCapture = id => captures.push(['capture', id]);
    grid.releasePointerCapture = id => captures.push(['release', id]);
    const View = vm.runInNewContext(source.slice(source.indexOf('class CardGalleryView'), source.indexOf('module.exports')) + '\nCardGalleryView;', {
        import_obsidian: { ItemView: class {} }, ...selection
    });
    const view = new View(null, {});
    let updates = 0;
    view.setGallerySelection = keys => { view.selectedGalleryCardKeys = new Set(keys); updates++; };
    const cards = [...grid.children];
    const descriptors = ['a', 'b'];
    cards.forEach((card, index) => {
        card.getBoundingClientRect = () => ({ left: 30 + index * 120, top: 0, right: 130 + index * 120, bottom: 100, width: 100, height: 100 });
        view.renderedGalleryCards.set(descriptors[index], card);
    });
    view.attachGalleryGridInteractions(grid);
    const pointer = (type, x, y, options = {}) => {
        const { target = grid, pointerId = 1, ...init } = options;
        const event = new window.MouseEvent(type, { button: 0, bubbles: true, cancelable: true, clientX: x, clientY: y, ...init });
        Object.defineProperty(event, 'pointerId', { value: pointerId });
        target.dispatchEvent(event); return event;
    };
    return { view, grid, cards, captures, pointer, updates: () => updates };
}

test('ordinary background drag draws a marquee and selects cards in a scrolled gallery', t => {
    const { view, grid, pointer, captures } = fixture(t);
    view.selectedGalleryCardKeys.add('old');
    assert.equal(pointer('pointerdown', 31, 1).defaultPrevented, true);
    pointer('pointermove', 249, 99);
    const marquee = grid.querySelector('.tagstudio-gallery-selection-marquee');
    assert.equal(marquee.style.left, '1px');
    assert.equal(marquee.style.top, '501px');
    assert.equal(marquee.style.width, '218px');
    pointer('pointerup', 249, 99);
    assert.deepEqual([...view.selectedGalleryCardKeys], ['a', 'b']);
    assert.deepEqual(captures, [['capture', 1], ['release', 1]]);
    assert.equal(grid.querySelector('.tagstudio-gallery-selection-overlay'), null);
});

test('Shift+drag still starts on cards and toggles selection in either direction', t => {
    const { view, cards, pointer } = fixture(t);
    view.selectedGalleryCardKeys = new Set(['a', 'elsewhere']);
    pointer('pointerdown', 249, 99, { shiftKey: true, target: cards[1] });
    pointer('pointermove', 31, 1, { shiftKey: true });
    pointer('pointerup', 31, 1, { shiftKey: true });
    assert.deepEqual([...view.selectedGalleryCardKeys], ['elsewhere', 'b']);
});

test('card clicks, media controls, right clicks and other modifiers retain their interactions', t => {
    const { view, grid, cards, pointer, captures } = fixture(t);
    for (const options of [{ target: cards[0] }, { target: grid.querySelector('video') },
        { button: 2 }, { altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
        assert.equal(pointer('pointerdown', 31, 1, options).defaultPrevented, false);
        assert.equal(view._galleryMarquee, null);
    }
    assert.deepEqual(captures, []);
});

test('tiny movements, cancellation and unrelated pointers do not alter selection', t => {
    const { view, grid, pointer, updates } = fixture(t);
    view.selectedGalleryCardKeys.add('keep');
    pointer('pointerdown', 31, 1);
    pointer('pointermove', 33, 3);
    pointer('pointerup', 33, 3);
    assert.equal(updates(), 0);
    pointer('pointerdown', 31, 1);
    pointer('pointermove', 249, 99, { pointerId: 2 });
    pointer('pointerup', 249, 99, { pointerId: 2 });
    assert.equal(view._galleryMarquee.moved, false);
    pointer('pointermove', 249, 99);
    pointer('pointercancel', 249, 99);
    assert.equal(updates(), 0);
    assert.deepEqual([...view.selectedGalleryCardKeys], ['keep']);
    assert.equal(grid.querySelector('.tagstudio-gallery-selection-overlay'), null);
});

test('dragging across empty background clears selection, while Shift preserves it', t => {
    const { view, pointer } = fixture(t);
    view.selectedGalleryCardKeys.add('keep');
    pointer('pointerdown', 400, 150, { shiftKey: true });
    pointer('pointermove', 500, 200, { shiftKey: true });
    pointer('pointerup', 500, 200, { shiftKey: true });
    assert.deepEqual([...view.selectedGalleryCardKeys], ['keep']);
    pointer('pointerdown', 400, 150);
    pointer('pointermove', 500, 200);
    pointer('pointerup', 500, 200);
    assert.equal(view.selectedGalleryCardKeys.size, 0);
});

test('virtualized marquee uses full catalog geometry rather than only mounted cards', t => {
    const { view, grid, pointer } = fixture(t);
    const records = [{ key: 'unmounted', order: 0, rect: { x: 0, y: 500, width: 100, height: 100 } },
        { key: 'mounted', order: 1, rect: { x: 120, y: 500, width: 100, height: 100 } }];
    const virtual = Object.create(GalleryVirtualizer.prototype);
    virtual.index = new GalleryIntervalIndex(records);
    view._virtualGallery = virtual;
    view.renderedGalleryCards.clear();
    pointer('pointerdown', 31, 1);
    pointer('pointermove', 249, 99);
    pointer('pointerup', 249, 99);
    assert.deepEqual([...view.selectedGalleryCardKeys], ['unmounted', 'mounted']);
    assert.equal(grid.querySelector('.tagstudio-gallery-selection-overlay'), null);
});
