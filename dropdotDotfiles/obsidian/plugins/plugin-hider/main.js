const { Modal, Notice, Plugin, setIcon } = require('obsidian');

const BUILT_IN_TAGS = ['Hidden', 'Favorites'];
const HIDDEN_TAG = 'hidden';
const ROW_FILTER_CLASS = 'plugin-hider-row-filtered';

function tagKey(name) {
    return name.trim().toLowerCase();
}

function tagCatalog(settings) {
    return [...BUILT_IN_TAGS, ...settings.customTags];
}

function pluginLabel(text) {
    return text.replace(/\s+/g, ' ').trim();
}

function matchManifestId(label, manifests) {
    const normalized = pluginLabel(label).toLowerCase();
    let bestScore = 0;
    let bestId;
    for (const manifest of Object.values(manifests || {})) {
        if (!manifest?.id || !manifest.name) continue;
        const name = pluginLabel(manifest.name).toLowerCase();
        const version = String(manifest.version || '').toLowerCase();
        const author = pluginLabel(manifest.author || '').toLowerCase();
        let score = 0;
        if (normalized === name) {
            score = 5;
        } else if (normalized.startsWith(name + ' v')) {
            const details = normalized.slice(name.length + 2).match(/^([^ ]+)(?: by (.+))?$/);
            if (details) {
                const [, rowVersion, rowAuthor] = details;
                score = 1 + Number(rowVersion === version) + 2 * Number(Boolean(rowAuthor && rowAuthor === author));
            }
        }
        if (score > bestScore) {
            bestScore = score;
            bestId = manifest.id;
        } else if (score && score === bestScore) {
            bestId = undefined;
        }
    }
    return bestId;
}

function pluginKey(label, manifests) {
    const id = matchManifestId(label, manifests);
    return id ? 'id:' + id : 'label:' + label;
}

function resolveLegacyLabels(pluginTags, manifests) {
    let changed = false;
    for (const [key, tags] of Object.entries(pluginTags)) {
        if (!key.startsWith('label:')) continue;
        const id = matchManifestId(key.slice('label:'.length), manifests);
        if (!id) continue;
        const target = 'id:' + id;
        pluginTags[target] = [...new Set([...(pluginTags[target] || []), ...tags])];
        delete pluginTags[key];
        changed = true;
    }
    return changed;
}

function restoreSettings(data) {
    const { hiddenPlugins, favoritePlugins, activeFilter, ...saved } = data || {};
    const needsMigration = Boolean(data && data.tagSettingsVersion !== 1);
    const settings = {
        customTags: [],
        pluginTags: {},
        selectedTags: [],
        matchMode: 'any',
        hideHidden: true,
        savedProfiles: {},
        ...saved,
        tagSettingsVersion: 1
    };
    if (needsMigration) {
        // Keep unmatched legacy labels so a later install can recover their tags.
        for (const [labels, tag] of [[hiddenPlugins, HIDDEN_TAG], [favoritePlugins, 'favorites']]) {
            if (!Array.isArray(labels)) continue;
            for (const label of labels) {
                if (typeof label !== 'string' || !label.trim()) continue;
                const key = 'label:' + pluginLabel(label);
                settings.pluginTags[key] = [...new Set([...(settings.pluginTags[key] || []), tag])];
            }
        }
        settings.hideHidden = !['all', 'show-hidden', 'favorites'].includes(activeFilter);
        settings.selectedTags = {
            'show-hidden': [HIDDEN_TAG],
            favorites: ['favorites']
        }[activeFilter] || [];
    }
    return { settings, needsMigration };
}

function element(parent, tag, className, text) {
    const child = parent.ownerDocument.createElement(tag);
    if (className) child.className = className;
    if (text) child.textContent = text;
    parent.appendChild(child);
    return child;
}

function button(parent, label, onClick, className) {
    const control = element(parent, 'button', className, label);
    control.type = 'button';
    control.addEventListener('click', onClick);
    return control;
}

function checkbox(parent, label, onChange) {
    const wrapper = element(parent, 'label', 'plugin-hider-checkbox');
    const input = element(wrapper, 'input');
    input.type = 'checkbox';
    wrapper.appendChild(parent.ownerDocument.createTextNode(label));
    input.addEventListener('change', () => onChange(input.checked));
    return input;
}

class PluginTagPicker extends Modal {
    constructor(app, label, names, assignedTags, { create, apply, close }) {
        super(app);
        this.pluginLabel = label;
        this.names = new Map(names.map(name => [tagKey(name), name]));
        this.assignedTags = new Set(assignedTags);
        this.createTag = create;
        this.applyTags = apply;
        this.onDismiss = close;
    }

