const { placeholder } = require("@codemirror/view");
const { TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE } = require("../../views/CardGalleryView.js");
const { randomUUID: savedGalleryUUID } = require("crypto");
const { normalizeGallerySettings, uniqueGalleryName, syncSavedPreviewGalleryCommands, openPreviewGallery } = require("../saved-preview-gallery-commands.js");
const { savedAddTagCommandName, createSavedAddTagCommandDefinition, syncSavedAddTagCommands } = require("../saved-add-tag-commands.js");
const {
  savedAddRelationCommandName,
  createSavedAddRelationCommandDefinition,
  syncSavedAddRelationCommands
} = require("../saved-add-relation-commands.js");
const { SimpleTextInputModal } = require("../../modals/react-modals.js");
var import_obsidian = require("obsidian");

/** Owns this workflow; state and public compatibility methods remain on the plugin. */
class SavedCommandController {
  constructor(plugin) { this.plugin = plugin; }

  syncSavedAddTagCommands() {
    const plugin = this.plugin;
    plugin._savedAddTagCommandIds = syncSavedAddTagCommands(plugin, plugin._savedAddTagCommandIds);
  }

  async saveSavedAddTagCommandSelection(selection, existingId = null) {
    const plugin = this.plugin;
    const existing = existingId == null
      ? null
      : (plugin.savedAddTagCommands || []).find((definition) => definition.id === existingId) || null;
    const definition = createSavedAddTagCommandDefinition(selection, plugin.savedAddTagCommands, {
      id: existing ? existing.id : null,
      name: existing ? existing.name : null,
      excludeId: existing ? existing.id : null
    });
    if (!definition) return null;
    if (existing) {
      plugin.savedAddTagCommands = plugin.savedAddTagCommands.map((item) => item.id === existing.id ? definition : item);
    } else {
      plugin.savedAddTagCommands = [...plugin.savedAddTagCommands, definition];
    }
    await plugin.saveSettings();
    plugin.syncSavedAddTagCommands();
    return definition;
  }

  beginSavedAddTagCommandFactory(existingId = null, onComplete = null) {
    const plugin = this.plugin;
    const existing = existingId == null
      ? null
      : (plugin.savedAddTagCommands || []).find((definition) => definition.id === existingId) || null;
    if (existingId != null && !existing) {
      new import_obsidian.Notice("That saved Add-Tag command no longer exists.");
      return false;
    }
    plugin._openGlobalTagAddTagPicker({
      repeat: false,
      onSelection: async (selection) => {
        const definition = await plugin.saveSavedAddTagCommandSelection(selection, existing ? existing.id : null);
        if (!definition) return false;
        if (typeof onComplete === "function") onComplete(definition);
        return {
          message: existing
            ? `Updated saved command \"${definition.name}\".`
            : `Created saved command \"${definition.name}\".`
        };
      }
    });
    return true;
  }

  async runSavedAddTagCommand(id, targets = this.plugin.getGlobalTagAddTargets()) {
    const plugin = this.plugin;
    const definition = (plugin.savedAddTagCommands || []).find((item) => item.id === id);
    if (!definition) {
      new import_obsidian.Notice("That saved Add-Tag command no longer exists.");
      return false;
    }
    if (!targets.length) {
      new import_obsidian.Notice("Select at least one graph node, canvas node, or gallery card.");
      return false;
    }
    const result = await plugin.applyGlobalTagAddSelectionToTargets(definition, targets);
    if (!result.ok) {
      new import_obsidian.Notice(result.message || `Could not add tag \"${definition.tagName}\" to the selected nodes.`);
      return false;
    }
    new import_obsidian.Notice(result.message);
    plugin.refreshSidebarViews();
    plugin.refreshFullGraphPages();
    return true;
  }

  async renameSavedAddTagCommand(id, requestedName) {
    const plugin = this.plugin;
    const current = (plugin.savedAddTagCommands || []).find((item) => item.id === id);
    const desired = String(requestedName || "").trim();
    if (!current || !desired) return false;
    if (savedAddTagCommandName(desired, current.tagName) !== desired) {
      new import_obsidian.Notice("Generated command names follow their target tag. Use Reconfigure to change the tag, or enter a custom name.");
      return false;
    }
    const names = new Set(plugin.savedAddTagCommands
      .filter((item) => item.id !== id)
      .map((item) => String(item.name || "").trim().toLocaleLowerCase()));
    let name = desired;
    if (names.has(name.toLocaleLowerCase())) {
      let suffix = 2;
      while (names.has(`${desired} (${suffix})`.toLocaleLowerCase())) suffix += 1;
      name = `${desired} (${suffix})`;
    }
    plugin.savedAddTagCommands = plugin.savedAddTagCommands.map((item) => item.id === id ? { ...item, name } : item);
    await plugin.saveSettings();
    plugin.syncSavedAddTagCommands();
    return true;
  }

