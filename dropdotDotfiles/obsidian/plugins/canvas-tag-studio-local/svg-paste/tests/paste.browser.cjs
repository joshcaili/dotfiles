const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const esbuild = require('esbuild');
const { build } = require('../build.cjs');
const { withBrowser } = require('../../tests/helpers/gallery-browser.cjs');

const vector = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><title>図</title><rect width="8" height="8"/></svg>';

async function setup(evaluate) {
    const host = esbuild.buildSync({
        stdin: {
            contents: `export * from '@codemirror/state';
                       export * from '@codemirror/view';
                       export { history, isolateHistory, undo } from '@codemirror/commands';`,
            resolveDir: path.join(__dirname, '..')
        },
        bundle: true, write: false, format: 'iife', globalName: 'CM'
    }).outputFiles[0].text;
    await evaluate(`${host}\n;void 0`);
    await evaluate(`
        const notes = { path: 'folder/Note.md', extension: 'md' };
        const canvases = { path: 'boards/Board.canvas', extension: 'canvas' };
        const info = CM.StateField.define({ create: () => ({file: notes}), update: value => value });
        const files = new Map();
        const requests = [];
        const notices = [];
        const leaves = [];
        let gate = Promise.resolve();
        let resume;
        let wrongLink = null;
        let fail = false;
        window.holdWrite = () => { gate = new Promise(resolve => { resume = resolve; }); };
        const app = {
            workspace: { getLeavesOfType: type => type === 'canvas' ? leaves : [] },
            fileManager: {
                async getAvailablePathForAttachment(name, source) {
                    requests.push(source);
                    const folder = source.split('/').slice(0, -1).join('/') + '/assets/';
                    let path = folder + name;
                    for (let suffix = 1; files.has(path); suffix++) path = folder + 'image ' + suffix + '.svg';
                    return path;
                }
            },
            vault: {
                async createBinary(path, bytes) {
                    await gate;
                    if (fail || files.has(path)) throw Error('write refused');
                    files.set(path, new TextDecoder().decode(bytes));
                    return {path, name: path.split('/').pop()};
                }
            },
            metadataCache: {
                fileToLinktext: file => file.name,
                getFirstLinkpathDest: () => wrongLink
            }
        };
        const obsidian = {
            Plugin: class {
                constructor() { this.app = app; }
                registerEditorExtension(extension) { this.extension = extension; }
            },
            Notice: class { constructor(message) { notices.push(message); } },
            editorInfoField: info
        };
        const module = { exports: {} };
        const require = name => name === 'obsidian' ? obsidian : CM;
        new Function('require', 'module', ${JSON.stringify(build(false).outputFiles[0].text)})(require, module);
        const plugin = new module.exports();
        plugin.onload();
        let view;

        window.editor = (surface, doc = '', anchor = 0, head = anchor) => {
            view?.destroy();
            document.body.replaceChildren();
            files.clear(); requests.length = 0; notices.length = 0; leaves.length = 0;
            fail = false; wrongLink = null;
            const container = document.body.appendChild(document.createElement('div'));
            let parent = container.appendChild(document.createElement('div'));
            if (surface === 'canvas') {
                parent.className = 'canvas-node-content';
                leaves.push({view: {file: canvases, contentEl: container}});
                parent = parent.appendChild(document.createElement('iframe')).contentDocument.body;
            }
            view = new CM.EditorView({parent, state: CM.EditorState.create({
                doc, selection: {anchor, head},
                extensions: [plugin.extension, CM.history(), surface === 'note' ? info : []]
            })});
            view.focus();
        };
        window.paste = (text, options = {}) => {
            const { ClipboardEvent, DataTransfer, File } = view.contentDOM.ownerDocument.defaultView;
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', text);
            if (options.file) clipboardData.items.add(new File(['file'], 'image.svg', {type: 'image/svg+xml'}));
            const event = new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true});
            if (options.prevented) event.preventDefault();
            view.contentDOM.dispatchEvent(event);
        };
        window.settle = async () => { resume?.(); resume = undefined; await new Promise(resolve => setTimeout(resolve, 0)); };
        window.snapshot = () => ({
            doc: view.state.doc.toString(), files: Object.fromEntries(files),
            requests: [...requests], notices: [...notices], cursor: view.state.selection.main.head
        });
    `);
}

