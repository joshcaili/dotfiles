const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

test('Canvas Emacs source and runtime registration stay outside Canvas Filter', () => {
    assert.equal(fs.existsSync(path.join(root, 'emacs-canvas')), false);
    for (const name of ['canvas-emacs.js', 'canvas-emacs-create.js', 'canvas-emacs-sync.js', 'canvas-emacs-typography.js', 'canvas-emacs-viewer.js']) {
        assert.equal(fs.existsSync(path.join(root, 'src/plugin', name)), false, name);
    }
    for (const name of ['src/main.js', 'main.js']) {
        const source = fs.readFileSync(path.join(root, name), 'utf8');
        assert.doesNotMatch(source, /registerCanvas(?:Native|Browser)?Emacs\s*\(/, name);
        assert.doesNotMatch(source, /require\(["'][^"']*emacs-canvas\//, name);
    }
});