  promptRenameSavedAddTagCommand(id, onComplete = null) {
    const plugin = this.plugin;
    const definition = (plugin.savedAddTagCommands || []).find((item) => item.id === id);
    if (!definition) return false;
    new SimpleTextInputModal(plugin.app, {
      title: "Rename saved Add-Tag command",
      initialValue: definition.name,
      placeholder: "Command name",
      onSubmit: async (name) => {
        const renamed = await plugin.renameSavedAddTagCommand(id, name);
        if (renamed && typeof onComplete === "function") onComplete();
      }
    }).open();
    return true;
  }

  async deleteSavedAddTagCommand(id) {
    const plugin = this.plugin;
    const before = plugin.savedAddTagCommands.length;
    plugin.savedAddTagCommands = plugin.savedAddTagCommands.filter((item) => item.id !== id);
    if (plugin.savedAddTagCommands.length === before) return false;
    await plugin.saveSettings();
    plugin.syncSavedAddTagCommands();
    return true;
  }

  syncSavedPreviewGalleryCommands() {
    const plugin = this.plugin;
    plugin._savedPreviewGalleryCommandIds = syncSavedPreviewGalleryCommands(plugin, plugin._savedPreviewGalleryCommandIds);
  }

  openSavedPreviewGallery(id = null, destination = 'tab') {
    const plugin = this.plugin;
    return openPreviewGallery(plugin, id, destination);
  }

  async savePreviewGalleryCommand(requestedName, id = null) {
    const plugin = this.plugin;
    const existing = plugin.savedPreviewGalleries.find(row => row.id === id);
    if (id && !existing) return false;
    const name = uniqueGalleryName(requestedName, plugin.savedPreviewGalleries, id);
    if (!name) {
      new import_obsidian.Notice("Enter a name for the saved preview gallery.");
      return false;
    }
    if (existing) existing.name = name;
    else plugin.savedPreviewGalleries.push({ id: savedGalleryUUID(), name, searchQuery: "", settings: normalizeGallerySettings(plugin) });
    await plugin.saveSettings();
    plugin.syncSavedPreviewGalleryCommands();
    for (const leaf of plugin.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
      if (leaf.view.savedGalleryId === id) leaf.updateHeader?.();
    }
    return true;
  }

  promptSavedPreviewGalleryCommand(id = null, onComplete = null) {
    const plugin = this.plugin;
    const existing = plugin.savedPreviewGalleries.find(row => row.id === id);
    if (id && !existing) return false;
    new SimpleTextInputModal(plugin.app, {
      title: existing ? "Rename saved preview gallery" : "Create saved preview gallery command",
      initialValue: existing?.name || "", placeholder: "Gallery name",
      onSubmit: async name => {
        if (await plugin.savePreviewGalleryCommand(name, id)) onComplete?.();
      }
    }).open();
    return true;
  }

  async deleteSavedPreviewGalleryCommand(id) {
    const plugin = this.plugin;
    const definition = plugin.savedPreviewGalleries.find(row => row.id === id);
    if (!definition) return false;
    for (const leaf of plugin.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
      if (leaf.view.savedGalleryId === id) leaf.view.detachSavedGallery();
    }
    plugin.savedPreviewGalleries = plugin.savedPreviewGalleries.filter(row => row.id !== id);
    await plugin.saveSettings();
    plugin.syncSavedPreviewGalleryCommands();
    return true;
  }

  syncSavedAddRelationCommands() {
    const plugin = this.plugin;
    plugin._savedAddRelationCommandIds = syncSavedAddRelationCommands(plugin, plugin._savedAddRelationCommandIds);
  }