test('SVG paste in CodeMirror', async t => {
    await withBrowser(async ({ evaluate }) => {
        await setup(evaluate);
        const svg = JSON.stringify(vector);
        const run = async code => evaluate(`(async () => { ${code}; await settle(); return snapshot(); })()`);

        await t.test('saves exact UTF-8 SVG, replaces a note selection, and renders an image', async () => {
            const result = await run(`editor('note', 'A old B', 2, 5); paste(${svg})`);
            assert.deepEqual(result, {
                doc: 'A ![[image.svg]] B', files: {'folder/assets/image.svg': vector},
                requests: ['folder/Note.md'], notices: [], cursor: 16
            });
            assert.equal(await evaluate(`(async () => {
                const url = URL.createObjectURL(new Blob([files.values().next().value], {type: 'image/svg+xml'}));
                try { const image = new Image(); image.src = url; await image.decode(); return image.naturalWidth; }
                finally { URL.revokeObjectURL(url); }
            })()`), 8);
            assert.equal((await run('CM.undo(view)')).doc, 'A old B');
        });

        await t.test('uses the owning Canvas and normalizes missing namespaces and encoding', async () => {
            const bare = '<?xml version="1.0" encoding="UTF-16"?>\n<!-- vector -->\n<svg viewBox="0 0 8 8"><rect width="8" height="8"/></svg>';
            const result = await run(`editor('canvas'); paste(${JSON.stringify(bare)})`);
            assert.equal(result.doc, '![[image.svg]]');
            assert.deepEqual(result.requests, ['boards/Board.canvas']);
            assert.equal(result.files['boards/assets/image.svg'], bare.replace('UTF-16', 'UTF-8')
                .replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'));
        });

        await t.test('leaves ordinary text, fenced examples, malformed XML and other editors to native paste', async () => {
            for (const text of ['ordinary text', '```svg\n<svg/>\n```', '<svg><path></svg>', '<svg/><svg/>', '<div><svg/></div>']) {
                const result = await run(`editor('note'); paste(${JSON.stringify(text)})`);
                assert.equal(result.doc, text);
                assert.deepEqual(result.files, {});
            }
            assert.equal((await run(`editor('unrelated'); paste(${svg})`)).doc, vector);
            for (const option of ['file', 'prevented']) {
                const result = await run(`editor('note'); paste(${svg}, {${option}: true})`);
                assert.deepEqual(result.files, {});
            }
        });

        await t.test('serializes rapid pastes and disambiguates link destinations', async () => {
            const result = await run(`editor('note', 'old', 0, 3); holdWrite(); paste(${svg}); paste(${svg})`);
            assert.equal(result.doc, '![[image.svg]]![[image 1.svg]]');
            assert.equal(Object.keys(result.files).length, 2);
            const ambiguous = await run(`editor('note'); wrongLink = {path: 'other/image.svg'}; paste(${svg})`);
            assert.equal(ambiguous.doc, '![[folder/assets/image.svg]]');
        });

        await t.test('keeps the insertion range in the originating editor through unrelated changes', async () => {
            const result = await run(`editor('note', 'one two', 4, 7); holdWrite(); paste(${svg});
                view.dispatch({changes: {from: 0, insert: 'new '}, selection: {anchor: 1}})`);
            assert.equal(result.doc, 'new one ![[image.svg]]');
            assert.equal(result.cursor, 1);
        });

        await t.test('reports where the SVG was saved when the editor closes or the target is overwritten', async () => {
            for (const change of ["view.dispatch({changes: {from: 0, to: 3, insert: 'new'}})", 'view.destroy()']) {
                const result = await run(`editor('note', 'old', 0, 3); holdWrite(); paste(${svg}); ${change}`);
                assert.equal(result.files['folder/assets/image.svg'], vector);
                assert.match(result.notices[0], /folder\/assets\/image\.svg/);
                assert.doesNotMatch(result.doc, /!\[\[/);
            }
        });

        await t.test('leaves the selection and text intact on write failure and accepts another paste', async () => {
            const result = await run(`editor('note', 'old', 0, 3); fail = true; paste(${svg})`);
            assert.equal(result.doc, 'old');
            assert.match(result.notices[0], /Could not save SVG/);
            assert.equal((await run(`fail = false; paste(${svg})`)).doc, '![[image.svg]]');
        });
    });
});
