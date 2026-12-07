const import_obsidian = require("obsidian");
const { TAGSTUDIO_DEFAULT_ISA_LABEL } = require("../../domain/constants.js");
const { tagStudioSameEntryId } = require("../render/LiveGraphAdapter.js");
const { TagCommandPaletteModal } = require("../../modals/suggest-modals.js");
const { buildEntryPathCandidates, scoreGraphPathQuery } = require("../../domain/services/graph/graph-path-picker.ts");
const { promptForGraphPathCandidate } = require("../../modals/graph-path-picker.ts");
const { materializeGraphRoot } = require("../views/canvas-sidebar-root.js");
const {
  tagStudioNormalizeRelType,
  tagStudioNormalizeTagEntryLabel,
  tagStudioNormalizeGlobalTagAddEdgeLabel,
  tagStudioFormatGlobalTagAddEdgeLabel,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode
} = require("../relation-labels.js");

/** Coordinates interaction through the renderer; canvas and graph state stay renderer-owned. */
class GraphEditController {
  constructor(renderer) { this.renderer = renderer; }

  _finishConnectDrag(source, targetNode, dropSim) {
    const renderer = this.renderer;
    if (!source) { renderer.render(); return; }
    if (targetNode && targetNode.id === source.id) { renderer.render(); return; }
    if (targetNode && targetNode.entityType === "entry" && !renderer._isHouseGraph() && !renderer.config.allowEntryConnections) {
      new import_obsidian.Notice("Cannot connect directly to an entry node.");
      renderer.render();
      return;
    }
    if (targetNode) {
      renderer._promptEdgeType(
        (relType) => { renderer.adapter.createEdgeWithLabel(renderer, source, targetNode, relType || "()"); renderer.render(); },
        () => renderer.render()
      );
      return;
    }
    // Empty space → choose edge type, then create a connected tag pinned at drop.
    renderer._beginCreateAndConnect(source, dropSim.x, dropSim.y);
  }

  _getKnownRelTypes() {
    const renderer = this.renderer;
    const { getGlobalRelations } = require("../../domain/services/global-relation-rename-service.js");
    return getGlobalRelations(renderer.plugin?.db?.data || {}).map((group) => group.name);
  }

  _promptEdgeType(onChoose, onCancel) {
    const renderer = this.renderer;
    if (renderer.config.fixedRelationType) { onChoose(renderer.config.fixedRelationType); return; }
    if (!renderer.plugin || !renderer.plugin.app) {
      if (typeof onCancel === "function") onCancel();
      return;
    }
    const known = renderer._getKnownRelTypes();
    const options = ["()", ...Array.from(new Set(known.filter((x) => x && x !== "()")))];
    new TagCommandPaletteModal(renderer.plugin.app, options, (value, meta) => {
      const relType = meta && meta.empty ? "" : (value === "()" ? "" : tagStudioNormalizeRelType(value, { allowEmpty: true }));
      if (typeof onChoose === "function") onChoose(relType || "()");
    }, {
      placeholder: "Edge type (is_a, contains, …)",
      allowCreate: true,
      allowEmpty: true,
      instructions: [
        { command: "Enter", purpose: "Use selected type" },
        { command: "Shift+Enter", purpose: "Create new type" },
        { command: "Esc", purpose: "Cancel" }
      ],
      onCancel: () => { if (typeof onCancel === "function") onCancel(); }
    }).open();
  }

