const { Plugin, ItemView, Notice } = require('obsidian');
const { CanvasJumpHistory } = require('./history.js');
const { selectedTarget, readNode, focusTarget, observeSelections } = require('./canvas.js');
const VIEW_TYPE = 'canvas-jumplist-view';

class CanvasJumplistView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Canvas Jumplist'; }
  getIcon() { return 'history'; }
  async onOpen() { await this.render(); }
  onClose() { this.generation = (this.generation || 0) + 1; }
  async render() {
    const generation = this.generation = (this.generation || 0) + 1;
    const root = this.contentEl;
    root.empty();
    root.addClass('canvas-jumplist');
    root.createEl('h4', { text: 'Canvas Jumplist' });
    const controls = root.createDiv({ cls: 'canvas-jumplist-actions' });
    for (const [text, action] of [['Back', () => this.plugin.back()], ['Forward', () => this.plugin.forward()]]) {
      controls.createEl('button', { text }).addEventListener('click', action);
    }
    const { entries, index } = this.plugin.history;
    if (!entries.length) root.createDiv({ text: 'Select a Canvas node to start its history.', cls: 'canvas-jumplist-empty' });
    for (let i = entries.length - 1; i >= 0; i--) {
      const target = entries[i];
      const card = root.createDiv({ cls: 'canvas-jumplist-item' + (i === index ? ' is-current' : '') });
      const jump = card.createEl('button', { text: `[${i + 1}] ${target.canvasPath.split('/').pop()}` });
      jump.title = target.canvasPath;
      jump.addEventListener('click', () => this.plugin.goTo(i));
      let node;
      try { node = await readNode(this.app, target); } catch (_) { node = null; }
      if (generation !== this.generation) return;
      const title = node?.text || node?.label || node?.file || node?.url || (node ? node.type : 'Node unavailable');
      card.createDiv({ text: String(title).slice(0, 100), cls: 'canvas-jumplist-preview' });
      if (node?.file && /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(node.file)) {
        const file = this.app.vault.getAbstractFileByPath(node.file);
        if (file) card.createEl('img', { attr: { src: this.app.vault.getResourcePath(file), alt: title } });
      }
    }
  }
}

class CanvasJumplistPlugin extends Plugin {
  onload() {
    this.history = new CanvasJumpHistory(50);
    this.navigating = false;
    this.stopped = false;
    this.selectionSignature = '';
    this.registerView(VIEW_TYPE, leaf => new CanvasJumplistView(leaf, this));
    for (const [id, name, callback] of [
      ['jump-back', 'Canvas Jump Back (Jumplist)', () => this.back()],
      ['jump-forward', 'Canvas Jump Forward (Jumplist)', () => this.forward()],
      ['zoom-and-record', 'Zoom to selection and record in jumplist', () => this.zoomAndRecord()],
      ['open-panel', 'Open Canvas Jumplist', () => this.openPanel()]
    ]) this.addCommand({ id, name, callback });
    observeSelections(this);
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (this.history.rename(oldPath, file.path)) this.changed();
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if (this.history.remove(file.path)) this.changed();
    }));
  }
  onunload() { this.stopped = true; }
  record(canvasPath, nodeId) {
    if (this.stopped || this.navigating) return false;
    const changed = this.history.record(canvasPath, nodeId);
    if (changed) this.changed();
    return changed;
  }
  recordCurrentSelection() {
    const target = selectedTarget(this.app.workspace);
    return target ? this.record(target.canvasPath, target.nodeId) : false;
  }
  observeSelection() {
    const target = selectedTarget(this.app.workspace);
    const signature = target ? JSON.stringify(target) : '';
    if (signature === this.selectionSignature) return;
    this.selectionSignature = signature;
    if (target) this.record(target.canvasPath, target.nodeId);
  }
  changed() {
    if (this.stopped) return;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      void leaf.view.render().catch(error => console.error('Canvas Jumplist render failed:', error));
    }
  }
  async visit(target) {
    try {
      const node = await readNode(this.app, target);
      if (!node || this.stopped) return false;
      const filter = this.app.plugins?.getPlugin?.('canvas-filter');
      if (filter?.isIgnoredCanvasNode?.(target.canvasPath, node)) return false;
      return await focusTarget(this.app, target, () => !this.stopped);
    } catch (error) {
      console.error('Canvas Jumplist could not open a node:', error);
      return false;
    }
  }
  async navigate(direction) {
    if (this.stopped || this.navigating) return false;
    if (direction < 0) this.recordCurrentSelection();
    this.navigating = true;
    const previous = this.history.index;
    try {
      for (let i = previous + direction; i >= 0 && i < this.history.entries.length; i += direction) {
        if (await this.visit(this.history.entries[i])) { this.history.index = i; this.changed(); return true; }
        if (this.stopped) return false;
      }
      new Notice(direction < 0 ? 'At start of canvas jumplist' : 'At end of canvas jumplist');
      return false;
    } finally {
      const target = selectedTarget(this.app.workspace);
      this.selectionSignature = target ? JSON.stringify(target) : '';
      this.navigating = false;
    }
  }
  back() { return this.navigate(-1); }
  forward() { return this.navigate(1); }
  async goTo(index) {
    if (this.stopped || this.navigating || !this.history.entries[index]) return false;
    this.navigating = true;
    try {
      if (!await this.visit(this.history.entries[index])) return false;
      this.history.index = index; this.changed(); return true;
    } finally {
      const target = selectedTarget(this.app.workspace);
      this.selectionSignature = target ? JSON.stringify(target) : '';
      this.navigating = false;
    }
  }
  zoomAndRecord() {
    this.recordCurrentSelection();
    this.app.workspace.activeLeaf?.view?.canvas?.zoomToSelection?.();
  }
  async openPanel() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }
}
module.exports = CanvasJumplistPlugin;
