const { isolateHistory } = require('@codemirror/commands');
const { ViewPlugin } = require('@codemirror/view');
const { PendingInput } = require('./pending-input');
const { findPair, wrap, replacePair } = require('./surround');

const addOperator = 'nativeVimSurroundAdd';
const prefixMotion = 'nativeVimSurroundPrefix';
const deleteAction = 'nativeVimSurroundDelete';
const changeAction = 'nativeVimSurroundChange';
const visualAction = 'nativeVimSurroundVisual';
const addKey = '<NativeVimSurroundAdd>';
const deleteKey = '<NativeVimSurroundDelete>';
const changeKey = '<NativeVimSurroundChange>';
const bindings = [
    ['s', 'motion', prefixMotion, 'operatorPending'],
    [addKey, 'operator', addOperator, 'normal'],
    [deleteKey, 'action', deleteAction, 'normal'],
    [changeKey, 'action', changeAction, 'normal'],
    ['S', 'action', visualAction, 'visual']
];

function supportsSurround(vim) {
    return ['defineMotion', 'defineOperator', 'defineAction', 'mapCommand', 'unmap', 'handleKey', 'exitVisualMode']
        .every(method => typeof vim?.[method] === 'function');
}

function installSurround(vim) {
    const pending = new PendingInput();
    const awaitingMotion = new Set();
    const cancel = view => {
        pending.clear(view);
        if (!awaitingMotion.delete(view)) return;
        const cm = view.cm;
        if (cm?.state.vim?.inputState.operator === addOperator) vim.handleKey(cm, '<Esc>', 'mapping');
    };
    const extension = ViewPlugin.define(view => ({
        update(update) {
            if (update.docChanged || (update.focusChanged && !update.view.hasFocus)) cancel(view);
        },
        destroy() {
            cancel(view);
        }
    }), {
        eventHandlers: {
            blur(_event, view) {
                cancel(view);
            }
        }
    });

    // Native y, d and c match immediately. In operator-pending mode the
    // host skips actions. This motion aborts the original operator before
    // it can edit or write a register, then starts the appropriate command.
    vim.defineMotion(prefixMotion, (cm, _head, args, state, input) => {
        const key = input.operator === 'yank' ? addKey
            : input.operator === 'delete' ? deleteKey
            : input.operator === 'change' ? changeKey : null;
        if (state.lastEditInputState === input) state.lastEditInputState = undefined;
        if (!key || !cm.cm6 || cm.virtualSelection) return;
        const count = args.repeat;
        if (count > 1 && Number.isSafeInteger(count)) {
            for (const digit of String(count)) vim.handleKey(cm, digit, 'mapping');
        }
        vim.handleKey(cm, key, 'mapping');
        if (key === addKey) awaitingMotion.add(cm.cm6);
    });

    vim.defineOperator(addOperator, (cm, args, ranges, originalCursor) => {
        awaitingMotion.delete(cm.cm6);
        const state = cm.state.vim;
        const last = state.lastEditInputState;
        if (last?.operator === addOperator) state.lastEditInputState = undefined;
        if (ranges.length === 1 && cm.cm6) {
            const { anchor, head } = ranges[0];
            const view = cm.cm6;
            const doc = view.state.doc;
            const from = cm.indexFromPos(anchor);
            let to = cm.indexFromPos(head);
            if (args.linewise && head.ch === 0 && head.line > anchor.line && head.line < doc.lines) to--;
            startWrap(cm, from, to, Boolean(args.linewise));
        }
        // Vim selected the operator range before invoking us.
        return originalCursor;
    });

    vim.defineAction(deleteAction, (cm, args) => startPairEdit(cm, args.repeat, false));
    vim.defineAction(changeAction, (cm, args) => startPairEdit(cm, args.repeat, true));
    vim.defineAction(visualAction, cm => {
        const view = cm.cm6;
        const state = cm.state.vim;
        if (!view || state.visualBlock || view.state.selection.ranges.length !== 1) return;
        const { from, to } = view.state.selection.main;
        if (state.visualLine) {
            const doc = view.state.doc;
            startWrap(cm, doc.line(Math.min(state.sel.anchor.line, state.sel.head.line) + 1).from,
                doc.line(Math.max(state.sel.anchor.line, state.sel.head.line) + 1).to, true);
        } else {
            startWrap(cm, from, to, false);
        }
    });

    for (const [key, type, name, context] of bindings) vim.mapCommand(key, type, name, {}, { context });

    function startWrap(cm, from, to, linewise) {
        const view = cm.cm6;
        pending.start(view, (pair, finish) => {
            finish();
            apply(cm, wrap(view.state.doc.toString(), from, to, pair, linewise));
        }, () => exitVisual(cm));
    }

    function startPairEdit(cm, count, change) {
        const view = cm.cm6;
        if (!view || view.state.selection.ranges.length !== 1) return;
        const cursor = view.state.selection.main.head;
        let requested;
        let target;
        pending.start(view, (pair, finish) => {
            const text = view.state.doc.toString();
            if (requested) {
                finish();
                if (target) apply(cm, replacePair(text, target, requested, pair));
                return;
            }
            target = findPair(text, cursor, pair, count);
            if (!change) {
                finish();
                if (target) apply(cm, replacePair(text, target, pair));
                return;
            }
            requested = pair;
        }, () => exitVisual(cm));
    }

    function exitVisual(cm) {
        if (cm.state.vim?.visualMode) vim.exitVisualMode(cm);
    }

    function apply(cm, { changes, cursor }) {
        const view = cm.cm6;
        if (!cm.state.vim || view.state.readOnly) return;
        cm.operation(() => {
            cm.curOp.isVimOp = true;
            if (cm.state.vim.visualMode) vim.exitVisualMode(cm, false);
            view.dispatch({
                changes,
                selection: { anchor: cursor },
                annotations: isolateHistory.of('full'),
                userEvent: 'input.nativeVimSurround',
                scrollIntoView: true
            });
        });
    }

    return {
        extension,
        dispose() {
            pending.dispose();
            for (const view of awaitingMotion) cancel(view);
            for (const [key, , , context] of bindings) vim.unmap(key, context);
            // Vim has no undefine API. Drop callbacks that close over this installation.
            vim.defineMotion(prefixMotion, noop);
            vim.defineOperator(addOperator, restoreCursor);
            for (const action of [deleteAction, changeAction, visualAction]) vim.defineAction(action, noop);
        }
    };
}

function noop() {}
function restoreCursor(_cm, _args, _ranges, cursor) { return cursor; }

module.exports = { installSurround, supportsSurround };
