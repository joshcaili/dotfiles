const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { paintRuns, paintBuffer, paintChrome, sourcePosition } = require('../browser/render.js');
const { validateBrowserInput } = require('../browser/bridge.cjs');

test('browser renderer preserves typography and treats source text as inert text', () => {
  const dom = new JSDOM('<div id="buffer"></div>');
  try {
    const root = dom.window.document.getElementById('buffer');
    paintRuns(root, { point: 1, mark: null, runs: [
      { start: 1, end: 8, text: '<img 🌱>', style: { family: 'Brass Mono Code', size: 195, weight: 'normal' } },
    ] });
    assert.equal(root.querySelector('img'), null);
    assert.equal(root.textContent, '<img 🌱>');
    const run = root.querySelector('[data-source-end]');
    assert.equal(parseFloat(run.style.fontSize), 19.5, 'macOS Emacs uses logical pixels for point-sized fonts');
    assert.equal(run.style.fontWeight, 'normal');
    assert.equal(sourcePosition(run.firstChild, 7), 7, 'UTF-16 surrogate pairs must count as one Emacs character');
    assert.ok(root.querySelector('.caret'));
  } finally { dom.window.close(); }
});

test('browser input accepts bounded point/region updates and excludes native pointer injection', () => {
  assert.deepEqual(validateBrowserInput({ op: 'point', point: 10, mark: 1 }), { op: 'point', point: 10, mark: 1 });
  assert.throws(() => validateBrowserInput({ op: 'point', point: 1, mark: -10 }), /Invalid/);
  assert.throws(() => validateBrowserInput({ op: 'point', point: Number.MAX_SAFE_INTEGER + 1 }), /Invalid/);
  assert.throws(() => validateBrowserInput({ op: 'pointer', kind: 'mouse-1', x: 0, y: 0 }), /Invalid/);
  assert.deepEqual(validateBrowserInput({ op: 'viewport', start: 1, end: 80 }), { op: 'viewport', start: 1, end: 80 });
  assert.throws(() => validateBrowserInput({ op: 'viewport', start: 80, end: 1 }), /Invalid/);
  assert.throws(() => validateBrowserInput({ op: 'resize', width: 600, height: 400, tableColumns: -1 }), /Invalid/);
});

test('browser chrome switches between search, styled completion, and echo messages', () => {
  const dom = new JSDOM('<div id="headerline"></div><div id="modeline"><span id="modeline-left"></span><span id="modeline-right"></span></div><div id="search"></div><div id="minibuffer"><div id="minibuffer-input"></div><div id="minibuffer-count"></div><div id="minibuffer-candidates"></div></div><div id="echo"></div>');
  try {
    const document = dom.window.document;
    const run = (text, style = {}) => ({ start: 0, end: text.length, text, style });
    const state = { evil: 'normal', modeLine: { left: [run('NORMAL node.md')], right: [run('Markdown Modern')] }, messageRuns: [run('Saved')], search: { prompt: 'Failing I-search: absent', success: false }, minibuffer: null };
    paintChrome(document, state);
    assert.equal(document.querySelector('#modeline-left').textContent, 'NORMAL node.md');
    assert.equal(document.querySelector('#modeline-right').textContent, 'Markdown Modern');
    assert.equal(document.querySelector('#search').hidden, false);
    assert.ok(document.querySelector('#search').classList.contains('failing'));
    assert.equal(document.querySelector('#echo').hidden, true);
    state.search = null;
    state.minibuffer = { runs: [{ start: 1, end: 5, text: 'M-x ' }], point: 5, count: [run('1/2')], candidates: [run('beginning-of-buffer', { background: '#abcdef' })] };
    paintChrome(document, state);
    assert.equal(document.querySelector('#search').hidden, true);
    assert.equal(document.querySelector('#minibuffer').hidden, false);
    assert.equal(document.querySelector('#minibuffer-count').textContent, '1/2');
    assert.equal(document.querySelector('#minibuffer-candidates span').style.backgroundColor, 'rgb(171, 205, 239)');
    assert.ok(document.querySelector('#minibuffer-input .caret'));
    state.minibuffer = null;
    paintChrome(document, state);
    assert.equal(document.querySelector('#minibuffer').hidden, true);
    assert.equal(document.querySelector('#echo').hidden, false);
    assert.equal(document.querySelector('#echo').textContent, 'Saved');
  } finally { dom.window.close(); }
});

