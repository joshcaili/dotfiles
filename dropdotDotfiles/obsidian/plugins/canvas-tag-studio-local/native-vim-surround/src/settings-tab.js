const { MarkdownRenderer, PluginSettingTab } = require('obsidian');
const usageGuide = require('./usage-guide');

module.exports = class NativeVimSurroundSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Native Vim Surround' });

        const guide = containerEl.createDiv({ cls: 'native-vim-surround-guide' });
        MarkdownRenderer.render(this.app, usageGuide, guide, '', this);
    }
};
