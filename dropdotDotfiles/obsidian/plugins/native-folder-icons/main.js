'use strict';

const obsidian = require('obsidian');

// Simple monkey-patching helper
function around(obj, factories) {
    const removals = Object.keys(factories).map(key => {
        const original = obj[key];
        const factory = factories[key];
        const replacement = factory(original);
        obj[key] = replacement;
        return () => {
            if (obj[key] === replacement) obj[key] = original;
        };
    });
    return () => removals.forEach(fn => fn());
}

class NativeFolderIconsPlugin extends obsidian.Plugin {
    async onload() {
        console.log('Native Folder Icons: Loading');
        this.iconCache = new Map();

        // Patch SuggestModal to identify and enhance the Move File modal
        this.register(around(obsidian.SuggestModal.prototype, {
            open(old) {
                return function() {
                    const self = this;
                    const originalRender = this.renderSuggestion;

                    this.renderSuggestion = (match, el) => {
                        originalRender.call(self, match, el);

                        // Identify if this is a folder suggestion (common in Move File modal)
                        const item = match.item;
                        if (item && (item instanceof obsidian.TFolder || (typeof item === 'object' && item.path && !item.extension))) {
                            const path = item.path;
                            const plugin = app.plugins.plugins['native-folder-icons'];
                            if (plugin) {
                                plugin.enhanceSuggestion(path, el);
                            }
                        }
                    };

                    return old.call(this);
                };
            }
        }));
    }

    async enhanceSuggestion(vaultPath, el) {
        const iconData = await this.getNativeIcon(vaultPath);
        if (iconData && !el.querySelector('.native-folder-icon')) {
            const img = document.createElement('img');
            img.src = iconData;
            img.className = 'native-folder-icon';
            el.prepend(img);
        }
    }

    async getNativeIcon(vaultPath) {
        if (this.iconCache.has(vaultPath)) return this.iconCache.get(vaultPath);

        try {
            const electron = require('electron');
            const pathModule = require('path');
            const fs = require('fs');
            
            const fullPath = pathModule.join(this.app.vault.adapter.getBasePath(), vaultPath);
            
            // On macOS, check if it exists
            if (!fs.existsSync(fullPath)) return null;

            // Use Electron's nativeImage to get the icon
            // Note: getFileIcon is usually on the app object in the main process.
            // In the renderer, we might need to use createThumbnailFromPath if available.
            
            let dataUrl = null;
            
            // Strategy 1: createThumbnailFromPath (Modern Electron)
            if (electron.nativeImage.createThumbnailFromPath) {
                try {
                    const nativeImg = await electron.nativeImage.createThumbnailFromPath(fullPath, { width: 32, height: 32 });
                    dataUrl = nativeImg.toDataURL();
                } catch (e) {}
            }

            // Strategy 2: Fallback to a generic folder icon if custom fails, 
            // but we really want the custom one. 
            // In Obsidian, we can try to reach the main process's app.getFileIcon via ipcRenderer if we knew the channel.
            // However, createThumbnailFromPath usually works for native icons on macOS.

            if (dataUrl) {
                this.iconCache.set(vaultPath, dataUrl);
                return dataUrl;
            }
        } catch (err) {
            // console.error('Native Folder Icons: Error getting icon', err);
        }
        return null;
    }

    onunload() {
        console.log('Native Folder Icons: Unloading');
    }
}

module.exports = NativeFolderIconsPlugin;
