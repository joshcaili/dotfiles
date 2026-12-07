// Keep visual jumps inside Vim so it owns inclusive endpoints and selection state.
const JUMP_KEY = '<FlashVisualJump>';
const jumpsByVim = new WeakMap();

function createVisualJump(vim) {
    let registration = jumpsByVim.get(vim);
    if (!registration) {
        registration = { jump: registerMotion(vim), users: 0 };
        jumpsByVim.set(vim, registration);
    }
    registration.users++;
    return {
        jump: registration.jump,
        dispose() {
            registration.users--;
            if (registration.users) return;
            vim.unmap(JUMP_KEY, 'visual');
            jumpsByVim.delete(vim);
        }
    };
}

function registerMotion(vim) {
    const targets = new WeakMap();
    vim.defineMotion('flashVisualJump', (editor, head) => {
        const target = targets.get(editor);
        return target === undefined ? head : editor.posFromIndex(target);
    });
    vim.mapCommand(JUMP_KEY, 'motion', 'flashVisualJump', {}, { context: 'visual' });

    return function jumpVisual(editor, view, index) {
        // Read the adapter belonging to this card, rather than a workspace snapshot.
        if (!editor || editor.cm6 !== view || !editor.state.vim?.visualMode) {
            return false;
        }
        targets.set(editor, Math.max(0, Math.min(view.state.doc.length, index)));
        try {
            vim.handleKey(editor, JUMP_KEY);
            view.focus();
            return true;
        } finally {
            targets.delete(editor);
        }
    };
}

module.exports = { createVisualJump };
