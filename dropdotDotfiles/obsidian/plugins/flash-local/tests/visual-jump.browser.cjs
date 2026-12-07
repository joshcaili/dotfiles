const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
// Development dependencies only; nothing from this directory is needed at runtime.
const dev = createRequire(process.env.FLASH_TEST_DEPENDENCIES || path.resolve(__dirname, '../../canvas-filter/package.json'));
const esbuild = dev('esbuild');
const { withTestPage } = require('./browser.cjs');
const entry = process.env.FLASH_TEST_ENTRY || path.resolve(__dirname, '../main.js');
const styles = fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8');

function obsidianVim() {
    const file = process.env.OBSIDIAN_ASAR || '/Applications/Obsidian.app/Contents/Resources/obsidian.asar';
    const data = fs.readFileSync(file);
    const header = JSON.parse(data.subarray(16, 16 + data.readUInt32LE(12)));
    const item = header.files.lib.files.codemirror.files['vim.js'];
    const start = 8 + data.readUInt32LE(4) + Number(item.offset);
    const code = data.subarray(start, start + item.size).toString();
    assert.ok(code.endsWith('CodeMirror.Vim = initVimMode(CodeMirror);\n'));
    return code.replace('CodeMirror.Vim = initVimMode(CodeMirror);', 'exports.initVim = initVimMode;');
}

