const SPACE_TIMEOUT = 500;

function isCancelKey(event) {
    return event.key === 'Escape' || (event.ctrlKey && !event.metaKey && !event.altKey &&
        (event.key === '[' || event.code === 'BracketLeft'));
}

function createFieldKeys({ view, Vim, getAdapter }, activate, handleSessionKey) {
    const win = view.dom.ownerDocument.defaultView;
    let spaceTimer = null;

    function clearSpace() {
        if (spaceTimer !== null) win.clearTimeout(spaceTimer);
        spaceTimer = null;
    }

    function replaySpace() {
        clearSpace();
        const cm = getAdapter();
        const vim = cm?.state.vim;
        if (view.hasFocus && !view.state.readOnly && vim && !vim.insertMode && !vim.visualMode) {
            Vim.handleKey(cm, '<Space>', 'user');
        }
    }

    function handleKeyDown(event) {
        if (!view.hasFocus || view.state.readOnly || !view.contentDOM.contains(event.target)) {
            clearSpace();
            return false;
        }
        if (handleSessionKey(event)) return true;

        const vim = getAdapter()?.state.vim;
        if (!vim || vim.insertMode || vim.inputState.operator ||
            vim.inputState.keyBuffer.length || vim.expectLiteralNext || event.isComposing) {
            clearSpace();
            return false;
        }
        const key = Vim.vimKeyFromEvent(event, vim);
        if (!key) return false;
        if (spaceTimer !== null) {
            const cancel = isCancelKey(event);
            if (cancel || (key === 'j' && !vim.visualMode)) {
                clearSpace();
                if (!cancel) activate('regexp');
                return true;
            }
            replaySpace();
        }
        if (key === 's') {
            activate('flash');
            return true;
        }
        if (key === '<Space>' && !vim.visualMode && !event.repeat) {
            spaceTimer = win.setTimeout(replaySpace, SPACE_TIMEOUT);
            return true;
        }
        return false;
    }

    view.dom.addEventListener('focusout', clearSpace);
    view.dom.addEventListener('pointerdown', clearSpace, true);
    return {
        handleKeyDown,
        clearSpace,
        dispose() {
            clearSpace();
            view.dom.removeEventListener('focusout', clearSpace);
            view.dom.removeEventListener('pointerdown', clearSpace, true);
        }
    };
}

module.exports = { createFieldKeys, isCancelKey };