  _chooseGraphPalette(items, options = {}) {
    const renderer = this.renderer;
    if (!renderer.plugin || !renderer.plugin.app) return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      let selection = null;
      let submitTimer = null;
      let cancelTimer = null;
      const settle = (result) => {
        if (settled) return;
        settled = true;
        if (submitTimer != null) globalThis.clearTimeout(submitTimer);
        if (cancelTimer != null) globalThis.clearTimeout(cancelTimer);
        submitTimer = null;
        cancelTimer = null;
        resolve(result);
      };
      const suppliedOnCancel = options.onCancel;
      const suppliedOnTab = options.onTab;
      const modalOptions = Object.assign({}, options, {
        onCancel: () => {
          if (selection || settled || cancelTimer != null) return;
          // Obsidian closes FuzzySuggestModal before it invokes onChooseItem.
          // Defer cancellation one task so a normal selection can win.
          cancelTimer = globalThis.setTimeout(() => {
            cancelTimer = null;
            if (selection || settled) return;
            try {
              if (typeof suppliedOnCancel === "function") suppliedOnCancel();
            } finally {
              settle(null);
            }
          }, 0);
        }
      });
      if (typeof suppliedOnTab === "function") {
        modalOptions.onTab = () => {
          if (selection || settled) return;
          selection = { value: null, meta: { tab: true } };
          if (cancelTimer != null) {
            globalThis.clearTimeout(cancelTimer);
            cancelTimer = null;
          }
          try {
            suppliedOnTab();
          } finally {
            settle(selection);
          }
        };
      }
      try {
        new TagCommandPaletteModal(renderer.plugin.app, items, (value, meta) => {
          if (selection || settled) return;
          selection = { value, meta: meta || {} };
          if (cancelTimer != null) {
            globalThis.clearTimeout(cancelTimer);
            cancelTimer = null;
          }
          // Preserve the previously working teardown gap before opening a
          // following picker or mutating the graph.
          submitTimer = globalThis.setTimeout(() => settle(selection), 50);
        }, modalOptions).open();
      } catch (error) {
        console.error("[TagStudio] Could not open graph selection dialog", error);
        new import_obsidian.Notice("Could not open the graph selection dialog.");
        settle(null);
      }
    });
  }

  _getSharedGraphEdgeLabel() {
    const renderer = this.renderer;
    if (renderer.plugin && typeof renderer.plugin.getGlobalTagAddEntryEdgeLabel === "function") {
      return renderer.plugin.getGlobalTagAddEntryEdgeLabel();
    }
    return "";
  }

  _getSharedGraphEdgeDisplayLabel() {
    const renderer = this.renderer;
    if (renderer.plugin && typeof renderer.plugin.getGlobalTagAddEntryEdgeDisplayLabel === "function") {
      return renderer.plugin.getGlobalTagAddEntryEdgeDisplayLabel();
    }
    return tagStudioFormatGlobalTagAddEdgeLabel(renderer._getSharedGraphEdgeLabel());
  }

  _getSharedGraphEdgeChoices() {
    const renderer = this.renderer;
    const choices = renderer.plugin && typeof renderer.plugin.getGlobalTagAddEdgeTypes === "function"
      ? renderer.plugin.getGlobalTagAddEdgeTypes()
      : renderer._getKnownRelTypes();
    return ["()", ...Array.from(new Set((choices || []).filter((label) => label && label !== "()" && label !== "(unlabeled)")))];
  }

  _usesAutomaticSharedGraphEdgeReturn() {
    const renderer = this.renderer;
    const value = renderer.plugin && renderer.plugin.globalTagAddEdgePickerReturnMode;
    return tagStudioNormalizeGlobalTagAddEdgeReturnMode(value) === "automatic";
  }

  async _chooseSharedGraphEdge() {
    const renderer = this.renderer;
    let selected = false;
    while (true) {
      const selectedEdge = renderer._getSharedGraphEdgeDisplayLabel();
      const instructions = selected && !renderer._usesAutomaticSharedGraphEdgeReturn()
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
      const chosen = await renderer._chooseGraphPalette(renderer._getSharedGraphEdgeChoices(), {
        placeholder: `Edge type: ${selectedEdge}${selected ? " — press Tab to return" : ""}`,
        allowCreate: true,
        allowDirectEdit: true,
        allowDirectEditOnlyWhenNoSuggestion: true,
        allowEmpty: true,
        allowMultiple: false,
        instructions,
        onTab: () => {}
      });
      if (!chosen) return false;
      if (chosen.meta && chosen.meta.tab) return true;
      const raw = (chosen.value === "()" || chosen.value === "(unlabeled)") ? "" : chosen.value;
      const relType = chosen.meta && chosen.meta.empty ? "" : tagStudioNormalizeGlobalTagAddEdgeLabel(raw);
      if (!renderer.plugin || typeof renderer.plugin.setGlobalTagAddEntryEdgeLabel !== "function") return false;
      await renderer.plugin.setGlobalTagAddEntryEdgeLabel(relType);
      if (renderer._usesAutomaticSharedGraphEdgeReturn()) return true;
      selected = true;
    }
  }

  async _resolveTagSelection({ source = null, placeholder = "New tag…", useSharedEdgePicker = false } = {}) {
    const renderer = this.renderer;
    const existing = typeof renderer.plugin.getExistingTagNames === "function" ? renderer.plugin.getExistingTagNames() : [];
    const uniqueNames = new Set();
    const sharedEdgeSelection = useSharedEdgePicker ? { useSharedEdgePicker: true } : {};
    for (const name of existing) uniqueNames.add(String(name));
    const chooseTag = async () => {
      const edgeText = useSharedEdgePicker ? ` — edge: ${renderer._getSharedGraphEdgeDisplayLabel()}` : "";
      const chosen = await renderer._chooseGraphPalette(Array.from(uniqueNames).sort((a, b) => a.localeCompare(b)), {
        placeholder: `${placeholder}${edgeText}`,
        allowCreate: true,
        instructions: [
          { command: "Enter", purpose: "Use selected tag" },
          { command: "Shift+Enter", purpose: "Create typed tag" },
          ...(useSharedEdgePicker ? [{ command: "Tab", purpose: `Choose edge (${renderer._getSharedGraphEdgeDisplayLabel()})` }] : []),
          { command: "Esc", purpose: "Cancel" }
        ],
        ...(useSharedEdgePicker ? { onTab: () => {} } : {})
      });
      if (!chosen) return null;
      if (useSharedEdgePicker && chosen.meta && chosen.meta.tab) {
        const shouldReturnToTagMenu = await renderer._chooseSharedGraphEdge();
        return shouldReturnToTagMenu ? chooseTag() : null;
      }
      const tagName = String(chosen.value || "").trim();
      if (!tagName) return null;
      const isExisting = Array.from(uniqueNames).some((name) => name.toLowerCase() === tagName.toLowerCase());
      if (chosen.meta && chosen.meta.forceCreate) {
        const choice = await renderer._chooseNewTagPreset(tagName, useSharedEdgePicker);
        return choice ? { tagName, presetName: choice.presetName, forceNewInstance: true, isFreshStandalone: true, ...sharedEdgeSelection } : null;
      }
      if (!isExisting) return { tagName, presetName: null, forceNewInstance: false, isFreshStandalone: true, ...sharedEdgeSelection };
      return chooseAction(tagName);
    };
    const chooseAction = async (tagName) => {
      const edgeText = useSharedEdgePicker ? ` — edge: ${renderer._getSharedGraphEdgeDisplayLabel()}` : "";
      const action = await renderer._chooseGraphPalette(["Create new instance/id", "Merge/preset"], {
        placeholder: `Action for existing tag "${tagName}"…${edgeText}`,
        allowCreate: false,
        instructions: [
          { command: "Enter", purpose: "Select action" },
          ...(useSharedEdgePicker ? [{ command: "Tab", purpose: `Choose edge (${renderer._getSharedGraphEdgeDisplayLabel()})` }] : []),
          { command: "Esc", purpose: "Cancel" }
        ],
        ...(useSharedEdgePicker ? { onTab: () => {} } : {})
      });
      if (!action) return null;
      if (useSharedEdgePicker && action.meta && action.meta.tab) {
        const shouldReturnToActionMenu = await renderer._chooseSharedGraphEdge();
        return shouldReturnToActionMenu ? chooseAction(tagName) : null;
      }
      if (action.value === "Create new instance/id") {
        return { tagName, presetName: null, forceNewInstance: true, isFreshStandalone: true, ...sharedEdgeSelection };
      }
      if (action.value !== "Merge/preset") return null;
      const preset = await renderer._chooseExistingTagPreset(tagName, useSharedEdgePicker);
      return preset ? { tagName, presetName: preset.presetName, forceNewInstance: false, isFreshStandalone: false, ...sharedEdgeSelection } : null;
    };
    return chooseTag();
  }

  async _chooseNewTagPreset(tagName, showSharedEdge = false) {
    const renderer = this.renderer;
    const configured = renderer.plugin && typeof renderer.plugin.getConfiguredTagPresetValues === "function"
      ? renderer.plugin.getConfiguredTagPresetValues() : [];
    const choices = [{ kind: "plain", label: "Create plain tag", preset: null }]
      .concat(configured.map((preset) => ({ kind: "preset", label: `Create with preset: ${preset}`, preset })));
    const chosen = await renderer._chooseGraphPalette(choices, {
      placeholder: `Choose a preset, or type a new one for "${tagName}"…${showSharedEdge ? ` — edge: ${renderer._getSharedGraphEdgeDisplayLabel()}` : ""}`,
      allowCreate: true,
      displayFn: (choice) => choice && choice.label ? choice.label : "",
      instructions: [
        { command: "Enter", purpose: "Create tag with selected option" },
        { command: "Shift+Enter", purpose: "Create tag with typed new preset" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });
    if (!chosen) return null;
    const value = chosen.value;
    return { presetName: value && typeof value === "object"
      ? value.kind === "preset" ? String(value.preset || "").trim() || null : null
      : String(value || "").trim() || null };
  }

  async _chooseExistingTagPreset(tagName, showSharedEdge = false) {
    const renderer = this.renderer;
    const tags = renderer.plugin && renderer.plugin.db && renderer.plugin.db.data && Array.isArray(renderer.plugin.db.data.tags)
      ? renderer.plugin.db.data.tags : [];
    const presets = new Set();
    for (const tag of tags) {
      if (!tag || !tag.name || String(tag.name).toLowerCase() !== tagName.toLowerCase()) continue;
      const preset = tag.properties && Object.prototype.hasOwnProperty.call(tag.properties, "preset")
        ? tag.properties.preset : tag.properties && Object.prototype.hasOwnProperty.call(tag.properties, "__preset")
          ? tag.properties.__preset : tag.preset;
      if (preset != null && String(preset).trim()) presets.add(String(preset).trim());
    }
    const chosen = await renderer._chooseGraphPalette(Array.from(presets).sort((a, b) => a.localeCompare(b)), {
      placeholder: `Which preset for "${tagName}"? (Select or type new)${showSharedEdge ? ` — edge: ${renderer._getSharedGraphEdgeDisplayLabel()}` : ""}`,
      allowCreate: true,
      instructions: [
        { command: "Enter", purpose: "Use selected preset" },
        { command: "Shift+Enter", purpose: "Create new preset" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });
    if (!chosen) return null;
    const raw = chosen.value && typeof chosen.value === "object" ? chosen.value.item || chosen.value.name || chosen.value : chosen.value;
    const presetName = String(raw || "").trim();
    return presetName ? { presetName } : null;
  }

  async _chooseEdgeType() {
    const renderer = this.renderer;
    const known = renderer._getKnownRelTypes();
    const options = ["()", ...Array.from(new Set(known.filter((x) => x && x !== "()")))];
    const chosen = await renderer._chooseGraphPalette(options, {
      placeholder: "Edge type (is_a, contains, …)",
      allowCreate: true,
      allowEmpty: true,
      instructions: [
        { command: "Enter", purpose: "Use selected type" },
        { command: "Shift+Enter", purpose: "Create new type" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });
    if (!chosen) return null;
    const relType = chosen.meta && chosen.meta.empty ? "" : (chosen.value === "()" ? "" : tagStudioNormalizeRelType(chosen.value, { allowEmpty: true }));
    return relType || "()";
  }

  _beginTagSelection({ source = null, pinPos, placeholder = "New tag…", useSharedEdgePicker = false, onSelected, onCancel }) {
    const renderer = this.renderer;
    if (!renderer.plugin || !renderer.plugin.app) {
      if (typeof onCancel === "function") onCancel();
      return;
    }
    const releaseCleanup = typeof renderer.plugin.deferTagGraphStandaloneCleanup === "function"
      ? renderer.plugin.deferTagGraphStandaloneCleanup() : () => {};
    void (async () => {
      try {
        const selection = await renderer._resolveTagSelection({ source, placeholder, useSharedEdgePicker });
        if (!selection) {
          if (typeof onCancel === "function") onCancel();
          return;
        }
        if (typeof onSelected === "function") await onSelected(Object.assign({ pinPos }, selection));
      } catch (error) {
        console.error("[TagStudio] Could not complete graph tag selection", error);
        new import_obsidian.Notice("Could not complete the graph tag selection.");
        if (typeof onCancel === "function") onCancel();
      } finally {
        releaseCleanup();
      }
    })();
  }

  _beginCreateAndConnect(source, dropX, dropY) {
    const renderer = this.renderer;
    if (renderer.config.fullGraph && renderer._isHouseGraph()) { renderer.render(); return; }
    if (renderer.config.fullGraph) return renderer._beginFullGraphNodeCreation(source, { x: dropX, y: dropY });
    if (!source) { renderer.render(); return; }
    const pinPos = { x: dropX, y: dropY };
    renderer._beginTagSelection({
      source,
      pinPos,
      placeholder: "New tag…",
      useSharedEdgePicker: true,
      onSelected: (selection) => renderer._proceedToEdgeType(source, selection, renderer.config.graphMode || "is_a"),
      onCancel: () => renderer.render()
    });
  }

  _beginCreateStandalone(dropX, dropY) {
    const renderer = this.renderer;
    if (renderer.config.fullGraph) return renderer._beginFullGraphNodeCreation(null, { x: dropX, y: dropY });
    const pinPos = { x: dropX, y: dropY };
    renderer._beginTagSelection({
      pinPos,
      placeholder: "New standalone tag…",
      onSelected: (selection) => renderer.commitStandaloneSelection(selection, pinPos),
      onCancel: () => renderer.render()
    });
  }

  _getNodeLabelChoices() {
    const renderer = this.renderer;
    const page = renderer.editorView;
    const labels = new Set(["Tag", "Entry"]);
    if (page && typeof page.visibleNodeLabels === "function") {
      try {
        for (const l of page.visibleNodeLabels()) if (l) labels.add(String(l).trim());
      } catch (e) {}
    }
    if (page && typeof page.nodeLabels === "function") {
      try {
        for (const l of page.nodeLabels()) if (l) labels.add(String(l).trim());
      } catch (e) {}
    }
    const db = renderer.plugin && renderer.plugin.db && renderer.plugin.db.data;
    if (db && db.full_graph_state && Array.isArray(db.full_graph_state.labels)) {
      for (const l of db.full_graph_state.labels) if (l) labels.add(String(l).trim());
    }
    if (db && Array.isArray(db.full_graph_nodes)) {
      for (const n of db.full_graph_nodes) {
        if (Array.isArray(n.labels)) {
          for (const l of n.labels) if (l) labels.add(String(l).trim());
        }
      }
    }
    return Array.from(labels).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  async _chooseNodeLabelType(currentLabel) {
    const renderer = this.renderer;
    let selected = false;
    let activeLabel = currentLabel || (renderer.plugin && renderer.plugin.fullGraphCreateLabelType) || "Tag";
    const labelChoices = renderer._getNodeLabelChoices();
    while (true) {
      const instructions = selected && !renderer._usesAutomaticSharedGraphEdgeReturn()
        ? [
          { command: "Tab", purpose: "Return to node creation" },
          { command: "Enter", purpose: "Choose a different label" },
          { command: "Esc", purpose: "Cancel" }
        ]
        : [
          { command: "Enter", purpose: "Use selected or typed label" },
          { command: "Shift+Enter", purpose: "Create typed label" },
          { command: "Tab", purpose: "Return to node creation" },
          { command: "Esc", purpose: "Cancel" }
        ];
      const chosen = await renderer._chooseGraphPalette(labelChoices, {
        placeholder: `Node label type: ${activeLabel}${selected ? " — press Tab to return" : ""}`,
        allowCreate: true,
        allowDirectEdit: true,
        allowDirectEditOnlyWhenNoSuggestion: true,
        allowEmpty: true,
        allowMultiple: false,
        instructions,
        onTab: () => {}
      });
      if (!chosen) return false;
      if (chosen.meta && chosen.meta.tab) return true;
      const chosenLabel = String(chosen.value || "").trim() || activeLabel;
      activeLabel = chosenLabel;
      if (renderer.editorView && typeof renderer.editorView.setFullGraphCreateLabelType === "function") {
        await renderer.editorView.setFullGraphCreateLabelType(activeLabel);
      } else if (renderer.plugin) {
        renderer.plugin.fullGraphCreateLabelType = activeLabel;
        if (typeof renderer.plugin.saveSettings === "function") await renderer.plugin.saveSettings();
      }
      if (renderer._usesAutomaticSharedGraphEdgeReturn()) return true;
      selected = true;
    }
  }

  async _resolveFullGraphNodeSelection() {
    const renderer = this.renderer;
    const page = renderer.editorView;
    if (!page) return null;

    let activeLabel = page.createLabelType || (page.plugin && page.plugin.fullGraphCreateLabelType) || (renderer.plugin && renderer.plugin.fullGraphCreateLabelType) || "Tag";
    const availableLabels = renderer._getNodeLabelChoices();
    if (!availableLabels.includes(activeLabel)) {
      activeLabel = availableLabels[0] || "Tag";
    }

    const chooseLabelPrompt = async () => {
      while (true) {
        const currentActiveLabel = page.createLabelType || (page.plugin && page.plugin.fullGraphCreateLabelType) || (renderer.plugin && renderer.plugin.fullGraphCreateLabelType) || activeLabel;
        const chosen = await renderer._chooseGraphPalette([currentActiveLabel], {
          placeholder: `Node label type: ${currentActiveLabel}`,
          allowCreate: true,
          allowDirectEdit: true,
          allowDirectEditOnlyWhenNoSuggestion: true,
          allowEmpty: true,
          instructions: [
            { command: "Enter", purpose: `Select :${currentActiveLabel}` },
            { command: "Tab", purpose: `Change label type (${currentActiveLabel})` },
            { command: "Esc", purpose: "Cancel" }
          ],
          onTab: () => {}
        });

        if (!chosen) return null;
        if (chosen.meta && chosen.meta.tab) {
          const shouldReturn = await renderer._chooseNodeLabelType(currentActiveLabel);
          if (!shouldReturn) return null;
          continue;
        }

        const typedLabel = String(chosen.value || "").trim();
        const finalLabel = typedLabel || currentActiveLabel;
        if (page && typeof page.setFullGraphCreateLabelType === "function") {
          await page.setFullGraphCreateLabelType(finalLabel);
        } else if (renderer.plugin) {
          renderer.plugin.fullGraphCreateLabelType = finalLabel;
          if (typeof renderer.plugin.saveSettings === "function") await renderer.plugin.saveSettings();
        }
        return finalLabel;
      }
    };

    const selectedLabel = await chooseLabelPrompt();
    if (!selectedLabel) return null;

    if (selectedLabel === "Entry" && renderer._isHouseGraph()) {
      return renderer._resolveHouseEntrySelection();
    }

    // Housegraph Tags are native database Tags.  Reuse the established Tag
    // picker so preset choice and force-new-instance identity are not lost on
    // the way to the full-graph creator.  Entries and custom graph labels
    // retain their specialized/current creation flows below.
    if (selectedLabel === "Tag" && (renderer._isHouseGraph() || renderer.config.useTagPresetPicker)) {
      const tagSelection = await renderer._resolveTagSelection({
        placeholder: "New Tag…"
      });
      if (!tagSelection) return null;
      return {
        label: "Tag",
        name: tagSelection.tagName,
        tagOptions: {
          preset: tagSelection.presetName,
          forceNewInstance: tagSelection.forceNewInstance
        }
      };
    }

    const existingNames = typeof renderer.plugin.getExistingTagNames === "function" ? renderer.plugin.getExistingTagNames() : [];
    const allNamesSet = new Set(existingNames);
    const db = renderer.plugin && renderer.plugin.db && renderer.plugin.db.data;
    if (db && Array.isArray(db.full_graph_nodes)) {
      for (const n of db.full_graph_nodes) {
        const name = n && (n.name || (n.properties && n.properties.name));
        if (name && String(name).trim()) allNamesSet.add(String(name).trim());
      }
    }
    const allNames = Array.from(allNamesSet).sort((a, b) => a.localeCompare(b));

    const chosenName = await renderer._chooseGraphPalette(allNames, {
      placeholder: `New :${selectedLabel} name`,
      allowCreate: true,
      instructions: [
        { command: "Enter", purpose: "Use selected name" },
        { command: "Shift+Enter", purpose: "Create typed name" },
        { command: "Esc", purpose: "Cancel" }
      ]
    });

    if (!chosenName) return null;
    const name = String(chosenName.value || "").trim();
    return name ? { label: selectedLabel, name } : null;
  }

  async _resolveHouseEntrySelection() {
    const renderer = this.renderer;
    const db = renderer.plugin && renderer.plugin.db;
    const data = db && db.data || {};
    const state = db && typeof db.getFullGraphState === "function" ? db.getFullGraphState() : { edges: [] };
    const candidates = buildEntryPathCandidates({
      entries: data.entries || [],
      edges: state && state.edges || [],
      relationType: "contains",
      imageProperty: renderer.plugin && renderer.plugin.fullGraphImageProperty || ""
    });
    const picked = await promptForGraphPathCandidate(renderer.plugin.app, renderer.plugin, candidates, {
      placeholder: "Choose existing House Entry… (Shift+Enter to create)",
      allowForceCreate: true
    });
    if (!picked) return null;
    if (picked.kind === "existing") {
      return {
        label: "Entry",
        name: picked.candidate.name,
        houseEntry: { existingEntryId: String(picked.candidate.id) }
      };
    }

    const segments = String(picked.query || "").split("/").map((part) => part.trim()).filter(Boolean);
    if (!segments.length) return null;
    if (segments.length === 1) {
      return { label: "Entry", name: segments[0], houseEntry: { segments } };
    }

    const parentQuery = segments.slice(0, -1);
    const matchingParents = candidates
      .map((candidate) => ({ candidate, score: scoreGraphPathQuery(parentQuery.join("/"), candidate.path || []) }))
      .filter((item) => item.score != null)
      .sort((a, b) => b.score - a.score || a.candidate.pathText.localeCompare(b.candidate.pathText))
      .map((item) => item.candidate);
    if (!matchingParents.length) {
      return { label: "Entry", name: segments.at(-1), houseEntry: { segments } };
    }
    const parentPick = await promptForGraphPathCandidate(renderer.plugin.app, renderer.plugin, matchingParents, {
      placeholder: `Choose parent path for ${segments.at(-1)}…`
    });
    if (!parentPick || parentPick.kind !== "existing") return null;
    return {
      label: "Entry",
      name: segments.at(-1),
      houseEntry: { parentEntryId: String(parentPick.candidate.id), segments: [segments.at(-1)] }
    };
  }

  _beginFullGraphNodeCreation(source, pinPos) {
    const renderer = this.renderer;
    void renderer._resolveFullGraphNodeSelection().then(async (selection) => {
      if (!selection || !renderer.editorView) { renderer.render(); return; }
      const options = { tagOptions: selection.tagOptions, houseEntry: selection.houseEntry, position: pinPos };
      const created = source
        ? await renderer.editorView.createFullGraphNodeAndEdge(source, selection.label, selection.name, renderer.config.fixedRelationType || renderer.editorView.plugin.fullGraphCreateEdgeType || "()", options)
        : await renderer.editorView.createFullGraphNode(selection.label, selection.name, pinPos, options);
      if (source && created) renderer._keepNodeFocus(source);
      renderer.render();
    }).catch((error) => {
      console.error("[TagStudio] Could not create full-graph node", error);
      new import_obsidian.Notice(error && error.message || "Could not create the graph node.");
      renderer.render();
    });
  }

  async _proceedToEdgeType(source, selection, mode) {
    const renderer = this.renderer;
    const { tagName, presetName, pinPos, forceNewInstance, useSharedEdgePicker } = selection;
    if (useSharedEdgePicker) {
      const relType = tagStudioNormalizeRelType(renderer._getSharedGraphEdgeLabel());
      renderer._createTagInstanceAndEdge(source, tagName, presetName, pinPos, relType, forceNewInstance);
      renderer.render();
      return;
    }
    if (presetName && !forceNewInstance) {
      renderer._createTagInstanceAndEdge(source, tagName, presetName, pinPos, "", forceNewInstance);
      renderer.render();
      return;
    }
    if (mode === "is_a") {
      const sharedLabels = renderer.plugin && typeof renderer.plugin.getSharedTagRelationLabels === "function"
        ? renderer.plugin.getSharedTagRelationLabels() : [TAGSTUDIO_DEFAULT_ISA_LABEL];
      const options = Array.from(new Set([TAGSTUDIO_DEFAULT_ISA_LABEL, ...sharedLabels]));
      if (options.length === 1) {
        renderer._createTagInstanceAndEdge(source, tagName, presetName, pinPos, options[0], forceNewInstance);
      } else {
        const chosen = await renderer._chooseGraphPalette(options, { placeholder: "Choose relation type", allowCreate: false });
        if (chosen && chosen.value) renderer._createTagInstanceAndEdge(source, tagName, presetName, pinPos, chosen.value, forceNewInstance);
      }
      renderer.render();
      return;
    }
    const relType = await renderer._chooseEdgeType();
    if (relType !== null) renderer._createTagInstanceAndEdge(source, tagName, presetName, pinPos, relType, forceNewInstance);
    renderer.render();
  }

  commitStandaloneSelection(selection, pinPos = selection && selection.pinPos) {
    const renderer = this.renderer;
    const { tagName, presetName, forceNewInstance, isFreshStandalone } = selection || {};
    const db = renderer.plugin && renderer.plugin.db;
    if (!db || !pinPos || !tagName) {
      new import_obsidian.Notice("Could not create standalone tag: the graph database is unavailable.");
      return null;
    }
    const beforeIds = new Set((db.data && db.data.tags || []).map((tag) => String(tag.id)));
    let resolved = null;
    try {
      resolved = db.upsertTagDefinition(tagName, { preset: presetName, forceNewInstance });
    } catch (error) {
      console.error("[TagStudio] Could not create standalone graph tag", error);
    }
    if (!resolved) {
      new import_obsidian.Notice(`Failed to ensure tag ${tagName} exists in database.`);
      return null;
    }
    if (renderer.config.fullGraph) {
      renderer.initData();
      renderer.restartSim();
      return resolved;
    }
    const id = String(resolved.id);
    if (!(db.data && db.data.tags || []).some((tag) => String(tag.id) === id)) {
      new import_obsidian.Notice(`Tag ${tagName} was created but is not available to the graph yet.`);
      return null;
    }
    const record = renderer.plugin && typeof renderer.plugin.registerTagGraphStandaloneNode === "function"
      ? renderer.plugin.registerTagGraphStandaloneNode(id, {
        entryId: renderer.entryId ?? renderer.config.temporaryCanvasRoot?.id,
        position: pinPos,
        ownsTag: !!isFreshStandalone && !beforeIds.has(id)
      }) : null;
    if (!record) {
      new import_obsidian.Notice(`Could not place standalone tag ${tagName} in the graph.`);
      return null;
    }
    renderer._pendingPinPositions.set(id, { x: pinPos.x, y: pinPos.y });
    renderer.initData();
    if (!(renderer.nodes || []).some((node) => String(node.id) === id)) {
      renderer.plugin.removeTagGraphStandaloneNode(id, renderer.entryId ?? renderer.config.temporaryCanvasRoot?.id);
      new import_obsidian.Notice(`Tag ${tagName} was saved, but could not be displayed in this graph.`);
      return null;
    }
    renderer.render();
    if (typeof renderer.restartSim === "function") renderer.restartSim();
    return resolved;
  }

  _createTagInstanceAndEdge(source, tagName, presetName, pinPos, relType, forceNewInstance) {
    const renderer = this.renderer;
    const db = renderer.plugin.db;
    const batched = typeof db.runGraphEditBatch === "function";
    const resolved = batched ? db.runGraphEditBatch("Create and connect tag", staged => {
      const tag = staged.upsertTagDefinition(tagName, { preset: presetName, forceNewInstance });
      if (!tag || !renderer._persistEdgeWithLabel(source, { id: tag.id, name: tag.name }, relType, presetName, { db: staged, deferRefresh: true })) return null;
      return tag;
    }) : db.upsertTagDefinition(tagName, { preset: presetName, forceNewInstance });
    if (!resolved) {
      new import_obsidian.Notice(`Failed to ensure tag ${tagName} exists in database.`);
      return;
    }

    const newNode = {
      id: resolved.id,
      name: resolved.name,
      x: pinPos.x,
      y: pinPos.y,
      targetX: pinPos.x,
      targetY: pinPos.y,
      vx: 0,
      vy: 0,
      radius: 6,
      weight: 0,
      _isNew: false,
      pinned: true
    };
    renderer.nodes.push(newNode);
    
    if (pinPos) {
      if (source && source._isEntry) {
        if (!renderer.config.restoredPositions) renderer.config.restoredPositions = new Map();
        if (typeof renderer.config.restoredPositions.set === "function") {
          renderer.config.restoredPositions.set(String(newNode.id), { x: pinPos.x, y: pinPos.y, pinned: true });
          const numId = Number(newNode.id);
          if (Number.isFinite(numId)) renderer.config.restoredPositions.set(numId, { x: pinPos.x, y: pinPos.y, pinned: true });
        }
      }
      renderer._pendingPinPositions.set(newNode.id, { x: pinPos.x, y: pinPos.y, pinned: true });
      renderer._pendingPinPositions.set(String(newNode.id), { x: pinPos.x, y: pinPos.y, pinned: true });
      const numId = Number(newNode.id);
      if (Number.isFinite(numId)) {
        renderer._pendingPinPositions.set(numId, { x: pinPos.x, y: pinPos.y, pinned: true });
      }
    }
    
    if (!renderer._createdTagIds) renderer._createdTagIds = new Set();
    renderer._createdTagIds.add(newNode.id);
    renderer._createdTagIds.add(String(newNode.id));
    const numIdForSet = Number(newNode.id);
    if (Number.isFinite(numIdForSet)) {
      renderer._createdTagIds.add(numIdForSet);
    }
    
    if (!renderer._createdHierarchyEdgeKeys) renderer._createdHierarchyEdgeKeys = new Set();
    renderer._createdHierarchyEdgeKeys.add(`${String(source.id)}\u0000${String(newNode.id)}`);
    
    if (batched) {
      renderer.initData();
      renderer.restartSim();
      renderer.plugin.refreshSidebarViews?.();
      renderer._keepNodeFocus(source);
    } else if (renderer.adapter && typeof renderer.adapter.createEdgeWithLabel === "function") {
      renderer.adapter.createEdgeWithLabel(renderer, source, { id: newNode.id, name: newNode.name || tagName }, relType, presetName);
    } else if (typeof renderer._createEdgeWithLabel === "function") {
      renderer._createEdgeWithLabel(source, { id: newNode.id, name: newNode.name || tagName }, relType, presetName);
    }
  }

  _createEdgeWithLabel(sourceNode, targetNode, relType, presetName) {
    const renderer = this.renderer;
    if (!renderer.config.fullGraph && renderer.plugin?.db?.runGraphEditBatch) {
      const saved = renderer.plugin.db.runGraphEditBatch("Connect graph nodes", staged =>
        renderer._persistEdgeWithLabel(sourceNode, targetNode, relType, presetName, { db: staged, deferRefresh: true }) === true);
      if (!saved) return;
      if (renderer.plugin.db._lastGraphEditChanged === false) return;
      if (!renderer._createdHierarchyEdgeKeys) renderer._createdHierarchyEdgeKeys = new Set();
      renderer._createdHierarchyEdgeKeys.add(`${String(sourceNode.id)}\u0000${String(targetNode.id)}`);
      renderer.initData();
      renderer.restartSim();
      renderer.plugin.refreshSidebarViews?.();
      renderer._keepNodeFocus(sourceNode);
      return;
    }
    return renderer._persistEdgeWithLabel(sourceNode, targetNode, relType, presetName);
  }

  _persistEdgeWithLabel(sourceNode, targetNode, relType, presetName, options = {}) {
    const renderer = this.renderer;
    if (renderer.config.fullGraph && renderer.editorView && typeof renderer.editorView.createFullGraphEdge === "function") {
      const saved = renderer.editorView.createFullGraphEdge(sourceNode, targetNode, relType);
      if (saved !== false) renderer._keepNodeFocus(sourceNode);
      return saved;
    }
    if (!renderer.plugin || !renderer.plugin.db || !sourceNode || !targetNode) return;
    const db = options.db || renderer.plugin.db;
    if (options.db) {
      if (sourceNode._temporaryCanvasRoot || targetNode._temporaryCanvasRoot) {
        const counterpart = sourceNode._temporaryCanvasRoot ? targetNode : sourceNode;
        if (!db.data.tags.some(tag => String(tag.id) === String(counterpart.id))) return false;
      }
      sourceNode = materializeGraphRoot(renderer, db.data, sourceNode);
      targetNode = materializeGraphRoot(renderer, db.data, targetNode);
    }
    const parentId = sourceNode.id;
    const childId = targetNode.id;
    
    if (targetNode.entityType === "entry") {
      if (!renderer._isHouseGraph()) {
        new import_obsidian.Notice("Cannot connect directly to an entry node.");
        return;
      }
      const entryIdStr = String(targetNode.rawId != null ? targetNode.rawId : childId);
      let tagsToAttach = [parentId];

      if (presetName) {
        const parentsData = [
          ...(db.data.tag_parents || []).map((row) => ({
            source_id: row.parent_id,
            target_id: row.child_id
          })),
          ...(db.data.full_graph?.edges || []).filter((row) => row.relation_type === "is_a")
        ];
        const queue = [parentId];
        const visited = new Set([parentId]);
        
        while (queue.length > 0) {
          const currentId = queue.shift();
          const parents = parentsData.filter(p => String(p.target_id) === String(currentId));
          for (const p of parents) {
            if (!visited.has(p.source_id)) {
              visited.add(p.source_id);
              queue.push(p.source_id);
              tagsToAttach.push(p.source_id);
            }
          }
        }
      }

      for (const tid of tagsToAttach) {
        let existingEntryTag = (db.data.tag_entries || []).find((row) =>
          tagStudioSameEntryId(row && row.entry_id, entryIdStr) && String(row && row.tag_id) === String(tid)
        ) || (db.data.full_graph?.edges || []).find((row) =>
          row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryIdStr) && String(row.target_id) === String(tid)
        );
        if (!existingEntryTag) {
          if (typeof db.addTagToEntryById === "function") {
            db.addTagToEntryById(entryIdStr, tid);
          } else if (typeof db.addTagToEntry === "function") {
            const tagRec = (db.data.tags || []).find(t => String(t.id) === String(tid));
            const nameToUse = tagRec ? tagRec.name : (String(tid) === String(parentId) ? sourceNode.name : String(tid));
            db.addTagToEntry(entryIdStr, nameToUse);
          } else {
            new import_obsidian.Notice("Database does not support adding tags to entries.");
            return;
          }
          existingEntryTag = (db.data.tag_entries || []).find((row) =>
            tagStudioSameEntryId(row && row.entry_id, entryIdStr) && String(row && row.tag_id) === String(tid)
          ) || (db.data.full_graph?.edges || []).find((row) =>
            row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryIdStr) && String(row.target_id) === String(tid)
          );
        }
        if (!existingEntryTag) {
          new import_obsidian.Notice("The tag was created, but its Entry connection was not saved.");
          return;
        }
      }
      if (typeof db.updateEntryTagRecord === "function") {
        db.updateEntryTagRecord(entryIdStr, parentId, {
          relationType: tagStudioNormalizeTagEntryLabel(relType),
          label: tagStudioNormalizeTagEntryLabel(relType),
          direction: "incoming"
        });
      }
      if (options.deferRefresh) return true;
      renderer.initData();
      renderer.restartSim();

      if (renderer.plugin && typeof renderer.plugin.refreshSidebarViews === "function") {
        renderer.plugin.refreshSidebarViews();
      }
      renderer._keepNodeFocus(sourceNode);
      return;
    }

    const label = tagStudioNormalizeRelType(relType);

    if (sourceNode.entityType === "entry") {
      const entryIdStr = String(sourceNode.rawId != null ? sourceNode.rawId : parentId);
      
      let tagsToAttach = [childId];

      if (presetName) {
        const parentsData = [
          ...(db.data.tag_parents || []).map((row) => ({
            source_id: row.parent_id,
            target_id: row.child_id
          })),
          ...(db.data.full_graph?.edges || []).filter((row) => row.relation_type === "is_a")
        ];
        const queue = [childId];
        const visited = new Set([childId]);
        
        while (queue.length > 0) {
          const currentId = queue.shift();
          const parents = parentsData.filter(p => String(p.target_id) === String(currentId));
          for (const p of parents) {
            if (!visited.has(p.source_id)) {
              visited.add(p.source_id);
              queue.push(p.source_id);
              tagsToAttach.push(p.source_id);
            }
          }
        }
      }

      for (const tid of tagsToAttach) {
        let existingEntryTag = (db.data.tag_entries || []).find((row) =>
          tagStudioSameEntryId(row && row.entry_id, entryIdStr) && String(row && row.tag_id) === String(tid)
        ) || (db.data.full_graph?.edges || []).find((row) =>
          row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryIdStr) && String(row.target_id) === String(tid)
        );
        if (!existingEntryTag) {
          if (typeof db.addTagToEntryById === "function") {
            db.addTagToEntryById(entryIdStr, tid);
          } else if (typeof db.addTagToEntry === "function") {
            const tagRec = (db.data.tags || []).find(t => String(t.id) === String(tid));
            const nameToUse = tagRec ? tagRec.name : (String(tid) === String(childId) ? targetNode.name : String(tid));
            db.addTagToEntry(entryIdStr, nameToUse);
          } else {
            new import_obsidian.Notice("Database does not support adding tags to entries.");
            return;
          }
          existingEntryTag = (db.data.tag_entries || []).find((row) =>
            tagStudioSameEntryId(row && row.entry_id, entryIdStr) && String(row && row.tag_id) === String(tid)
          ) || (db.data.full_graph?.edges || []).find((row) =>
            row.relation_type === "()" && tagStudioSameEntryId(row.source_id, entryIdStr) && String(row.target_id) === String(tid)
          );
        }
        if (!existingEntryTag) {
          new import_obsidian.Notice("The tag was created, but its Entry connection was not saved.");
          return;
        }
      }
      if (typeof db.updateEntryTagRecord === "function") {
        db.updateEntryTagRecord(entryIdStr, childId, {
          relationType: tagStudioNormalizeTagEntryLabel(relType),
          label: tagStudioNormalizeTagEntryLabel(relType),
          direction: "outgoing"
        });
      }
      if (options.deferRefresh) return true;
      renderer.initData();
      renderer.restartSim();

      if (renderer.plugin && typeof renderer.plugin.refreshSidebarViews === "function") {
        renderer.plugin.refreshSidebarViews();
      }
      renderer._keepNodeFocus(sourceNode);
      return;
    }

    const existing = (db.data.tag_parents || []).find((row) =>
      String(row && row.parent_id) === String(parentId) && String(row && row.child_id) === String(childId)
    ) || (db.data.full_graph?.edges || []).find((row) =>
      row.relation_type === "is_a" && String(row.source_id) === String(parentId) && String(row.target_id) === String(childId)
    );
    if (existing) {
      if (typeof db.updateTagParentRecord === "function") {
        if (!db.updateTagParentRecord(parentId, childId, { relationType: label, label })) return;
      } else {
        new import_obsidian.Notice("Tag graph database does not support updating hierarchy edges.");
        return;
      }
    } else {
      if (typeof db.addTagParent === "function") {
        // A graph drag targets two rendered nodes. Preserve those exact UUID
        // endpoints even if either node has same-name family members.
        if (!db.addTagParent(parentId, childId, { relationType: label, label, properties: {}, exactEndpoints: true })) return;
      } else {
        new import_obsidian.Notice("Tag graph database does not support creating hierarchy edges.");
        return;
      }
    }
    if (options.deferRefresh) return true;
    // Register the new edge key so it appears in the current session even if
    // it is unlabeled (empty string), which would otherwise be filtered as is_a.
    if (!renderer._createdHierarchyEdgeKeys) renderer._createdHierarchyEdgeKeys = new Set();
    renderer._createdHierarchyEdgeKeys.add(`${String(parentId)}\u0000${String(childId)}`);
    // Re-init data now that key is registered so the new edge renders.
    renderer.initData();
    renderer.restartSim();
    renderer._keepNodeFocus(sourceNode);
  }
}

module.exports = { GraphEditController };