for (const native of [false, true]) {
    test(`Flash visual integration with ${native ? 'installed Obsidian' : 'Replit'} Vim`, async () => {
        const host = {
            name: 'flash-test-host',
            setup(build) {
                build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'test-host' }));
                build.onLoad({ filter: /.*/, namespace: 'test-host' }, () => ({ contents: `
                    const {StateEffect, StateField} = require('@codemirror/state');
                    exports.Plugin = class { constructor(app) { this.app = app; } };
                    exports.PluginSettingTab = class {};
                    exports.MarkdownView = class {};
                    exports.setLivePreview = StateEffect.define();
                    exports.editorLivePreviewField = StateField.define({
                        create: () => false,
                        update: (value, tr) => tr.effects.find(effect => effect.is(exports.setLivePreview))?.value ?? value
                    });
                `, resolveDir: path.dirname(dev.resolve('esbuild/package.json')) }));
                if (native) {
                    build.onResolve({ filter: /^@replit\/codemirror-vim-core$/ }, () => ({ path: 'native-vim', namespace: 'native-vim' }));
                    build.onLoad({ filter: /.*/, namespace: 'native-vim' }, () => ({ contents: obsidianVim() }));
                }
            }
        };
        const bundle = (await esbuild.build({
            stdin: { contents: `module.exports = {
                FlashPlugin: require(${JSON.stringify(entry)}),
                ...require('@codemirror/view'), ...require('@codemirror/state'),
                ...require('@replit/codemirror-vim'), ...require('obsidian')
            };`, resolveDir: path.dirname(dev.resolve('esbuild/package.json')) },
            nodePaths: [path.join(path.dirname(dev.resolve('esbuild/package.json')), '..')],
            plugins: [host], bundle: true, platform: 'browser', format: 'iife', globalName: 'FlashTest', write: false
        })).outputFiles[0].text;
        await withTestPage(dev, async ({ evaluate, layout }) => {
            await evaluate(bundle);
            await evaluate(`document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(styles)}`);
            await evaluate(`
                window.CodeMirrorAdapter = {Vim: FlashTest.Vim};
                window.host = document.body.appendChild(document.createElement('div'));
                host.className = 'workspace-leaf-content';
                window.refreshes = 0;
                window.markdown = null;
                window.app = { workspace: {
                    getActiveViewOfType:()=>markdown,
                    getMostRecentLeaf:()=>({view:{contentEl:host},containerEl:host}),
                    updateOptions() { refreshes++; }
                }, vault: {getConfig:()=>false} };
                window.plugin = new FlashTest.FlashPlugin(app);
                plugin.loadData = () => ({letters:'asdfjkl', flashCharacterCount:1, flashCaseSensitive:false,
                    flashJumpPosition:'match-start',flashJumpPositionCapital:'match-start',jumpToLinkIfOneLinkOnly:false,
                    jumpToAnywhereRegex:'[a-z]{3,}'});
                plugin.addSettingTab = plugin.addCommand = plugin.watchForSelectionChange = () => {};
                plugin.registerEditorExtension = extension => { window.flashExtensions = extension; };
                window.flashReady = plugin.onload();
                window.editors = [];
                window.setup = (anchor, keys=[], doc='abcdefghij') => {
                    for (const editor of editors) editor.destroy();
                    editors = [];
                    const editor = addEditor(anchor, keys, doc);
                    plugin.updateSelection(editor.cm);
                    return editor;
                };
                window.addEditor = (anchor, keys=[], doc='abcdefghij') => {
                    const editor = new FlashTest.EditorView({parent:host,state:FlashTest.EditorState.create({
                        doc,selection:{anchor},extensions:[FlashTest.vim(), FlashTest.editorLivePreviewField,
                            FlashTest.EditorState.allowMultipleSelections.of(true), flashExtensions]
                    })});
                    // Obsidian's adapter exposes this method; the test adapter uses the main CM range.
                    editor.cm.getMainSelection = () => ({
                        anchor:editor.cm.posFromIndex(editor.state.selection.main.anchor),
                        head:editor.cm.posFromIndex(editor.state.selection.main.head)
                    });
                    // Obsidian also supplies moveByChar; these fixtures have no atomic spans/tables.
                    editor.cm.moveByChar = (pos, forward, repeat) => {
                        const start = editor.cm.indexFromPos(pos);
                        const end = Math.max(0,Math.min(editor.state.doc.length,start+(forward?repeat:-repeat)));
                        const next = editor.cm.posFromIndex(end);
                        return next.line === pos.line ? next : pos;
                    };
                    editors.push(editor); editor.focus();
                    for (const key of keys) FlashTest.Vim.handleKey(editor.cm, key);
                    window.editor = editor;
                    return editor;
                };
                window.jump = (index, anywhere=false) => {
                    FlashTest.Vim.handleKey(editor.cm,'s');
                    if (!plugin.flashController?.isActivated()) throw Error('Flash did not activate');
                    if (anywhere) {
                        plugin.flashController.deactivate();
                        plugin.handleHotkey(false,{type:'regex',index,linkText:'x'});
                    } else plugin.flashController.jumpToMatch({index,matchLength:1},false);
                };
                window.snapshot = () => {
                    const vim = editor.cm.state.vim;
                    return {ranges:editor.state.selection.ranges.map(r=>[r.anchor,r.head]),
                        selected:editor.state.sliceDoc(editor.state.selection.main.from,editor.state.selection.main.to),
                        head:vim.sel?.head, visual:vim.visualMode, line:vim.visualLine, block:vim.visualBlock,
                        active:plugin.isLinkHintActive};
                };
            `);
            await evaluate('flashReady');
            if (layout) {
            await evaluate(`
                window.flashGlyphPositions = () => [3, 4, 8, 9].map(index => editor.coordsForChar(index).left);
                window.flashDecorations = () => {
                    const labels = [...editor.contentDOM.querySelectorAll('.flash-label')];
                    return {
                        labels: labels.map(node => editor.posAtDOM(node)),
                        highlights: [...editor.contentDOM.querySelectorAll('.flash-highlight')].map(node => {
                            const copy = node.cloneNode(true);
                            copy.querySelectorAll('.flash-label').forEach(label => label.remove());
                            return copy.textContent;
                        }).join(''),
                        overlays: labels.map(node => {
                            const glyph = editor.coordsForChar(editor.posAtDOM(node));
                            const label = node.getBoundingClientRect();
                            return Math.abs(label.left - glyph.left) <= 0.5 &&
                                label.right > glyph.left && label.top < glyph.bottom && label.bottom > glyph.top;
                        })
                    };
                };
                setup(0, [], 'xx gala gap');
                window.flashPositionsBeforeSearch = flashGlyphPositions();
                plugin.settings.flashJumpPosition = 'match-end';
                FlashTest.Vim.handleKey(editor.cm, 's');
            `);
            for (const [key, labels, highlights] of [
                ['g', [3,8], ['g','g']],
                ['a', [3,8], ['ga','ga']],
                ['l', [3], ['gal']],
                ['Backspace', [3,8], ['ga','ga']]
            ]) {
                const actual = await evaluate(`plugin.flashController.handleKeyDown(${JSON.stringify(key)},false);
                    flashDecorations()`);
                assert.deepEqual(actual, {labels, highlights: highlights.join(''), overlays: labels.map(() => true)});
                const shift = await evaluate('flashGlyphPositions().map((left, i) => left - flashPositionsBeforeSearch[i])');
                assert.ok(shift.every(offset => Math.abs(offset) <= 0.5), 'Overlay moved the document text');
            }
            const endJump = await evaluate(`plugin.flashController.handleKeyDown(plugin.flashController.matches[0].letter,false);
                snapshot()`);
            assert.deepEqual(endJump.ranges, [[4,4]]);
            assert.equal(endJump.active, false);
            await evaluate(`
                setup(0, [], 'alpha beta combinations gamma delta epsilon zeta');
                editor.dispatch({effects: FlashTest.StateEffect.appendConfig.of(FlashTest.EditorView.lineWrapping)});
                editor.dom.style.width = '20ch';
                editor.contentDOM.style.fontFamily = 'monospace';
                window.wrappedMatch = editor.state.doc.toString().indexOf('combinations');
                window.wrappedGlyph = () => {
                    const {left, top} = editor.coordsForChar(wrappedMatch);
                    return [left, top];
                };
            `);
            const wrapped = await evaluate(`
                (async () => {
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    const before = wrappedGlyph();
                    const wraps = before[1] > editor.coordsForChar(0).top;
                    FlashTest.Vim.handleKey(editor.cm, 's');
                    const searches = [];
                    for (const key of 'comb') {
                        plugin.flashController.handleKeyDown(key, false);
                        searches.push({glyph: wrappedGlyph(), ...flashDecorations()});
                    }
                    plugin.flashController.deactivate();
                    return {before, wraps, index: wrappedMatch, searches};
                })()
            `);
            assert.equal(wrapped.wraps, true, 'The match starts on a wrapped visual line');
            for (const [index, search] of wrapped.searches.entries()) {
                assert.deepEqual(search.glyph, wrapped.before);
                assert.deepEqual(search.labels, [wrapped.index]);
                assert.equal(search.highlights, 'comb'.slice(0, index + 1));
                assert.deepEqual(search.overlays, [true]);
            }
            }
            await evaluate("plugin.settings.flashJumpPosition = 'match-start'");
            let result = await evaluate(`setup(2,['v']); jump(6); snapshot()`);
            assert.deepEqual(result.ranges, [[2,7]]);
            assert.equal(result.selected, 'cdefg');
            assert.equal(result.head.ch,6);
            assert.equal(result.active,false);
            result = await evaluate(`FlashTest.Vim.handleKey(editor.cm,'l'); snapshot()`);
            assert.equal(result.selected,'cdefgh');
            result = await evaluate(`FlashTest.Vim.handleKey(editor.cm,'y'); snapshot()`);
            assert.equal(result.visual,false);
            result = await evaluate(`setup(2,['v']); jump(6); FlashTest.Vim.handleKey(editor.cm,'d');
                ({doc:editor.state.doc.toString(),visual:editor.cm.state.vim.visualMode})`);
            assert.deepEqual(result,{doc:'abhij',visual:false});
            result = await evaluate(`setup(6,['v','h']); jump(1); snapshot()`);
            assert.deepEqual(result.ranges,[[7,1]]);
            assert.equal(result.selected,'bcdefg');
            result = await evaluate(`FlashTest.Vim.handleKey(editor.cm,'h'); snapshot()`);
            assert.equal(result.selected,'abcdefg');
            result = await evaluate(`setup(6,['v','h']); jump(8); snapshot()`);
            assert.deepEqual(result.ranges,[[6,9]]);
            result = await evaluate(`setup(2,['v']); jump(0); snapshot()`);
            assert.deepEqual(result.ranges,[[3,0]]);
            result = await evaluate(`setup(2,['v']); jump(2); snapshot()`);
            assert.deepEqual(result.ranges,[[2,3]]);
            result = await evaluate(`setup(2); jump(6); snapshot()`);
            assert.deepEqual(result.ranges,[[6,6]]);
            assert.equal(result.visual,false);
            result = await evaluate(`setup(2,['v']); plugin.currentCursor={vimMode:'normal',anchor:9};
                addEditor(5,['v']); jump(8); snapshot()`);
            assert.deepEqual(result.ranges,[[5,9]]);
            result = await evaluate(`setup(2,['v']); FlashTest.Vim.handleKey(editor.cm,'s');
                plugin.flashController.handleKeyDown('g',false);
                const label = plugin.flashController.matches.find(m=>m.index===6).letter;
                plugin.flashController.handleKeyDown(label,false); snapshot()`);
            assert.deepEqual(result.ranges,[[2,7]]);
            result = await evaluate(`setup(2); plugin.currentCursor={vimMode:'visual',anchor:0}; jump(6); snapshot()`);
            assert.deepEqual(result.ranges,[[6,6]]);
            assert.equal(result.visual,false);
            result = await evaluate(`setup(2,['v']); jump(6,true); snapshot()`);
            assert.deepEqual(result.ranges,[[2,7]]);
            result = await evaluate(`setup(1,['V'],'abcd\\nefgh\\nijkl'); jump(7); snapshot()`);
            assert.deepEqual(result.ranges,[[0,9]]);
            assert.equal(result.line,true);
            assert.equal(result.visual,true);
            result = await evaluate(`setup(1,['<C-v>'],'abcd\\nefgh\\nijkl'); jump(8); snapshot()`);
            assert.equal(result.block,true);
            assert.deepEqual(result.ranges,[[1,4],[6,9]]);
            for (const mode of ['canvas', 'source', 'live-preview']) {
                const result = await evaluate(`(() => {
                    setup(0, [], 'alpha beta gamma');
                    const mode = ${JSON.stringify(mode)};
                    markdown = mode === 'canvas' ? null : {
                        contentEl: host, editor: {cm: editor}, getState: () => ({mode: 'source'})
                    };
                    if (markdown) markdown.leaf = {view: markdown};
                    if (mode === 'live-preview') editor.dispatch({effects: FlashTest.setLivePreview.of(true)});
                    const typeKey = key => editor.contentDOM.dispatchEvent(new KeyboardEvent(
                        'keydown', {key, bubbles:true, cancelable:true}
                    ));
                    plugin.action('flash');
                    typeKey('g');
                    const flashLabel = editor.contentDOM.querySelector('.flash-label');
                    const hadFlashLabel = Boolean(flashLabel);
                    if (flashLabel) typeKey(flashLabel.textContent);
                    const flashHead = editor.state.selection.main.head;
                    plugin.action('regexp');
                    const labels = [...editor.contentDOM.querySelectorAll('.flash-hint-label')];
                    if (labels.length) typeKey(labels[0].textContent);
                    return {hadFlashLabel, flashHead, regexLabels:labels.length,
                        regexHead:editor.state.selection.main.head, active:plugin.isLinkHintActive};
                })()`);
                assert.deepEqual(result, { hadFlashLabel: true, flashHead: 11, regexLabels: 3, regexHead: 0, active: false }, mode);
            }
            assert.equal(await evaluate('refreshes'), 0);
            await evaluate(`for (const editor of editors) editor.destroy()`);
        });
    });
}
