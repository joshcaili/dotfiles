const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../build.cjs');
const { withBrowser } = require('./browser.cjs');
const { loadObsidian } = require('./obsidian.cjs');

const flashEntry = process.env.FLASH_TEST_ENTRY || path.resolve(__dirname, '../../../flashnvim/main.js');

async function bootstrap(evaluate) {
    await loadObsidian(evaluate);
    await evaluate(`
        window.editors = new Set();
        window.browserErrors = [];
        console.error = (...parts) => browserErrors.push(parts.map(part => part?.stack || String(part)).join(' '));
        window.notices = [];
        window.layoutCallbacks = [];
        window.obsidian = {
            Plugin: class {
                constructor() {
                    this.app = {workspace: {onLayoutReady: callback => layoutCallbacks.push(callback)}};
                }
                registerEditorExtension(extension) {
                    this.extension = extension;
                    for (const view of editors) view.dispatch({effects: view.surround.reconfigure(extension)});
                }
                unload() {
                    this.onunload();
                    for (const view of editors) view.dispatch({effects: view.surround.reconfigure([])});
                }
            },
            Notice: class { constructor(message) { notices.push(message); } },
            PluginSettingTab: class {}
        };
        window.readPlugin = source => {
            const module = {exports: {}};
            const require = name => {
                if (name === 'obsidian') return obsidian;
                if (name.startsWith('@codemirror/')) return Host;
                throw Error('Unexpected runtime module: ' + name);
            };
            new Function('require', 'module', source)(require, module);
            return module.exports;
        };
        window.enable = () => { window.plugin = new Surround(); plugin.onload(); };
        window.destroy = view => { editors.delete(view); view.destroy(); };
        window.add = (doc, anchor = 0, surface = 'markdown') => {
            browserErrors.length = 0;
            const parent = document.body.appendChild(document.createElement('div'));
            parent.className = surface === 'canvas' ? 'canvas-node-content' : 'markdown-source-view';
            const surround = new Host.Compartment();
            const view = new Host.EditorView({
                parent,
                state: Host.EditorState.create({
                    doc, selection: {anchor}, extensions: [
                        Host.Prec.highest(Host.vim), Host.history(), surround.of(plugin.extension || [])
                    ]
                })
            });
            view.surround = surround;
            if (!view.cm) throw Error('Vim adapter failed to initialize: ' + browserErrors.join(' | '));
            editors.add(view);
            view.focus();
            return view;
        };
        window.reset = (doc, anchor, surface) => {
            for (const view of editors) destroy(view);
            window.editor = add(doc, anchor, surface);
        };
        window.snapshot = (view = editor) => {
            if (!view?.cm) throw Error('Vim adapter missing after initialization: ' + browserErrors.join(' | '));
            return {
                doc: view.state.doc.toString(),
                cursor: view.state.selection.main.head,
                visual: view.cm.state.vim.visualMode,
                insert: view.cm.state.vim.insertMode
            };
        };
    `);
    const bundle = build(false).outputFiles[0].text;
    await evaluate(`window.Surround = readPlugin(${JSON.stringify(bundle)}); enable();`);
}

function keyOptions(key) {
    if (key === '\u0003') return { key: 'r', modifiers: 2, windowsVirtualKeyCode: 82 };
    if (key === '\u0016') return { key: 'v', modifiers: 2, windowsVirtualKeyCode: 86 };
    if (key === '\u001b') return { key: 'Escape', windowsVirtualKeyCode: 27 };
    return { key, text: key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
}

async function sequence(send, keys) {
    for (const key of keys) {
        const options = keyOptions(key);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...options });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...options });
    }
}

