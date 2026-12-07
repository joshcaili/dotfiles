const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Exercise the authored controller without loading Obsidian's runtime.
const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const start = source.indexOf('class FlashController {');
const end = source.indexOf('class FlashLabelWidget ', start);
const context = vm.createContext({
    FlashMatchDetector: class {},
    console: { warn() {} }
});
const Controller = vm.runInContext(source.slice(start, end) + '\nFlashController;', context);

function fixture() {
    const timers = [];
    const observers = [];
    function element() {
        const listeners = new Map();
        return {
            listeners, isConnected: true,
            classList: { add() {}, remove() {} },
            contains(node) { return node === this || node === this.input; },
            addEventListener(type, handler) { listeners.set(type, handler); },
            removeEventListener(type, handler) {
                if (listeners.get(type) === handler) listeners.delete(type);
            }
        };
    }
    const doc = element();
    doc.body = element();
    doc.defaultView = {
        setTimeout(fn) { timers.push(fn); },
        MutationObserver: class {
            constructor(fn) { this.fn = fn; this.disconnected = false; observers.push(this); }
            observe() {}
            disconnect() { this.disconnected = true; }
        }
    };
    const dom = element();
    dom.ownerDocument = doc;
    dom.input = {};
    doc.activeElement = dom.input;
    const host = element();
    const plugin = { isLinkHintActive: true };
    const controller = new Controller(plugin, { contentEl: host }, { dom }, {}, null,
        () => {}, () => { plugin.isLinkHintActive = false; });
    controller.createSearchPanel = () => {};
    controller.activate();
    controller.searchString = 'unfinished search';
    function event(target, key = 's', extra = {}) {
        return { target, key, shiftKey: false, prevented: false,
            preventDefault() { this.prevented = true; },
            stopPropagation() {}, stopImmediatePropagation() {}, ...extra };
    }
    function assertReleased() {
        assert.equal(controller.isActive, false);
        assert.equal(controller.isDeactivating, false);
        assert.equal(plugin.isLinkHintActive, false);
        assert.equal(controller.searchString, '');
        assert.equal(doc.listeners.size, 0);
        assert.equal(dom.listeners.size, 0);
        assert.equal(host.listeners.size, 0);
        assert.ok(observers.every(o => o.disconnected));
    }
    return { controller, dom, doc, timers, observers, event, assertReleased };
}

test('cleanup releases the session even when the destroyed editor throws on refresh', () => {
    const f = fixture();
    f.controller.onDecorationUpdate = () => { throw Error('Editor destroyed'); };
    f.controller.deactivate();
    f.assertReleased();
});

test('removing a Canvas editor cancels without any focusout event', () => {
    const f = fixture();
    f.dom.isConnected = false;
    f.observers[0].fn();
    f.assertReleased();
});

test('a new Canvas card receives its Vim activation key instead of extending the old search', () => {
    const f = fixture();
    const event = f.event({});
    f.doc.listeners.get('keydown')(event);
    assert.equal(event.prevented, false);
    f.assertReleased();
});

test('focus movement within the editor keeps Flash; leaving cancels it', () => {
    const f = fixture();
    f.dom.listeners.get('focusout')();
    f.timers.shift()();
    assert.equal(f.controller.isActive, true);
    f.dom.listeners.get('focusout')();
    f.doc.activeElement = f.doc.body;
    f.timers.shift()();
    f.assertReleased();
});

test('outside pointerdown cancels before Canvas removes the card editor', () => {
    const f = fixture();
    f.doc.listeners.get('pointerdown')(f.event(f.doc.body));
    f.assertReleased();
});

test('Ctrl+[ still cancels and consumes the event', () => {
    const f = fixture();
    const event = f.event(f.dom.input, '[', { ctrlKey: true, code: 'BracketLeft' });
    f.doc.listeners.get('keydown')(event);
    assert.equal(event.prevented, true);
    f.assertReleased();
});
