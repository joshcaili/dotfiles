const { delimiter } = require('./surround');

class PendingInput {
    constructor() {
        this.sessions = new Map();
    }

    start(view, accept, escape) {
        this.clear(view);
        if (!view.hasFocus || view.state.readOnly) return;

        const doc = view.state.doc;
        const onKey = event => {
            if (event.isComposing || event.metaKey || (event.ctrlKey && !event.getModifierState('AltGraph'))) {
                return;
            }
            // Modifier keydowns can precede the actual printable key.
            if (['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'].includes(event.key)) return;
            if (view.state.doc !== doc || !view.hasFocus) {
                this.clear(view);
                return;
            }

            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.key === 'Escape') {
                this.clear(view);
                escape();
                return;
            }
            const pair = delimiter(event.key);
            if (pair) accept(pair, () => this.clear(view));
        };
        this.sessions.set(view, onKey);
        view.dom.addEventListener('keydown', onKey, true);
    }

    clear(view) {
        const listener = this.sessions.get(view);
        if (!listener) return;
        view.dom.removeEventListener('keydown', listener, true);
        this.sessions.delete(view);
    }

    dispose() {
        for (const view of this.sessions.keys()) this.clear(view);
    }
}

module.exports = { PendingInput };
