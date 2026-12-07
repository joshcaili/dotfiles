const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emacsKey } = require('../browser/keys');
test('browser keys preserve Emacs prefixes and printable Shift characters', () => {
  assert.equal(emacsKey({ key: 'x', ctrlKey: true }), 'C-x');
  assert.equal(emacsKey({ key: 's', ctrlKey: true }), 'C-s');
  assert.equal(emacsKey({ key: 'X', shiftKey: true }), 'X');
  assert.equal(emacsKey({ key: 'ArrowLeft', shiftKey: true }), 'S-<left>');
  assert.equal(emacsKey({ key: 'x', altKey: true }), 'M-x');
  assert.equal(emacsKey({ key: ' ', ctrlKey: true }), 'C-SPC');
  assert.equal(emacsKey({ key: 'Control' }), null);
  assert.equal(emacsKey({ key: 'Escape' }), '<escape>', 'Escape must not become a Meta prefix for the next typed key');
  assert.equal(emacsKey({ key: '日' }), '日');
});

const { validateBrowserInput, validateTypography, SerialQueue } = require('../browser/protocol.cjs');
test('browser protocol rejects invalid input and accepts bounded dimensions', () => {
  for (const input of [null, { op: 'eval', code: 'x' }, { op: 'resize', width: -1, height: 400 },
    { op: 'resize', width: 600, height: 400, tableColumns: 1001 }, { op: 'key', key: 'x'.repeat(101) },
    { op: 'text', text: 'x'.repeat(1024 * 1024 + 1) }]) assert.throws(() => validateBrowserInput(input), /Invalid/);
  assert.equal(validateBrowserInput({ op: 'resize', width: 600, height: 400, tableColumns: 80 }).width, 600);
  assert.equal(validateBrowserInput({ op: 'text', text: '日本語' }).text, '日本語');
  assert.throws(() => validateTypography({ bodyPx: 12, headingPx: [24] }), /Invalid/);
  assert.deepEqual(validateTypography({ bodyPx: 12, headingPx: [24, 22, 20, 18, 16, 14] }).headingPx, [24, 22, 20, 18, 16, 14]);
});
test('input queue retains ordering after a rejected operation', async () => {
  const queue = new SerialQueue(), events = [];
  const failed = queue.run(async () => { events.push('first'); throw new Error('failed'); });
  const next = queue.run(() => events.push('second'));
  await assert.rejects(failed, /failed/); await next;
  assert.deepEqual(events, ['first', 'second']);
});
