const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const bundle = require('esbuild').buildSync({ entryPoints: [require.resolve('../src/graph/render/GraphRenderEngine.js')], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text;
const originalLoad = Module._load;
Module._load = function(name, ...args) {
  if (name === 'obsidian') return new Proxy({}, { get: () => class {} });
  return originalLoad.call(this, name, ...args);
};
const compiled = new Module(__filename + '.renderer', module);
compiled.filename = __filename + '.renderer'; compiled.paths = module.paths;
compiled._compile(bundle, compiled.filename);
Module._load = originalLoad;
const { GraphRenderEngine } = compiled.exports;

test('full tag labels wrap into a centered readable block at every zoom without ellipses', () => {
  for (const scale of [0.05, 0.5, 1, 2]) {
    const drawn = [];
    const ctx = new Proxy({
      font: '12px sans-serif',
      measureText(text) { return { width: [...text].length * Number(this.font.match(/([\d.]+)px/)[1]) * 0.5 }; },
      fillText(text, x, y) { drawn.push({ text, x, y, color: this.fillStyle, baseline: this.textBaseline }); }
    }, { get: (target, key) => key in target ? target[key] : () => {} });
    const renderer = Object.assign(Object.create(GraphRenderEngine.prototype), { ctx, config: {}, transform: { scale } });
    const node = { name: 'A very long tag name that cannot fit completely', x: 50, y: 75, radius: 6, hasPreset: true };
    const radius = renderer.getDrawRadius(node);
    renderer._drawInsideNodeLabel(node, radius, 1);
    assert.ok(drawn.length > 1);
    assert.equal(drawn.map(label => label.text).join(' '), node.name);
    assert.equal((drawn[0].y + drawn.at(-1).y) / 2, node.y);
    for (const label of drawn) {
      assert.equal(label.x, node.x);
      assert.equal(label.color, '#ffffff');
      assert.equal(label.baseline, 'middle');
      const fontSize = Number(ctx.font.match(/([\d.]+)px/)[1]);
      assert.equal(fontSize * scale, 12);
      assert.ok(ctx.measureText(label.text).width <= Math.max(radius * 1.6, fontSize * 6));
    }
    drawn.length = 0;
    renderer._drawInsideNodeLabel({ ...node, name: 'Tag' }, radius, 1);
    assert.equal(drawn[0].y, node.y);
    drawn.length = 0;
    const manyWords = Array(50).fill('word').join(' ');
    renderer._drawInsideNodeLabel({ ...node, name: manyWords }, radius, 1);
    assert.ok(drawn.length > 3);
    assert.equal(drawn.map(label => label.text).join(' '), manyWords);
    drawn.length = 0;
    const identifier = 'ExtremelyLongUnbrokenTagName';
    renderer._drawInsideNodeLabel({ ...node, name: identifier }, radius, 1);
    assert.ok(drawn.length > 1);
    assert.equal(drawn.map(label => label.text).join(''), identifier);
    assert.equal(renderer.getDrawRadius({ _isEntry: true, radius: 8 }), Math.max(8, 8 / scale));
  }
});

test('large saved appearance settings do not keep giant nodes on screen when zoomed out', () => {
  const renderer = Object.assign(Object.create(GraphRenderEngine.prototype), {
    config: { nodeSize: 8, nodeTextSize: 2.1, minScreenNodeRadius: 8 }, transform: { scale: 1 }
  });
  const node = { radius: 6 };
  assert.equal(renderer.getDrawRadius(node), 48);
  renderer.transform.scale = 0.1;
  assert.equal(renderer.getDrawRadius(node) * 0.1, 8);
  renderer.transform.scale = 0.01;
  assert.equal(renderer.getDrawRadius(node) * 0.01, 8);
  renderer.config.nodeTextSize = 100;
  assert.equal(renderer.getDrawRadius(node) * 0.01, 8);
});