    onOpen() {
        this.titleEl.textContent = 'Tags for ' + this.pluginLabel;
        const list = element(this.contentEl, 'div', 'plugin-hider-picker-tags');
        for (const [key, name] of this.names) this.addTagOption(list, key, name);

        const form = element(this.contentEl, 'form', 'plugin-hider-create-tag');
        const input = element(form, 'input');
        input.type = 'text';
        input.placeholder = 'New tag name';
        input.setAttribute('aria-label', 'New tag name');
        const create = element(form, 'button', null, 'Create tag');
        create.type = 'submit';
        form.addEventListener('submit', event => {
            event.preventDefault();
            const name = input.value.trim();
            if (!name) return;
            const key = tagKey(name);
            if (!this.names.has(key)) {
                this.names.set(key, name);
                this.addTagOption(list, key, name);
                this.createTag(name);
            }
            input.value = '';
            input.focus();
        });

        const actions = element(this.contentEl, 'div', 'modal-button-container');
        button(actions, 'Cancel', () => this.close());
        button(actions, 'Apply', () => {
            this.applyTags([...this.assignedTags]);
            this.close();
        }, 'mod-cta');
    }

    addTagOption(list, key, name) {
        const option = checkbox(list, name, checked => {
            if (checked) this.assignedTags.add(key);
            else this.assignedTags.delete(key);
        });
        option.value = key;
        option.checked = this.assignedTags.has(key);
    }

    onClose() {
        this.contentEl.replaceChildren();
        this.onDismiss();
    }
}

class PluginHider extends Plugin {
    async onload() {
        this.unloaded = false;
        const { settings, needsMigration } = restoreSettings(await this.loadData());
        if (this.unloaded) return;
        this.settings = settings;
        this.saveQueue = Promise.resolve();
        this.observer = new MutationObserver(() => this.refresh());
        const resolvedLabels = resolveLegacyLabels(settings.pluginTags, this.app.plugins?.manifests);
        if (needsMigration || resolvedLabels) void this.saveSettings();
        this.refresh();
    }

    onunload() {
        this.unloaded = true;
        this.observer?.disconnect();
        this.unmountPanel();
    }

    saveSettings() {
        const snapshot = JSON.parse(JSON.stringify(this.settings));
        this.saveQueue = this.saveQueue.then(async () => {
            try {
                await this.saveData(snapshot);
                return true;
            } catch (error) {
                console.error('Plugin Hider could not save settings', error);
                new Notice('Could not save Plugin Hider settings.');
                return false;
            }
        });
        return this.saveQueue;
    }

    findInstalledSection() {
        const modal = document.querySelector('.modal.mod-settings');
        const activeTab = modal?.querySelector('.vertical-tab-nav-item.is-active');
        if (!activeTab || pluginLabel(activeTab.innerText || activeTab.textContent) !== 'Community plugins') return null;
        const content = modal.querySelector('.vertical-tab-content-container');
        const heading = Array.from(content?.querySelectorAll('.setting-item-heading') || []).find(item => {
            const name = item.querySelector('.setting-item-name');
            return name && pluginLabel(name.innerText || name.textContent) === 'Installed plugins';
        });
        return heading || null;
    }

    refresh() {
        if (this.unloaded) return;
        this.observer.disconnect();
        try {
            const heading = this.findInstalledSection();
            if (this.panel?.heading !== heading) {
                this.unmountPanel();
                if (heading) this.mountPanel(heading);
            }
            if (!this.panel) return;
            const manifests = this.app.plugins?.manifests;
            if (resolveLegacyLabels(this.settings.pluginTags, manifests)) void this.saveSettings();
            this.renderFilters();
            this.renderRows(manifests);
        } finally {
            if (!this.unloaded) this.observer.observe(document.body, { childList: true, subtree: true });
        }
    }

    mountPanel(heading) {
        const container = heading.parentElement;
        const toolbar = document.createElement('div');
        toolbar.className = 'plugin-hider-main-container';
        heading.after(toolbar);
        const filters = element(toolbar, 'div', 'plugin-hider-filter-container');
        const tagFilters = element(filters, 'div', 'plugin-hider-tag-filters');
        tagFilters.setAttribute('role', 'group');
        tagFilters.setAttribute('aria-label', 'Filter plugins by tag');
        const match = button(filters, 'Match any', () => {
            this.settings.matchMode = this.settings.matchMode === 'any' ? 'all' : 'any';
            this.updateTags();
        }, 'plugin-hider-match-mode');
        match.setAttribute('aria-label', 'Match all selected tags');
        const hide = checkbox(filters, 'Hide Hidden', checked => {
            this.settings.hideHidden = checked;
            if (checked) this.settings.selectedTags = this.settings.selectedTags.filter(tag => tag !== HIDDEN_TAG);
            this.updateTags();
        });
        this.panel = { container, heading, toolbar, tagFilters, match, hide, rows: new Map(), filterNames: [] };
        this.mountProfiles(toolbar);
        this.panel.empty = element(toolbar, 'div', 'plugin-hider-empty', 'No installed plugins match these filters.');
        this.panel.empty.setAttribute('role', 'status');
        this.panel.empty.hidden = true;
    }

