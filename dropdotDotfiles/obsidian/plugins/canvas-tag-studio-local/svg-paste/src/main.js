const { Notice, Plugin, editorInfoField } = require('obsidian');
const { isolateHistory } = require('@codemirror/commands');
const { Prec } = require('@codemirror/state');
const { EditorView, ViewPlugin } = require('@codemirror/view');
const { clipboardSvg } = require('./svg-source');

module.exports = class SvgPaste extends Plugin {
    onload() {
        const app = this.app;
        let queue = Promise.resolve();
        const enqueue = task => {
            queue = queue.then(task).catch(error => {
                console.error('[SVG Paste]', error);
                new Notice('SVG Paste could not complete the paste.');
            });
        };

        const extension = ViewPlugin.define(view => new PasteEditor(app, view, enqueue), {
            eventHandlers: {
                paste(event) { return this.paste(event); }
            }
        });
        this.registerEditorExtension(Prec.highest(extension));
    }
};

function pasteSource(app, view) {
    const note = view.state.field(editorInfoField, false)?.file;
    if (note?.extension === 'md') return { file: note, card: null };

    const card = view.dom.closest('.canvas-node-content') ??
        view.dom.ownerDocument.defaultView?.frameElement?.closest('.canvas-node-content');
    if (!card) return null;

    const leaf = app.workspace.getLeavesOfType('canvas').find(leaf => leaf.view.contentEl?.contains(card));
    const file = leaf?.view.file;
    return file?.extension === 'canvas' ? { file, card } : null;
}

class PasteEditor {
    constructor(app, view, enqueue) {
        this.app = app;
        this.view = view;
        this.enqueue = enqueue;
        this.pending = new Set();
    }

    paste(event) {
        const { clipboardData } = event;
        const { state, dom } = this.view;
        if (event.defaultPrevented || !event.cancelable || !clipboardData || clipboardData.files.length ||
            state.readOnly || !state.facet(EditorView.editable) || state.selection.ranges.length !== 1) return false;

        const target = pasteSource(this.app, this.view);
        if (!target) return false;

        const svg = clipboardSvg(clipboardData.getData('text/plain'), new dom.ownerDocument.defaultView.DOMParser());
        if (svg === null) return false;

        const { from, to } = state.selection.main;
        const job = { ...target, sourcePath: target.file.path, from, to };
        this.pending.add(job);
        event.preventDefault();
        event.stopPropagation();
        this.enqueue(() => this.save(svg, job));
        return true;
    }

    update(update) {
        if (!update.docChanged) return;
        const ownPaste = update.transactions.length === 1 && update.transactions[0].isUserEvent('input.paste.svg');

        for (const job of this.pending) {
            const { from, to } = job;
            let repeatedPasteEnd;
            update.changes.iterChangedRanges((start, end, _newStart, newEnd) => {
                if (start < to && end > from) {
                    if (ownPaste && start === from && end === to) repeatedPasteEnd = newEnd;
                    else this.pending.delete(job);
                }
            });
            if (repeatedPasteEnd !== undefined) {
                job.from = job.to = repeatedPasteEnd;
                continue;
            }
            job.from = update.changes.mapPos(from, 1);
            job.to = from === to ? job.from : update.changes.mapPos(to, -1);
        }
    }

    destroy() {
        this.pending.clear();
    }

    async save(svg, job) {
        const { fileManager, vault, metadataCache } = this.app;
        let file;
        try {
            const path = await fileManager.getAvailablePathForAttachment('image.svg', job.sourcePath);
            file = await vault.createBinary(path, new TextEncoder().encode(svg).buffer);
        } catch (error) {
            console.error('[SVG Paste] Could not save attachment', error);
            this.pending.delete(job);
            new Notice('Could not save SVG. Try pasting again.');
            return;
        }

        try {
            if (this.pending.delete(job) && this.insert(job, file, metadataCache)) return;
        } catch (error) {
            console.error('[SVG Paste] Could not insert embed', error);
        }
        new Notice(`SVG saved to ${file.path}. Insert its embed where you want it.`);
    }

    insert(job, file, metadataCache) {
        const { view } = this;
        const target = pasteSource(this.app, view);
        if (!view.dom.isConnected || view.state.readOnly || target?.file !== job.file ||
            target.card !== job.card || target.file.path !== job.sourcePath) return false;

        const link = metadataCache.fileToLinktext(file, job.sourcePath);
        // While the new file is being indexed, another image.svg can win basename resolution.
        const existing = metadataCache.getFirstLinkpathDest(link, job.sourcePath);
        const embed = `![[${existing && existing.path !== file.path ? file.path : link}]]`;
        const { from, to } = job;
        const selection = view.state.selection;
        const stillAtPaste = selection.ranges.length === 1 && selection.main.from === from && selection.main.to === to;
        view.dispatch({
            changes: { from, to, insert: embed },
            selection: stillAtPaste ? { anchor: from + embed.length } : undefined,
            scrollIntoView: stillAtPaste && view.hasFocus,
            annotations: isolateHistory.of('full'),
            userEvent: 'input.paste.svg'
        });
        return true;
    }
}