test('surround works through the shipped Vim engine and adapter', async t => {
    await withBrowser(async ({ evaluate, send }) => {
        await bootstrap(evaluate);
        const keys = value => sequence(send, value);
        const doc = () => evaluate('snapshot().doc');
        const reset = (value, anchor = 0, surface = 'markdown') =>
            evaluate(`reset(${JSON.stringify(value)}, ${anchor}, ${JSON.stringify(surface)})`);
        const expectNormal = async (value, cursor) => assert.deepEqual(await evaluate('snapshot()'),
            { doc: value, cursor, visual: false, insert: false });

        await t.test('native operators, counted motions and counted text objects', async () => {
            await reset('alpha beta gamma', 2);
            await evaluate(`CodeMirrorAdapter.Vim.getRegisterController().getRegister('"').setText('keep me')`);
            await keys('ysiw)');
            await expectNormal('(alpha) beta gamma', 1);
            assert.equal(await evaluate(`CodeMirrorAdapter.Vim.getRegisterController().getRegister('"').toString()`), 'keep me');
            await keys('.');
            assert.equal(await doc(), '(alpha) beta gamma');
            await keys('u');
            assert.equal(await doc(), 'alpha beta gamma');
            await keys('\u0003');
            assert.equal(await doc(), '(alpha) beta gamma');

            await reset('alpha beta gamma');
            await keys('ys2w"');
            await expectNormal('"alpha beta "gamma', 1);

            await reset('alpha beta gamma');
            await keys('2ysw"');
            await expectNormal('"alpha beta "gamma', 1);

            await reset('alpha beta gamma');
            await keys('ys3iw]');
            await expectNormal('[alpha beta] gamma', 1);

            await reset('  alpha\n\tbeta\ngamma', 2);
            await keys('ysj}');
            await expectNormal('  {\n  alpha\n\tbeta\n  }\ngamma', 4);

            await reset('alpha beta');
            await keys('yss)');
            assert.equal(await doc(), 'alpha beta');
            await keys('0');
            await keys('yiw');
            assert.equal(await evaluate(`CodeMirrorAdapter.Vim.getRegisterController().getRegister('"').toString()`), 'alpha');
            await keys('dw');
            await expectNormal('beta', 0);
            await keys('cw');
            assert.equal(await evaluate('snapshot().insert'), true);

            await reset('alpha');
            await keys('sZ\u001b');
            await expectNormal('Zlpha', 0);
        });

        await t.test('counted delete and change keep native registers and undo groups', async () => {
            await reset('(outer (word)) tail', 9, 'canvas');
            await evaluate(`CodeMirrorAdapter.Vim.getRegisterController().getRegister('"').setText('untouched')`);
            await keys('2ds)');
            await expectNormal('outer (word) tail', 0);
            await keys('u');
            assert.equal(await doc(), '(outer (word)) tail');
            await keys('\u0003');
            assert.equal(await doc(), 'outer (word) tail');

            await reset('(outer (word)) tail', 9);
            await keys('3ds)');
            assert.equal(await doc(), '(outer (word)) tail');
            await keys('3cs)x');
            assert.equal(await doc(), '(outer (word)) tail');
            await keys('2cs)[');
            await expectNormal('[ outer (word) ] tail', 2);
            assert.equal(await evaluate(`CodeMirrorAdapter.Vim.getRegisterController().getRegister('"').toString()`), 'untouched');

            await reset('( \tword\t )', 4);
            await keys('cs(]');
            await expectNormal('[word]', 1);
            await keys('ds]');
            await expectNormal('word', 0);
            await keys('u');
            assert.equal(await doc(), '[word]');
            await keys('u');
            assert.equal(await doc(), '( \tword\t )');
            await keys('\u0003\u0003');
            assert.equal(await doc(), 'word');

            await reset('()', 0);
            await keys('cs)🔸');
            await expectNormal('🔸🔸', 2);
        });

        await t.test('delete and change seek forward only when outside a requested pair', async () => {
            await reset('(old) go ( \tword\t ) later', 6);
            await keys('ds(');
            await expectNormal('(old) go word later', 9);
            await keys('u');
            assert.equal(await doc(), '(old) go ( \tword\t ) later');
            await keys('\u0003');
            assert.equal(await doc(), '(old) go word later');

            await reset('go (first) (second)', 0, 'canvas');
            await keys('2cs)[');
            await expectNormal('go (first) [ second ]', 13);
            await keys('u');
            assert.equal(await doc(), 'go (first) (second)');

            await reset('(word) (next)', 2);
            await keys('2ds)');
            await expectNormal('(word) (next)', 2);
            await keys('ds)');
            await expectNormal('word (next)', 0);

            await reset('go\n [word]');
            await keys('cs]{');
            await expectNormal('go\n { word }', 6);
            await reset('go "first" "second"\n"other"');
            await keys('2ds"');
            await expectNormal('go "first" second\n"other"', 11);
            await reset('go\n"other"');
            await keys('ds"');
            await expectNormal('go\n"other"', 0);
        });

        await t.test('forward, backward, linewise, blockwise and Unicode visual selections', async () => {
            await reset('one two');
            await keys('vllS"');
            await expectNormal('"one" two', 1);
            await keys('u');
            assert.equal(await doc(), 'one two');
            await keys('\u0003');
            assert.equal(await doc(), '"one" two');

            await reset('one two', 2);
            await keys('vhhS)');
            await expectNormal('(one) two', 1);
            await reset('before\n  one\n\ttwo\nafter', 16, 'canvas');
            await keys('VkS{');
            await expectNormal('before\n  {\n  one\n\ttwo\n  }\nafter', 11);

            await reset('a😄z', 1);
            await keys('vS)');
            await expectNormal('a(😄)z', 2);

            await reset('abcd\nefgh', 1, 'canvas');
            await keys('\u0016jS');
            assert.equal(await evaluate('editor.cm.state.vim.visualBlock'), true);
            assert.equal(await doc(), 'abcd\nefgh');
        });

        await t.test('pending keys cancel on Escape, editor focus change, document change, or destruction', async () => {
            await reset('(alpha)', 2);
            await keys('cs) \u001b');
            await expectNormal('(alpha)', 2);
            await keys('vS\u001b');
            await expectNormal('(alpha)', 2);
            await keys('ysiw\u001b');
            await expectNormal('(alpha)', 2);

            await keys('ysiw');
            await evaluate("void (window.card = add('canvas words', 0, 'canvas'))");
            await keys('ysiw]');
            assert.equal(await evaluate('snapshot(card).doc'), '[canvas] words');
            await evaluate('editor.focus()');
            await keys('"');
            assert.equal(await doc(), '(alpha)');

            await reset('alpha');
            await keys('ysiw');
            await evaluate("editor.dispatch({changes: {from: 5, insert: '!'}})");
            await keys(')');
            assert.equal(await doc(), 'alpha!');

            await reset('(alpha)', 2, 'canvas');
            await keys('cs)');
            await evaluate('destroy(editor)');
            assert.equal(await evaluate(`!editor.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
                key: ']', bubbles: true, cancelable: true
            }))`), false);
            assert.equal(await evaluate('editor.state.doc.toString()'), '(alpha)');

            await reset('alpha');
            await keys('ys');
            await evaluate("window.card = add('card', 0, 'canvas'); editor.focus()");
            await keys('w)');
            assert.equal(await doc(), 'alpha');
        });

        await t.test('enable and disable restore native bindings and leave Flash normal s active', async () => {
            if (process.env.FLASH_TEST_ENTRY || fs.existsSync(flashEntry)) {
                await evaluate(`const Flash = readPlugin(${JSON.stringify(fs.readFileSync(flashEntry, 'utf8'))});
                    window.flashCalls = 0; const flash = new Flash();
                    flash.action = name => { if (name === 'flash') flashCalls++; };
                    flash.registerVimKeybindings();`);
            } else {
                await evaluate(`window.flashCalls = 0;
                    CodeMirrorAdapter.Vim.defineAction('flashActivate', () => flashCalls++);
                    CodeMirrorAdapter.Vim.mapCommand('s', 'action', 'flashActivate', {}, {context: 'normal'});
                `);
            }
            for (let cycle = 0; cycle < 3; cycle++) {
                await reset('alpha\nbeta', 1);
                await keys('s');
                assert.equal(await evaluate('flashCalls'), cycle * 2 + 1);
                await keys('vS');
                await evaluate('plugin.unload()');
                await keys('S');
                assert.equal(await evaluate('snapshot().insert'), true);
                assert.equal(await doc(), '\nbeta');
                await keys('\u001b');
                await keys('s');
                assert.equal(await evaluate('flashCalls'), cycle * 2 + 2);
                await evaluate('enable()');
                await reset('alpha beta', 0, 'canvas');
                await keys('ysiw)');
                await expectNormal('(alpha) beta', 1);
            }
        });

        await t.test('a missing Vim API reports an initialization failure', async () => {
            await evaluate(`plugin.unload(); window.CodeMirrorAdapter = {}; enable();
                layoutCallbacks.splice(0).forEach(callback => callback());`);
            assert.match(await evaluate('notices[0]'), /could not initialize/);
            assert.equal(await evaluate('plugin.extension === undefined'), true);
        });
    });
});