    unmountPanel() {
        this.tagPicker?.close();
        if (!this.panel) return;
        for (const row of this.panel.rows.values()) this.removeRow(row);
        this.panel.toolbar.remove();
        this.panel = null;
    }

    renderFilters() {
        const panel = this.panel;
        const names = tagCatalog(this.settings);
        if (names.length !== panel.filterNames.length || names.some((name, index) => name !== panel.filterNames[index])) {
            panel.filterNames = names;
            panel.tagFilters.replaceChildren();
            button(panel.tagFilters, 'All plugins', () => {
                this.settings.selectedTags = [];
                this.updateTags();
            }).dataset.tagKey = '';
            for (const name of names) {
                const key = tagKey(name);
                button(panel.tagFilters, name, () => this.toggleFilterTag(key)).dataset.tagKey = key;
            }
        }
        const { selectedTags, hideHidden, matchMode } = this.settings;
        for (const control of panel.tagFilters.children) {
            const key = control.dataset.tagKey;
            control.setAttribute('aria-pressed', String(key ? selectedTags.includes(key) : selectedTags.length === 0));
        }
        panel.hide.checked = hideHidden;
        const matchLabel = matchMode === 'all' ? 'Match all' : 'Match any';
        if (panel.match.textContent !== matchLabel) panel.match.textContent = matchLabel;
        panel.match.setAttribute('aria-pressed', String(matchMode === 'all'));
    }

    toggleFilterTag(key) {
        const selected = new Set(this.settings.selectedTags);
        if (selected.has(key)) {
            selected.delete(key);
        } else {
            selected.add(key);
            if (key === HIDDEN_TAG) this.settings.hideHidden = false;
        }
        this.settings.selectedTags = [...selected];
        this.updateTags();
    }

    updateTags() {
        void this.saveSettings();
        this.refresh();
    }

    getInstalledRows() {
        const { heading, container, rows: mountedRows } = this.panel;
        const items = Array.from(container.querySelectorAll('.setting-item'));
        const rows = [];
        for (const item of items.slice(items.indexOf(heading) + 1)) {
            if (item.classList.contains('setting-item-heading')) break;
            const name = item.querySelector('.setting-item-name');
            const control = item.querySelector('.setting-item-control');
            const toggle = control?.querySelector('.checkbox-container');
            if (!name || !toggle) continue;
            const nameText = name.textContent;
            const record = mountedRows.get(item);
            let label;
            if (record?.name === name && record.nameText === nameText) {
                label = record.label;
            } else {
                // A hidden row's innerText can combine the name, version and author without spaces.
                const filtered = item.classList.contains(ROW_FILTER_CLASS);
                if (filtered) item.classList.remove(ROW_FILTER_CLASS);
                label = pluginLabel(name.innerText || nameText);
                if (filtered) item.classList.add(ROW_FILTER_CLASS);
            }
            if (label) rows.push({ item, name, nameText, control, toggle, label });
        }
        return rows;
    }

    renderRows(manifests) {
        const { rows, empty } = this.panel;
        const currentRows = this.getInstalledRows();
        const currentItems = new Set(currentRows.map(row => row.item));
        for (const [item, row] of rows) {
            if (!currentItems.has(item)) {
                this.removeRow(row);
                rows.delete(item);
            }
        }
        const names = tagCatalog(this.settings);
        let anyMatch = false;
        for (const current of currentRows) {
            let row = rows.get(current.item);
            if (row && (row.control !== current.control || row.name !== current.name ||
                row.button.parentElement !== current.control || row.badges.previousElementSibling !== current.name)) {
                this.removeRow(row);
                row = null;
            }
            if (!row) {
                row = this.mountRow(current);
                rows.set(row.item, row);
            }
            row.label = current.label;
            row.nameText = current.nameText;
            row.button.setAttribute('aria-label', 'Edit tags for ' + row.label);
            row.key = pluginKey(row.label, manifests);
            this.renderRowOptions(row, current.toggle);
            const tags = this.settings.pluginTags[row.key] || [];
            const matches = this.matchesFilters(tags);
            row.item.classList.toggle(ROW_FILTER_CLASS, !matches);
            anyMatch ||= matches;
            this.renderRowTags(row, names.filter(name => tags.includes(tagKey(name))));
        }
        empty.hidden = !currentRows.length || anyMatch;
    }

    mountRow(row) {
        row.badges = document.createElement('span');
        row.badges.className = 'plugin-hider-row-tags';
        row.badges.hidden = true;
        row.name.after(row.badges);
        row.tagNames = [];
        row.button = button(row.control, null, () => this.openTagPicker(row), 'plugin-hider-action-button clickable-icon');
        row.button.title = 'Edit plugin tags';
        setIcon(row.button, 'tags');
        return row;
    }

