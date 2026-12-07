const { Notice, Plugin } = require('obsidian');
const NativeVimSurroundSettingTab = require('./settings-tab');
const { installSurround, supportsSurround } = require('./vim-surround');

module.exports = class NativeVimSurround extends Plugin {
    onload() {
        this.enabled = true;
        this.addSettingTab(new NativeVimSurroundSettingTab(this.app, this));
        if (this.initialize()) return;
        this.app.workspace.onLayoutReady(() => {
            if (this.enabled && !this.initialize()) {
                new Notice('Native Vim Surround could not initialize. The Obsidian Vim API is unavailable.');
            }
        });
    }

    initialize() {
        const vim = window.CodeMirrorAdapter?.Vim;
        if (!supportsSurround(vim)) return false;
        this.surround = installSurround(vim);
        this.registerEditorExtension(this.surround.extension);
        return true;
    }

    onunload() {
        this.enabled = false;
        this.surround?.dispose();
        this.surround = undefined;
    }
};
