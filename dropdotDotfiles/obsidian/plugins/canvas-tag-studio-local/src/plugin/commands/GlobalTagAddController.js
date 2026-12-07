const { placeholder } = require("@codemirror/view");
const { draftTagProperties: tagStudioDraftTagProperties } = require("../../domain/services/preset-service");
const { tagStudioSameEntryId } = require("../../domain/utils/relation-utils.js");
const { attachResolvedTagToGraphTarget } = require("../../domain/services/global-tag-add-service.js");
const { TagCommandPaletteModal } = require("../../modals/suggest-modals.js");
var import_obsidian = require("obsidian");
const {
  tagStudioNormalizeTagEntryLabel,
  tagStudioNormalizeGlobalTagAddEdgeLabel,
  tagStudioFormatGlobalTagAddEdgeLabel,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode
} = require("../../domain/relation-labels.js");
const import_canvas_node_index = require("../canvas-node-index.js");
const { TAGSTUDIO_VAULT_FILE_SENTINEL } = require("../../domain/constants.js");

class GlobalTagAddController {
  constructor(plugin) { this.plugin = plugin; }

  getFocusedTagAddTargets() {
    return require("./tag-add-command-context.js").getFocusedTagAddTargets(this.plugin);
  }

  getExistingTagNames() {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled) {
      return [];
    }
    // The Global Add picker filters plugin static list locally as the user types.
    // Load every known tag so names past an arbitrary alphabetical cutoff (for
    // example, `white` in a database with more than 1,000 tags) remain usable.
    // The committed projection already contains names. searchTags decorates
    // every result with hierarchy data that plugin picker never displays.
    const rows = Array.isArray(plugin.db.data?.tags) ? plugin.db.data.tags
      : plugin.db.searchTags?.("", Number.MAX_SAFE_INTEGER) || [];
    const names = [];
    for (const row of rows) {
      const name = row && row.name ? String(row.name).trim() : "";
      if (name) {
        names.push(name);
      }
    }
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b));
  }

  getGlobalTagAddEntryEdgeLabel() {
    const plugin = this.plugin;
    return tagStudioNormalizeGlobalTagAddEdgeLabel(plugin.globalTagAddEntryEdgeLabel);
  }

  getGlobalTagAddEntryEdgeDisplayLabel() {
    const plugin = this.plugin;
    return tagStudioFormatGlobalTagAddEdgeLabel(plugin.getGlobalTagAddEntryEdgeLabel());
  }

  async setGlobalTagAddEntryEdgeLabel(value) {
    const plugin = this.plugin;
    plugin.globalTagAddEntryEdgeLabel = tagStudioNormalizeGlobalTagAddEdgeLabel(value);
    await plugin.saveSettings();
    return plugin.globalTagAddEntryEdgeLabel;
  }

  getGlobalTagAddEdgeTypes() {
    const plugin = this.plugin;
    return plugin.getGlobalRelations().map((group) => group.name).filter((name) => name !== "()");
  }

  resolveGlobalTagAddDraftTag(selection) {
    const plugin = this.plugin;
    const tagName = String(selection && selection.tagName || "").trim();
    const preset = selection && selection.presetName != null ? String(selection.presetName).trim() || null : null;
    const forceNewInstance = !!(selection && selection.forceNewInstance);
    let existing = null;
    if (!forceNewInstance && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.tags)) {
      const matches = plugin.db.data.tags.filter((tag) => tag
        && String(tag.name || "").toLowerCase() === tagName.toLowerCase());
      if (preset) {
        existing = matches.find((tag) => {
          const value = tag.preset != null ? tag.preset : tag.properties && (tag.properties.preset || tag.properties.__preset);
          return String(value || "").trim() === preset;
        }) || null;
      } else {
        existing = matches.find((tag) => {
          const value = tag.preset != null ? tag.preset : tag.properties && (tag.properties.preset || tag.properties.__preset);
          return !String(value || "").trim();
        }) || matches[0] || null;
      }
    }
    return {
      name: tagName,
      id: existing && existing.id != null ? String(existing.id) : null,
      preset,
      forceNewInstance,
      label: existing && existing.label != null ? String(existing.label) : null,
      properties: tagStudioDraftTagProperties(existing && existing.properties),
      propertiesDefined: !!(existing && existing.properties && typeof existing.properties === "object")
    };
  }

  attachResolvedGlobalTagToEntry(entryId, tagId, edgeLabel) {
    const plugin = this.plugin;
    if (!plugin.db || !plugin.db.enabled || !entryId || tagId == null || typeof plugin.db.addTagToEntryById !== "function" || typeof plugin.db.updateEntryTagRecord !== "function") {
      return false;
    }
    const data = plugin.db.data || {};
    const alreadyAttached = (data.tag_entries || []).some((row) =>
      tagStudioSameEntryId(row && row.entry_id, entryId) && String(row && row.tag_id) === String(tagId)
    ) || (data.full_graph && data.full_graph.edges || []).some((row) =>
      row && row.relation_type === "()"
        && tagStudioSameEntryId(row.source_id, entryId)
        && String(row.target_id) === String(tagId)
    );
    const attached = plugin.db.addTagToEntryById(entryId, tagId);
    if (!attached && !alreadyAttached) return false;
    const label = tagStudioNormalizeTagEntryLabel(tagStudioNormalizeGlobalTagAddEdgeLabel(edgeLabel));
    if (!plugin.db.updateEntryTagRecord(entryId, tagId, { label })) {
      return false;
    }
    plugin.addToCanvasJumplistFromEntryId(entryId);
    return true;
  }

  _openGlobalTagAddModal(session, items, onChoose, options) {
    const plugin = this.plugin;
    let advanced = false;
    const onTab = session.fixedRelation ? null : options.onTab;
    const onCancel = options.onCancel || session.onCancel;
    new TagCommandPaletteModal(plugin.app, items, (value, meta) => {
      advanced = true;
      return onChoose(value, meta);
    }, { ...options,
      onTab: onTab ? () => { advanced = true; onTab(); } : void 0,
      instructions: session.fixedRelation
        ? (options.instructions || []).filter(item => item.command !== "Tab") : options.instructions,
      onCancel: () => globalThis.setTimeout(() => { if (!advanced) onCancel?.(); }, 0)
    }).open();
  }

  _globalTagAddSessionEdgeLabel(session) {
    const plugin = this.plugin;
    return session && Object.hasOwn(session, "edgeLabel")
      ? tagStudioNormalizeGlobalTagAddEdgeLabel(session.edgeLabel) : plugin.getGlobalTagAddEntryEdgeLabel();
  }

  _globalTagAddSessionEdgeDisplayLabel(session) {
    const plugin = this.plugin;
    return tagStudioFormatGlobalTagAddEdgeLabel(plugin._globalTagAddSessionEdgeLabel(session));
  }

  openGlobalTagAddPicker(session = {}) {
    const plugin = this.plugin;
    plugin._openGlobalTagAddTagPicker(session);
  }

  _globalTagAddMenuInstructions(session) {
    const plugin = this.plugin;
    return [
      { command: "Enter", purpose: "Select tag" },
      { command: "Shift+Enter", purpose: "Create one typed tag" },
      { command: "Tab", purpose: `Choose edge (${plugin._globalTagAddSessionEdgeDisplayLabel(session)})` },
      { command: "Esc", purpose: "Cancel" }
    ];
  }

  _openGlobalTagAddTagPicker(session) {
    const plugin = this.plugin;
    const existingTags = plugin.getExistingTagNames();
    plugin._openGlobalTagAddModal(session, existingTags, (tagValue, meta) => {
      const tagName = String(tagValue || "").trim();
      if (!tagName) return;
      const isExisting = existingTags.some((name) => name.toLowerCase() === tagName.toLowerCase());
      if (meta && meta.forceCreate) {
        plugin._openGlobalTagAddNewPresetPicker(session, tagName);
      } else if (isExisting) {
        plugin._openGlobalTagAddExistingActionPicker(session, tagName);
      } else {
        plugin._commitGlobalTagAddSelection(session, {
          tagName,
          presetName: null,
          forceNewInstance: false
        });
      }
    }, {
      placeholder: `${session.placeholder || "Add tag to selected node(s)"} — edge: ${plugin._globalTagAddSessionEdgeDisplayLabel(session)}`,
      allowCreate: true,
      allowMultiple: false,
      instructions: plugin._globalTagAddMenuInstructions(session),
      onTab: () => plugin._openGlobalTagAddEdgePicker(session, () => plugin._openGlobalTagAddTagPicker(session))
    });
  }

  _openGlobalTagAddExistingActionPicker(session, tagName) {
    const plugin = this.plugin;
    plugin._openGlobalTagAddModal(session, ["Create new instance/id", "Merge/preset"], (action) => {
      if (action === "Create new instance/id") {
        plugin._commitGlobalTagAddSelection(session, { tagName, presetName: null, forceNewInstance: true });
      } else if (action === "Merge/preset") {
        plugin._openGlobalTagAddExistingPresetPicker(session, tagName);
      }
    }, {
      placeholder: `Action for existing tag "${tagName}" — edge: ${plugin._globalTagAddSessionEdgeDisplayLabel(session)}`,
      allowCreate: false,
      allowMultiple: false,
      instructions: [
        { command: "Enter", purpose: "Select action" },
        { command: "Tab", purpose: `Choose edge (${plugin._globalTagAddSessionEdgeDisplayLabel(session)})` },
        { command: "Esc", purpose: "Cancel" }
      ],
      onTab: () => plugin._openGlobalTagAddEdgePicker(
        session,
        () => plugin._openGlobalTagAddExistingActionPicker(session, tagName)
      )
    });
  }

  _openGlobalTagAddNewPresetPicker(session, tagName) {
    const plugin = this.plugin;
    const choices = [{ kind: "plain", label: "Create plain tag", preset: null }]
      .concat(plugin.getConfiguredTagPresetValues().map((preset) => ({
        kind: "preset",
        label: `Create with preset: ${preset}`,
        preset
      })));
    plugin._openGlobalTagAddModal(session, choices, (choice) => {
      const presetName = choice && typeof choice === "object"
        ? choice.kind === "preset" ? String(choice.preset || "").trim() || null : null
        : String(choice || "").trim() || null;
      plugin._commitGlobalTagAddSelection(session, { tagName, presetName, forceNewInstance: true });
    }, {
      placeholder: `Choose a preset for "${tagName}" — edge: ${plugin._globalTagAddSessionEdgeDisplayLabel(session)}`,
      allowCreate: true,
      allowMultiple: false,
      displayFn: (choice) => choice && choice.label ? choice.label : "",
      instructions: [
        { command: "Enter", purpose: "Create tag with selected option" },
        { command: "Shift+Enter", purpose: "Create tag with typed new preset" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });
  }

  _openGlobalTagAddExistingPresetPicker(session, tagName) {
    const plugin = this.plugin;
    const tags = plugin.db && plugin.db.data && Array.isArray(plugin.db.data.tags) ? plugin.db.data.tags : [];
    const presets = new Set();
    for (const tag of tags) {
      if (!tag || !tag.name || String(tag.name).toLowerCase() !== tagName.toLowerCase()) continue;
      const preset = tag.properties && Object.prototype.hasOwnProperty.call(tag.properties, "preset")
        ? tag.properties.preset
        : tag.properties && Object.prototype.hasOwnProperty.call(tag.properties, "__preset")
          ? tag.properties.__preset
          : tag.preset;
      if (preset != null && String(preset).trim()) presets.add(String(preset).trim());
    }
    plugin._openGlobalTagAddModal(session, Array.from(presets).sort((a, b) => a.localeCompare(b)), (value) => {
      const presetName = String(value || "").trim();
      if (presetName) {
        plugin._commitGlobalTagAddSelection(session, { tagName, presetName, forceNewInstance: false });
      }
    }, {
      placeholder: `Which preset for "${tagName}"? — edge: ${plugin._globalTagAddSessionEdgeDisplayLabel(session)}`,
      allowCreate: true,
      allowMultiple: false,
      instructions: [
        { command: "Enter", purpose: "Use selected preset" },
        { command: "Shift+Enter", purpose: "Create new preset" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });
  }

  _openGlobalTagAddEdgePicker(session, returnToMenu, selected = false) {
    const plugin = this.plugin;
    if (session.fixedRelation) return false;
    const selectedEdge = plugin._globalTagAddSessionEdgeDisplayLabel(session);
    const oneShot = !!(session && typeof session.onEdgeChosen === "function");
    const instructions = oneShot
      ? [
        { command: "Enter", purpose: "Use selected or typed edge" },
        { command: "Shift+Enter", purpose: "Create typed edge" },
        { command: "Esc", purpose: "Cancel" }
      ]
      : selected && tagStudioNormalizeGlobalTagAddEdgeReturnMode(plugin.globalTagAddEdgePickerReturnMode) === "manual"
      ? [
        { command: "Tab", purpose: "Return to tag menu" },
        { command: "Enter", purpose: "Choose a different edge" },
        { command: "Esc", purpose: "Cancel" }
      ]
      : [
        { command: "Enter", purpose: "Use selected or typed edge" },
        { command: "Shift+Enter", purpose: "Create typed edge" },
        { command: "Tab", purpose: "Return to tag menu" },
        { command: "Esc", purpose: "Cancel" }
      ];
    plugin._openGlobalTagAddModal(session, ["()", ...plugin.getGlobalTagAddEdgeTypes()], async (value, meta) => {
      const edgeLabel = meta && meta.empty ? "" : tagStudioNormalizeGlobalTagAddEdgeLabel(value);
      if (session && Object.hasOwn(session, "edgeLabel")) session.edgeLabel = edgeLabel;
      else await plugin.setGlobalTagAddEntryEdgeLabel(edgeLabel);
      if (oneShot) {
        await session.onEdgeChosen(plugin._globalTagAddSessionEdgeLabel(session));
        return;
      }
      if (tagStudioNormalizeGlobalTagAddEdgeReturnMode(plugin.globalTagAddEdgePickerReturnMode) === "automatic") {
        returnToMenu();
      } else {
        plugin._openGlobalTagAddEdgePicker(session, returnToMenu, true);
      }
    }, {
      placeholder: `Edge: ${selectedEdge}${selected ? " — press Tab to return" : ""}`,
      allowCreate: true,
      allowDirectEdit: true,
      allowDirectEditOnlyWhenNoSuggestion: true,
      allowEmpty: true,
      allowMultiple: false,
      instructions,
      onTab: oneShot ? void 0 : () => returnToMenu(),
      onCancel: () => {
        if (oneShot && typeof session.onEdgeCancel === "function") session.onEdgeCancel();
        else session.onCancel?.();
      }
    });
  }

  openGlobalTagAddEdgePickerOnce(onChoose, onCancel) {
    const plugin = this.plugin;
    plugin._openGlobalTagAddEdgePicker({ onEdgeChosen: onChoose, onEdgeCancel: onCancel }, () => {}, false);
  }

  async _commitGlobalTagAddSelection(session, selection) {
    const plugin = this.plugin;
    const tagName = String(selection && selection.tagName || "").trim();
    if (!tagName) return;
    const edgeLabel = plugin._globalTagAddSessionEdgeLabel(session);
    if (session && typeof session.onSelection === "function") {
      let result = false;
      try {
        result = await session.onSelection(Object.assign({}, selection, {
          edgeLabel,
          tagRef: plugin.resolveGlobalTagAddDraftTag(selection)
        }));
      } catch (error) {
        console.error("Canvas Tag Studio: failed to apply Global Add selection", error);
      }
      if (!result || result.ok === false) {
        new import_obsidian.Notice(result?.message || session.failureMessage || `Could not save the selection for "${tagName}".`);
        if (result?.reason === "visible_tag") {
          globalThis.setTimeout(() => plugin._openGlobalTagAddTagPicker(session), 0);
        }
        return;
      }
      new import_obsidian.Notice(result.message || `Added tag "${tagName}" to the preset Entry with edge ${plugin._globalTagAddSessionEdgeDisplayLabel(session)}. Press Esc to stop.`);
      if (session.repeat !== false) {
        globalThis.setTimeout(() => plugin._openGlobalTagAddTagPicker(session), 0);
      }
      return;
    }
    const result = await plugin.applyGlobalTagAddSelectionToTargets(Object.assign({}, selection, { edgeLabel }), session.targets);
    if (!result.ok) {
      new import_obsidian.Notice(result.message || `Could not add tag "${tagName}" to the selected nodes.`);
      return;
    }
    new import_obsidian.Notice(`${result.message} Press Esc to stop.`);
    plugin.refreshSidebarViews();
    plugin.refreshFullGraphPages();
    if (session.repeat !== false) {
      globalThis.setTimeout(() => plugin._openGlobalTagAddTagPicker(session), 0);
    }
  }

  async removeTagsFromTargets(selectedTag, targets) {
    const plugin = this.plugin;
    const sourceDb = plugin.db, inputs = [];
    const initialScope = { connection: sourceDb._lbugConn, path: sourceDb.jsonPath };
    const context = plugin.getActiveCanvasContext();
    for (const target of targets || []) {
      if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) inputs.push({ target });
      else {
        let node = context?.file?.path === target.canvasPath ? context.nodeIndex.get(target.nodeId) : null;
        if (!node) node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
        if (node) inputs.push({ target, node });
      }
    }
    if (plugin.db !== sourceDb || sourceDb._lbugConn !== initialScope.connection
      || sourceDb.jsonPath !== initialScope.path || sourceDb._closed) throw new Error("The active database changed before the tag removal could save.");
    return sourceDb.runGraphEditBatch("Remove tags from selected nodes", staged => {
      const host = Object.create(plugin);
      host.db = staged;
      let updatedCount = 0;
      for (const { target, node } of inputs) {
        if (node && plugin.isIgnoredCanvasNode?.(target.canvasPath, node)) continue;
        const details = staged.getEntryDetails(target.canvasPath, target.nodeId);
        const entryId = target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL ? host.ensureEntryForVaultPdf(target.nodeId)
          : details?.entry?.id;
        if (!entryId) continue;
        const definitions = selectedTag === "all" ? (details || staged.getEntryDetails(target.canvasPath, target.nodeId))?.tags || []
          : [staged._findTagByName(selectedTag)].filter(Boolean);
        let changed = false;
        for (const tag of definitions) changed = staged.removeTagFromEntry(entryId, tag.id) || changed;
        if (changed) updatedCount++;
      }
      return updatedCount || false;
    });
  }

  async applyGlobalTagAddSelectionToTargets(selection, targets) {
    const plugin = this.plugin;
    const tagName = String(selection && selection.tagName || "").trim();
    if (!tagName) return { ok: false, message: "Choose a tag first." };
    if (plugin.db.runGraphEditBatch) {
      const sourceDb = plugin.db, inputs = [];
      const initialScope = { connection: sourceDb._lbugConn, path: sourceDb.jsonPath };
      let context = null;
      try { context = plugin.getActiveCanvasContext(); } catch (_) {}
      for (const target of targets || []) {
        if (!target) continue;
        if (target.targetKind === "graph-node" || target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) inputs.push({ target });
        else {
          let node = context?.file?.path === target.canvasPath ? context.nodeIndex.get(target.nodeId) : null;
          if (!node) node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
          if (node) inputs.push({ target, node });
        }
      }
      if (plugin.db !== sourceDb || sourceDb._lbugConn !== initialScope.connection
        || sourceDb.jsonPath !== initialScope.path || sourceDb._closed) throw new Error("The active database changed before the tag edit could save.");
      const edgeLabel = tagStudioNormalizeGlobalTagAddEdgeLabel(selection?.edgeLabel != null ? selection.edgeLabel : plugin.getGlobalTagAddEntryEdgeLabel());
      const attachedEntries = [];
      const result = sourceDb.runGraphEditBatch("Add tag to selected nodes", staged => {
        const resolved = staged.upsertTagDefinition(tagName, { preset: selection?.presetName || null, forceNewInstance: !!selection?.forceNewInstance });
        if (!resolved) return { ok: false, message: `Failed to ensure tag "${tagName}" exists in the database.` };
        const stagedPlugin = Object.create(plugin);
        stagedPlugin.db = staged;
        const attach = entryId => {
          const attached = staged.addTagToEntryById(entryId, resolved.id);
          const existing = staged.data.tag_entries.some(row => String(row.entry_id) === String(entryId) && String(row.tag_id) === String(resolved.id))
            || staged.data.full_graph.edges.some(row => row.relation_type === "()" && String(row.source_id) === String(entryId) && String(row.target_id) === String(resolved.id));
          if (!attached && !existing) return false;
          if (!staged.updateEntryTagRecord(entryId, resolved.id, { label: edgeLabel })) return false;
          attachedEntries.push(entryId);
          return true;
        };
        let updatedCount = 0;
        for (const { target, node } of inputs) {
          if (target.targetKind === "graph-node") {
            if (attachResolvedTagToGraphTarget({ db: staged, target, tagId: resolved.id, edgeLabel,
              attachToEntry: entryId => attach(entryId) })) updatedCount++;
          } else {
            const entryId = target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL
              ? stagedPlugin.ensureEntryForVaultPdf(target.nodeId)
              : stagedPlugin.ensureEntryForNode(target.canvasPath, node, (0, import_canvas_node_index.getNodeTitle)(node));
            if (entryId && attach(entryId)) updatedCount++;
          }
        }
        return updatedCount ? { ok: true, updatedCount, message: `Added tag "${tagName}" to ${updatedCount} node(s) with edge ${edgeLabel || "()"}.` }
          : { ok: false, message: `Could not add tag "${tagName}" to the selected nodes.` };
      });
      if (result.ok) for (const entryId of attachedEntries) plugin.addToCanvasJumplistFromEntryId?.(entryId);
      return result;
    }
    const resolved = plugin.upsertTagDefinition(tagName, {
      preset: selection && selection.presetName || null,
      forceNewInstance: !!(selection && selection.forceNewInstance)
    });
    if (!resolved || resolved.id == null) {
      return { ok: false, message: `Failed to ensure tag "${tagName}" exists in the database.` };
    }
    let updatedCount = 0;
    let activeContext = null;
    try {
      activeContext = plugin.getActiveCanvasContext();
    } catch (error) {
      // Gallery and sidebar targets can be resolved directly without an open canvas.
    }
    for (const target of targets || []) {
      if (target && target.targetKind === "graph-node") {
        if (attachResolvedTagToGraphTarget({
          db: plugin.db,
          target,
          tagId: resolved.id,
          edgeLabel: selection && selection.edgeLabel != null ? selection.edgeLabel : plugin.getGlobalTagAddEntryEdgeLabel(),
          attachToEntry: (entryId, tagId, label) => plugin.attachResolvedGlobalTagToEntry(entryId, tagId, label)
        })) {
          updatedCount++;
        }
        continue;
      }
      let entryId = null;
      if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
        entryId = plugin.ensureEntryForVaultPdf(target.nodeId);
      } else {
        let node = null;
        if (activeContext && activeContext.file && activeContext.file.path === target.canvasPath) {
          node = activeContext.nodeIndex.get(target.nodeId);
        }
        if (!node) node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
        if (node) {
          entryId = plugin.ensureEntryForNode(target.canvasPath, node, (0, import_canvas_node_index.getNodeTitle)(node));
        }
      }
      if (entryId && plugin.attachResolvedGlobalTagToEntry(entryId, resolved.id, selection && selection.edgeLabel != null ? selection.edgeLabel : plugin.getGlobalTagAddEntryEdgeLabel())) {
        updatedCount++;
      }
    }
    if (!updatedCount) {
      return { ok: false, message: `Could not add tag "${tagName}" to the selected nodes.` };
    }
    const edgeLabel = selection && selection.edgeLabel != null
      ? tagStudioNormalizeGlobalTagAddEdgeLabel(selection.edgeLabel)
      : plugin.getGlobalTagAddEntryEdgeLabel();
    const edgeText = edgeLabel || "()";
    return { ok: true, updatedCount, message: `Added tag "${tagName}" to ${updatedCount} node(s) with edge ${edgeText}.` };
  }
}

module.exports = { GlobalTagAddController };
