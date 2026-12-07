const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createCanvasTypographyReader } = require('../plugin/canvas-emacs-typography');
const { validateTypography } = require('../browser/protocol.cjs');

test('typography reader resolves all heading levels independently and follows CSS changes', () => {
  const dom = new JSDOM('<body></body>'), reader = createCanvasTypographyReader();
  let body = 12;
  const ratios = [1.9, 1.7, 1.1, 1.55, 1.1, 1.05];
  // JSDOM does not implement CSS variable/calc layout; the live Obsidian
  // check verifies computed CSS pixels, while this checks transport/lifetime.
  dom.window.getComputedStyle = element => ({ fontSize: `${element.tagName === 'P' ? body : body * ratios[Number(element.tagName.slice(1)) - 1]}px` });
  try {
    const first = reader.read(dom.window.document);
    assert.equal(first.bodyPx, 12);
    assert.deepEqual(first.headingPx, ratios.map(ratio => ratio * 12));
    body = 18;
    assert.equal(reader.read(dom.window.document).bodyPx, 18);
    assert.equal(dom.window.document.querySelectorAll('.canvas-emacs-typography-probe').length, 1);
    assert.equal(first.headingPx[3] / first.bodyPx, 1.55);
    reader.dispose();
    assert.equal(dom.window.document.querySelector('.canvas-emacs-typography-probe'), null);
  } finally { reader.dispose(); dom.window.close(); }
});

test('typography transport validates bounded complete body and heading sizes', () => {
  const value = { bodyPx: 12, headingPx: [22.8, 20.4, 13.2, 18.6, 13.2, 12.6] };
  assert.deepEqual(validateTypography(value), value);
  for (const bad of [null, { ...value, bodyPx: Infinity }, { ...value, headingPx: [20] }, { ...value, headingPx: [1, 2, 3, 4, 5, 6] }])
    assert.throws(() => validateTypography(bad), /Invalid Canvas typography/);
});
