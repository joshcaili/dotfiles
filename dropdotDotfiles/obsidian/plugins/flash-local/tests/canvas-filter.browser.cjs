const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { withTestPage } = require('./browser.cjs');

const root = path.resolve(__dirname, '../../canvas-tag-studio-local');
const dev = createRequire(path.join(root, 'package.json'));
const styles = fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8');
const host = {
    name: 'flash-field-host',
    setup(build) {
        build.onResolve({ filter: /^crypto$/ }, () => ({ path: 'crypto', namespace: 'web-crypto' }));
        build.onLoad({ filter: /.*/, namespace: 'web-crypto' }, () => ({ contents: 'module.exports = globalThis.crypto;' }));
        build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'flash-field-host' }));
        build.onLoad({ filter: /.*/, namespace: 'flash-field-host' }, () => ({ contents: `
            export class Plugin { constructor(app) { this.app = app; } }
            export class PluginSettingTab {
                constructor(app) {
                    this.app = app;
                    this.containerEl = document.body.appendChild(document.createElement('div'));
                    this.containerEl.empty = () => this.containerEl.replaceChildren();
                }
            }
            export class MarkdownView {}
            export class Notice {}
            export class TFolder {}
            export class Scope {
                constructor() { this.keys = new Map(); }
                register(modifiers, key, callback) { this.keys.set(key, callback); }
                handle(event) { return (this.keys.get(event.key) || this.keys.get(null))?.(event); }
            }
            export class Modal {
                constructor(app) {
                    this.app = app;
                    this.containerEl = document.createElement('div');
                    this.modalEl = this.containerEl.appendChild(document.createElement('div'));
                    this.contentEl = this.modalEl.appendChild(document.createElement('div'));
                }
                open() { document.body.appendChild(this.containerEl); this.onOpen(); }
                close() { this.onClose(); this.containerEl.remove(); }
            }
            export const setIcon = () => {};
            export const prepareFuzzySearch = query => text => text.includes(query) ? { score: 1 } : null;
        ` }));
    }
};

