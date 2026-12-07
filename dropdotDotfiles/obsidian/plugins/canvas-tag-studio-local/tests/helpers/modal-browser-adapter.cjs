// Minimal host shell: the editor and its Vim integration run unchanged in Chrome.
const modalBrowserPlugin = {
  name: 'obsidian-modal-adapter',
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'modal-adapter' }));
    build.onLoad({ filter: /.*/, namespace: 'modal-adapter' }, () => ({ contents: `
      export class Modal {
        constructor(app) {
          this.app = app;
          this.containerEl = document.createElement('div');
          this.containerEl.className = 'modal-container';
          this.modalEl = document.createElement('div');
          this.contentEl = document.createElement('div');
          this.modalEl.appendChild(this.contentEl);
          const close = document.createElement('button'); close.className = 'modal-close-button'; close.textContent = 'Close';
          close.onclick = () => this.close(); this.modalEl.appendChild(close);
          this.containerEl.appendChild(this.modalEl);
          this.containerEl.onclick = event => { if (event.target === this.containerEl) this.close(); };
        }
        open() { document.body.appendChild(this.containerEl); this.onOpen(); }
        close() { this.onClose(); this.containerEl.remove(); }
      }
      export class Scope {}
    ` }));
  }
};
module.exports = { modalBrowserPlugin };
