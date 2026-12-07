const assert = require('node:assert/strict');
const fs = require('node:fs');

async function loadObsidian(evaluate) {
    const file = process.env.OBSIDIAN_ASAR || '/Applications/Obsidian.app/Contents/Resources/obsidian.asar';
    const archive = fs.readFileSync(file);
    const table = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)));
    const base = 8 + archive.readUInt32LE(4);
    const read = name => {
        const entry = name.split('/').reduce((folder, part) => folder.files[part], table);
        const start = base + Number(entry.offset);
        assert.ok(entry.size && Number.isFinite(start), `Missing archive entry: ${name}`);
        return archive.subarray(start, start + entry.size).toString();
    };
    // Load the renderer dependencies listed by Obsidian. Use a blank page and
    // stop app.js before its desktop bootstrap so no app or vault opens.
    await evaluate(`void Object.defineProperty(window, 'localStorage', {value: {
        getItem: () => null, setItem() {}, removeItem() {}
    }})`);
    for (const [, script] of read('index.html').matchAll(/<script[^>]*src="([^"]+)"/g)) {
        if (script === 'app.js') break;
        await evaluate(read(script) + '\n;void 0');
    }
    const app = read('app.js');
    const classic = app.match(/(\w+)=\w+\.fromClass\(function\(\)\{function \w+\(\w+\)\{var \w+=this;this\.status="",this\.query=null,this\.decorations=/);
    const bootMarker = app.lastIndexOf('"initialization.boot"');
    const vimExtension = classic || app.match(/(\w+)=\w+\.fromClass\(class\{constructor\(\w+\)\{this\.status="";this\.query=null;this\.decorations=/);
    const end = app.lastIndexOf(classic ? '!function(){' : 'async function ', bootMarker);
    assert.ok(vimExtension && bootMarker > end && end > vimExtension.index,
        'The Vim extension or desktop bootstrap has moved in app.js');
    const api = ['EditorState', 'EditorView', 'ViewPlugin', 'WidgetType', 'Decoration',
        'StateField', 'StateEffect', 'RangeSetBuilder', 'Compartment', 'Prec', 'history', 'isolateHistory'];
    const exports = api.map(name => {
        const match = app.match(new RegExp(`\\b${name}:\\(\\)=>(\\w+)`));
        assert.ok(match, `The shipped CodeMirror export has moved: ${name}`);
        return `${name}:${match[1]}`;
    });
    const close = classic ? '})();})();' : '})();';
    await evaluate(app.slice(0, end) + `;window.Host={${exports},vim:${vimExtension[1]}};${close}`);
    assert.equal(await evaluate('typeof window.CodeMirrorAdapter.Vim.handleKey'), 'function');
}

module.exports = { loadObsidian };