  async saveSavedAddRelationCommandSelection(edgeLabel, existingId = null) {
    const plugin = this.plugin;
    const existing = (plugin.savedAddRelationCommands || []).find(item => item.id === existingId);
    if (existingId != null && !existing) return null;
    const definition = createSavedAddRelationCommandDefinition(edgeLabel, plugin.savedAddRelationCommands, {
      id: existing?.id, name: existing?.name
    });
    if (!definition) return null;
    plugin.savedAddRelationCommands = existing
      ? plugin.savedAddRelationCommands.map(item => item.id === existing.id ? definition : item)
      : [...plugin.savedAddRelationCommands, definition];
    await plugin.saveSettings();
    plugin.syncSavedAddRelationCommands();
    return definition;
  }

  beginSavedAddRelationCommandFactory(existingId = null, onComplete = null) {
    const plugin = this.plugin;
    const existing = (plugin.savedAddRelationCommands || []).find(item => item.id === existingId);
    if (existingId != null && !existing) {
      new import_obsidian.Notice("That saved Add-Relation command no longer exists.");
      return false;
    }
    // Local edgeLabel keeps command creation separate from the Global default.
    plugin._openGlobalTagAddEdgePicker({
      edgeLabel: existing?.edgeLabel ?? plugin.getGlobalTagAddEntryEdgeLabel(),
      onEdgeChosen: async edgeLabel => {
        const definition = await plugin.saveSavedAddRelationCommandSelection(edgeLabel, existingId);
        if (!definition) return;
        onComplete?.(definition);
        new import_obsidian.Notice(`${existing ? "Updated" : "Created"} saved command "${definition.name}".`);
      }
    }, () => {});
    return true;
  }

  runSavedAddRelationCommand(id) {
    const plugin = this.plugin;
    const definition = (plugin.savedAddRelationCommands || []).find(item => item.id === id);
    if (!definition) {
      new import_obsidian.Notice("That saved Add-Relation command no longer exists.");
      return false;
    }
    const { changeSelectedEdgeRelation } = require("../../domain/services/selected-edge-relation.js");
    const changedEdge = changeSelectedEdgeRelation(plugin, definition.edgeLabel);
    if (changedEdge !== null) {
      if (!changedEdge.ok) new import_obsidian.Notice(changedEdge.message);
      return changedEdge.ok;
    }
    const targets = plugin.getGlobalTagAddTargets();
    if (!targets.length) {
      new import_obsidian.Notice("Select at least one graph node, canvas node, or gallery card.");
      return false;
    }
    plugin.openGlobalTagAddPicker({ targets, edgeLabel: definition.edgeLabel, fixedRelation: true });
    return true;
  }

  async renameSavedAddRelationCommand(id, requestedName) {
    const plugin = this.plugin;
    const current = plugin.savedAddRelationCommands.find(item => item.id === id);
    const desired = String(requestedName || "").trim();
    if (!current || !desired) return false;
    if (savedAddRelationCommandName(desired, current.edgeLabel) !== desired) {
      new import_obsidian.Notice("Generated command names follow their relation. Use Reconfigure to change the relation, or enter a custom name.");
      return false;
    }
    const names = new Set(plugin.savedAddRelationCommands.filter(item => item.id !== id)
      .map(item => item.name.toLocaleLowerCase()));
    let name = desired, suffix = 2;
    while (names.has(name.toLocaleLowerCase())) name = `${desired} (${suffix++})`;
    plugin.savedAddRelationCommands = plugin.savedAddRelationCommands.map(item => item.id === id ? { ...item, name } : item);
    await plugin.saveSettings();
    plugin.syncSavedAddRelationCommands();
    return true;
  }

  promptRenameSavedAddRelationCommand(id, onComplete = null) {
    const plugin = this.plugin;
    const definition = plugin.savedAddRelationCommands.find(item => item.id === id);
    if (!definition) return false;
    new SimpleTextInputModal(plugin.app, {
      title: "Rename saved Add-Relation command", initialValue: definition.name, placeholder: "Command name",
      onSubmit: async name => {
        if (await plugin.renameSavedAddRelationCommand(id, name)) onComplete?.();
      }
    }).open();
    return true;
  }

  async deleteSavedAddRelationCommand(id) {
    const plugin = this.plugin;
    const before = plugin.savedAddRelationCommands.length;
    plugin.savedAddRelationCommands = plugin.savedAddRelationCommands.filter(item => item.id !== id);
    if (plugin.savedAddRelationCommands.length === before) return false;
    await plugin.saveSettings();
    plugin.syncSavedAddRelationCommands();
    return true;
  }
}

module.exports = { SavedCommandController };