test('Flash uses the focused Canvas Filter field and releases keys and decorations on teardown', async () => {
    const bundle = (await dev('esbuild').build({
        stdin: { resolveDir: root, contents: `
            module.exports = {
                Flash: require('../flash-local/src/main.js'),
                ...require('./src/ui/flash-fields.js'),
                ...require('./src/ui/search/CodeMirrorSearchInput.js'),
                ...require('./src/views/CanvasFilterSettingTab.js'),
                ...require('./src/ui/CanvasNodeDateEditor.js'),
                ...require('@codemirror/autocomplete'),
                ...require('@codemirror/view'),
                ...require('@replit/codemirror-vim')
            };
        ` },
        nodePaths: [path.join(root, 'node_modules')],
        plugins: [host], bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'Fields',
        external: ['fs', 'path']
    })).outputFiles[0].text;

    await withTestPage(dev, async ({ evaluate, send, wait }) => {
        async function key(key, modifiers = 0) {
            const code = key === '[' ? 'BracketLeft' : key === ' ' ? 'Space' : '';
            const windowsVirtualKeyCode = key === 'Escape' ? 27 : key === 'Enter' ? 13 : key.toUpperCase().charCodeAt(0);
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode });
        }

        await evaluate(`${bundle}
            document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(styles)};
            window.refreshes = 0;
            window.submits = 0;
            window.dateSaves = 0;
            window.scopes = [];
            window.app = {
                keymap: {
                    pushScope: scope => scopes.push(scope),
                    popScope: scope => { const i = scopes.indexOf(scope); if (i >= 0) scopes.splice(i, 1); }
                },
                workspace: {
                    updateOptions: () => refreshes++,
                    getActiveViewOfType: () => { throw new Error('Flash accessed the background Markdown leaf'); }
                },
                vault: { getAllLoadedFiles: () => [], getAbstractFileByPath: () => null },
                plugins: { getPlugin: () => canvasFilter }
            };
            window.addEventListener('keydown', event => { scopes.at(-1)?.handle(event); }, true);
            window.canvasFilter = {
                app, flashFields: Fields.createFlashFields(app),
                galleryPath: 'archive/alpha', housePath: 'houses/alpha', iconsPath: 'icons/alpha',
                newHouseIconDestinationName: 'destination', saveSettings: async () => {}, scheduleGalleryRefresh() {}
            };
            window.startFlash = async () => {
                window.flash = new Fields.Flash(app);
                flash.loadData = () => ({
                    letters: 'sdfjklqwerty', flashCharacterCount: 1, flashCaseSensitive: false,
                    flashJumpPosition: 'match-start', flashJumpPositionCapital: 'match-start',
                    jumpToAnywhereRegex: '[a-zA-Z0-9]{3,}', jumpToLinkIfOneLinkOnly: false
                });
                flash.addSettingTab = flash.addCommand = flash.watchForSelectionChange = flash.registerEditorExtension =
                    flash.registerVimKeybindings = () => {};
                await flash.onload();
            };
            window.makeSearch = (value, options = {}) => Fields.mountCodeMirrorSearchInput(
                document.body.appendChild(document.createElement('div')), {
                    app, autoFocus: false, value, onSubmit: () => submits++, ...options
                });
            window.search = makeSearch('alpha blue gamma', {
                completionSource: context => ({ from: context.pos, options: [{ label: 'complete' }] }),
                quickCompletionDigits: true
            });
            window.neighbor = makeSearch('unrelated field');
            window.neighborTransactions = 0;
            const update = neighbor.view.update.bind(neighbor.view);
            neighbor.view.update = transactions => { if (transactions.length) neighborTransactions++; update(transactions); };
            window.normalAt = (view, position) => {
                view.focus();
                if (Fields.getCM(view).state.vim.insertMode) Fields.Vim.handleKey(Fields.getCM(view), '<Esc>');
                view.dispatch({selection: {anchor: position}});
            };
            window.labelAt = (view, offset) => [...view.contentDOM.querySelectorAll('.flash-label')]
                .find(node => view.posAtDOM(node) === offset)?.textContent;
            window.activeView = () => flash.fieldSession?.editor.view;
            window.openDate = () => {
                window.date = new Fields.CanvasNodeDateEditor(canvasFilter, {
                    label: 'Created', value: '2026-11-24', save: async () => { dateSaves++; }
                });
                date.open();
            };
            startFlash();
        `);
        await evaluate(`normalAt(search.view, 0); Fields.startCompletion(search.view);`);
        await wait(250);
        assert.equal(await evaluate('Fields.completionStatus(search.view.state)'), 'active');
        const neighborBefore = await evaluate('neighborTransactions');
        await key('s');
        assert.equal(await evaluate('activeView() === search.view'), true);
        assert.equal(await evaluate('Fields.completionStatus(search.view.state)'), null);
        await key('g');
        const label = await evaluate('labelAt(search.view, 11)');
        assert.ok(label);
        await key('1', 2);
        assert.equal(await evaluate('search.view.state.doc.toString()'), 'alpha blue gamma');
        await key('Enter');
        assert.equal(await evaluate('submits'), 0);
        for (const letter of label) await key(letter);
        assert.equal(await evaluate('search.view.state.selection.main.head'), 11);
        assert.equal(await evaluate('neighborTransactions'), neighborBefore);
        assert.equal(await evaluate('search.view.contentDOM.querySelectorAll(".flash-label").length'), 0);
        await key('Enter');
        assert.equal(await evaluate('submits'), 1);

        for (const [from, to, term, text] of [[2, 11, 'g', 'pha blue g'], [11, 0, 'a', 'alpha blue g']]) {
            await evaluate(`normalAt(search.view, ${from});`);
            await key('v');
            await key('s');
            await key(term);
            const visualLabel = await evaluate(`labelAt(search.view, ${to})`);
            assert.ok(visualLabel);
            for (const letter of visualLabel) await key(letter);
            assert.equal(await evaluate('search.view.state.sliceDoc(search.view.state.selection.main.from, search.view.state.selection.main.to)'), text);
            await key('y');
            assert.equal(await evaluate('Fields.getCM(search.view).state.vim.visualMode'), false);
        }

        await evaluate('normalAt(search.view, 0)');
        await key(' ');
        await key('j');
        assert.equal(await evaluate('search.view.contentDOM.querySelectorAll(".flash-hint-label").length'), 3);
        const regexLabel = await evaluate('[...search.view.contentDOM.querySelectorAll(".flash-hint-label")].at(-1).textContent');
        for (const letter of regexLabel) await key(letter);
        assert.equal(await evaluate('Boolean(flash.fieldSession)'), false);
        assert.equal(await evaluate('search.view.state.selection.main.head'), 11);
        await evaluate('normalAt(search.view, 0)');
        await key(' ');
        await wait(550);
        assert.equal(await evaluate('search.view.state.selection.main.head'), 1);

        await evaluate(`window.tab = new Fields.CanvasFilterSettingTab(app, canvasFilter); tab.display();`);
        for (let attempt = 0; attempt < 20 && await evaluate('tab.containerEl.querySelectorAll(".cm-editor").length') !== 4; attempt++) {
            await wait(50);
        }
        assert.equal(await evaluate('canvasFilter.flashFields.fields.size'), 6);
        for (let i = 0; i < 4; i++) {
            await evaluate(`window.pathView = Fields.EditorView.findFromDOM(tab.containerEl.querySelectorAll('.cm-editor')[${i}]); normalAt(pathView, 0);`);
            await key('s');
            assert.equal(await evaluate('activeView() === pathView'), true);
            await key('Escape');
            assert.equal(await evaluate('Boolean(flash.fieldSession)'), false);
        }
        await key('s');
        await evaluate('tab.hide()');
        assert.equal(await evaluate('Boolean(flash.fieldSession)'), false);
        assert.equal(await evaluate('canvasFilter.flashFields.fields.size'), 2);

        await evaluate('openDate()');
        await key('Escape');
        await key('s');
        assert.equal(await evaluate('activeView() === date.view'), true);
        await key('[', 2);
        assert.equal(await evaluate('date.containerEl.isConnected && !flash.fieldSession'), true);
        await key('s');
        await key('Escape');
        assert.equal(await evaluate('date.containerEl.isConnected && !flash.fieldSession'), true);
        await key('Enter');
        assert.equal(await evaluate('dateSaves'), 1);
        assert.equal(await evaluate('date.containerEl.isConnected'), false);

        await evaluate('normalAt(search.view, 0)');
        await key('s');
        await key('g');
        await evaluate('flash.onunload()');
        assert.equal(await evaluate('search.view.contentDOM.querySelectorAll(".flash-label").length'), 0);
        assert.equal(await evaluate('flash.fieldEditors.size'), 0);
        await key('s');
        assert.equal(await evaluate('Fields.getCM(search.view).state.vim.insertMode'), true);
        await evaluate('startFlash()');
        await evaluate('normalAt(search.view, 0)');
        await key('s');
        assert.equal(await evaluate('activeView() === search.view'), true);
        await evaluate('canvasFilter.flashFields.dispose()');
        assert.equal(await evaluate('flash.fieldEditors.size'), 0);
        assert.equal(await evaluate('Boolean(flash.fieldSession)'), false);
        await evaluate(`canvasFilter.flashFields = Fields.createFlashFields(app);
            flash.connectCanvasFilter(canvasFilter.flashFields);
            window.reopened = makeSearch('alpha blue gamma');
            normalAt(reopened.view, 0);`);
        await key('s');
        assert.equal(await evaluate('activeView() === reopened.view'), true);
        await evaluate('reopened.destroy(); search.destroy(); neighbor.destroy(); flash.onunload()');
        assert.equal(await evaluate('refreshes'), 0);
        assert.equal(await evaluate('scopes.length'), 0);
    });
});