    renderRowOptions(row, toggle) {
        const settings = this.app.setting;
        row.pluginId = row.item.dataset.pluginId || (row.key.startsWith('id:') ? row.key.slice(3) : null);
        const hasOptions = row.pluginId && typeof settings?.openTabById === 'function' &&
            this.app.plugins?.getPlugin?.(row.pluginId) && settings.pluginTabs?.some(tab => tab.id === row.pluginId);
        if (!hasOptions) {
            row.optionsButton?.remove();
            row.optionsButton = null;
            return;
        }
        if (row.optionsButton?.parentElement !== row.control) {
            row.optionsButton = button(row.control, null, () => settings.openTabById(row.pluginId),
                'plugin-hider-action-button clickable-icon');
            row.optionsButton.title = 'Options';
            setIcon(row.optionsButton, 'settings');
            toggle.before(row.optionsButton);
        }
        row.optionsButton.setAttribute('aria-label', 'Options for ' + row.label);
    }

    renderRowTags(row, names) {
        if (names.length === row.tagNames.length && names.every((name, index) => name === row.tagNames[index])) return;
        row.tagNames = names;
        row.badges.replaceChildren();
        for (const name of names) element(row.badges, 'span', 'plugin-hider-tag-chip', name);
        row.badges.hidden = names.length === 0;
    }

    removeRow(row) {
        row.item.classList.remove(ROW_FILTER_CLASS);
        row.badges.remove();
        row.button.remove();
        row.optionsButton?.remove();
    }

    matchesFilters(tags) {
        const { hideHidden, selectedTags, matchMode } = this.settings;
        if (hideHidden && tags.includes(HIDDEN_TAG)) return false;
        if (selectedTags.length === 0) return true;
        return matchMode === 'all'
            ? selectedTags.every(tag => tags.includes(tag))
            : selectedTags.some(tag => tags.includes(tag));
    }

    openTagPicker(row) {
        this.tagPicker?.close();
        const { label, key } = row;
        this.tagPicker = new PluginTagPicker(
            this.app, label, tagCatalog(this.settings), this.settings.pluginTags[key] || [],
            {
                create: name => {
                    this.settings.customTags.push(name);
                    this.updateTags();
                },
                apply: tags => {
                    const currentKey = key.startsWith('id:') ? key : pluginKey(label, this.app.plugins?.manifests);
                    delete this.settings.pluginTags[key];
                    if (tags.length) this.settings.pluginTags[currentKey] = tags;
                    else delete this.settings.pluginTags[currentKey];
                    this.updateTags();
                },
                close: () => { this.tagPicker = null; }
            }
        );
        this.tagPicker.open();
    }

    mountProfiles(toolbar) {
        const profiles = element(toolbar, 'div', 'plugin-hider-profile-manager');
        const select = element(profiles, 'select', 'dropdown');
        select.setAttribute('aria-label', 'Saved plugin profiles');
        const updateOptions = (selected = '') => {
            select.replaceChildren();
            element(select, 'option', null, '-- Select Profile --').value = '';
            for (const name of Object.keys(this.settings.savedProfiles)) {
                element(select, 'option', null, name).value = name;
            }
            select.value = selected;
        };
        updateOptions();

        button(profiles, 'Load', () => {
            const name = select.value;
            const saved = this.settings.savedProfiles[name];
            if (!name || !Array.isArray(saved)) return;
            const enabled = new Set(saved.map(pluginLabel));
            for (const { label, toggle } of this.getInstalledRows()) {
                if (toggle.classList.contains('is-enabled') !== enabled.has(label)) toggle.click();
            }
            new Notice(`Profile "${name}" loaded!`);
        });

        button(profiles, 'Delete', async () => {
            const name = select.value;
            if (!name) return;
            delete this.settings.savedProfiles[name];
            updateOptions();
            if (await this.saveSettings()) new Notice(`Profile "${name}" deleted.`);
        });

        const input = element(profiles, 'input');
        input.type = 'text';
        input.placeholder = 'Profile name...';
        input.setAttribute('aria-label', 'Profile name');
        input.spellcheck = false;

        button(profiles, 'Save', async () => {
            const name = input.value.trim();
            if (!name) {
                new Notice('Please enter a profile name.');
                return;
            }
            const enabled = this.getInstalledRows()
                .filter(row => row.toggle.classList.contains('is-enabled'))
                .map(row => row.label);
            this.settings.savedProfiles = { ...this.settings.savedProfiles, [name]: enabled };
            updateOptions(name);
            input.value = '';
            if (await this.saveSettings()) new Notice(`Profile "${name}" saved!`);
        });
    }
}

module.exports = PluginHider;