test('browser surface and cursor follow Emacs palette and Evil shape instead of CSS colors', () => {
  const dom = new JSDOM('<div id="document"></div>');
  try {
    const document = dom.window.document, buffer = document.getElementById('document');
    const state = { point: 1, mark: null, evil: 'insert', cursor: { type: 'bar', color: '#f09000', width: 3 }, palette: { default: { background: '#251530', color: '#eeddff' }, region: { background: '#554477', color: '#ffffff' } }, runs: [{ start: 1, end: 3, text: 'ab', style: { background: '#251530' } }] };
    paintRuns(buffer, state); paintChrome(document, state);
    assert.equal(document.body.style.backgroundColor, 'rgb(37, 21, 48)');
    assert.equal(document.body.style.color, 'rgb(238, 221, 255)');
    assert.equal(document.documentElement.style.getPropertyValue('--region-background'), '#554477');
    assert.equal(buffer.querySelector('.caret').style.getPropertyValue('--caret-color'), '#f09000');
    assert.equal(buffer.querySelector('.caret').style.getPropertyValue('--caret-width'), '3px');
    assert.equal(buffer.querySelector('.caret').dataset.cursorType, 'bar');
    state.cursor.type = 'box';
    paintRuns(buffer, state);
    assert.ok(buffer.querySelector('.caret').classList.contains('box'));
    assert.equal(buffer.querySelector('.caret').textContent, 'a');
    assert.equal(buffer.querySelector('.caret').style.color, 'rgb(37, 21, 48)');
    state.cursor.type = 'none';
    paintRuns(buffer, state);
    assert.equal(buffer.querySelector('.caret').hidden, true);
    state.cursor.type = 'bar'; state.runs = [];
    paintRuns(buffer, state);
    assert.equal(buffer.querySelector('.caret').hidden, false, 'An empty Canvas node still needs an insert cursor');
  } finally { dom.window.close(); }
});

test('relative gutter and blank-line highlighting keep one source row and one cursor', () => {
  const dom = new JSDOM('<div id="document"></div>');
  try {
    const root = dom.window.document.getElementById('document');
    paintBuffer(root, { point: 7, mark: null, cursor: { type: 'bar', color: '#111111' }, palette: {}, lines: [
      { start: 1, end: 6, number: 1, label: 1, current: false, highlight: null },
      { start: 7, end: 7, number: 2, label: 2, current: true, highlight: { background: '#abcabc' } },
      { start: 8, end: 12, number: 3, label: 1, current: false, highlight: null },
    ], runs: [
      { start: 1, end: 7, text: 'first\n' }, { start: 7, end: 8, text: '\n' }, { start: 8, end: 12, text: 'last' },
    ] });
    assert.equal(root.querySelectorAll('.buffer-line').length, 3);
    assert.deepEqual([...root.querySelectorAll('.line-number')].map(n => n.textContent), ['1', '2', '1']);
    assert.equal(root.querySelector('[data-line-number="2"]').style.backgroundColor, 'rgb(171, 202, 188)');
    assert.equal(root.querySelectorAll('.caret').length, 1);
    assert.equal(root.querySelector('[data-line-number="1"] .buffer-line-text').textContent, 'first');
  } finally { dom.window.close(); }
});

test('table display source mapping preserves positions across padded and multiline replacements', () => {
  const dom = new JSDOM('<div id="buffer"></div>');
  try {
    const root = dom.window.document.getElementById('buffer');
    paintRuns(root, { point: 22, mark: null, runs: [{ start: 20, end: 26, text: ' A 🌱 ', sourceMap: [20, 21, 22, 22, 25], cursor: true, overlayKind: 'table-edit-multiline' }] });
    const node = root.querySelector('[data-source-map]').firstChild;
    assert.equal(sourcePosition(node, 4), 22);
    assert.equal(sourcePosition(node, 6), 25);
    assert.equal(root.querySelectorAll('.caret').length, 1);
  } finally { dom.window.close(); }
});

test('real image objects are inert images and repeated source references stay separate', () => {
  const dom = new JSDOM('<div id="buffer"></div>');
  try {
    const root = dom.window.document.getElementById('buffer');
    const snapshot = { point: null, mark: null, runs: [
      { start: 1, end: 10, text: '', image: { src: '/api/image?asset=known', width: 90, maxWidth: 600 } },
      { start: 20, end: 30, text: '', image: { src: '/api/image?asset=known', width: 180, maxWidth: 600 } },
    ] };
    paintRuns(root, snapshot);
    const images = [...root.querySelectorAll('img')];
    assert.equal(images.length, 2);
    assert.equal(images[0].style.width, '90px');
    assert.equal(images[1].style.width, '180px');
    paintRuns(root, snapshot);
    assert.equal(root.querySelectorAll('img')[0], images[0], 'Cursor movement should not restart image loading');
    assert.equal(root.querySelectorAll('img')[1], images[1]);
  } finally { dom.window.close(); }
});

test('inline raised display text keeps Markdown footnotes above the baseline', () => {
  const dom = new JSDOM('<div id="buffer"></div>');
  try {
    const root = dom.window.document.getElementById('buffer');
    paintRuns(root, { point: null, mark: null, runs: [{ start: 1, end: 4, text: '1', style: { raise: 0.3 } }] });
    assert.equal(root.firstElementChild.style.verticalAlign, '0.3em');
  } finally { dom.window.close(); }
});
