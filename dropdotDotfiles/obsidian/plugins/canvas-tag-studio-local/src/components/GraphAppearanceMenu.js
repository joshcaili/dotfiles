const { setIcon } = require("obsidian");
const { mountTagGraphSettings } = require("./TagGraphSettings.js");
const { getGlobalRelations } = require("../domain/services/global-relation-rename-service.js");
const { Notice } = require("obsidian");
const { EDGE_COLORS_CHANGED, relationColorKey } = require("../domain/utils/graph-edge-color.js");
const { GRAPH_ALL_SURFACES } = require("./graph-surface-ids.js");

// ─── Default appearance snapshot ─────────────────────────────────────────────

const DEFAULT_GRAPH_APPEARANCE = Object.freeze({
  nodeSize: 1,
  nodeTextSize: 1,
  arrowSize: 1,
  lineThickness: 1,
  nodeSpacing: 1,
  levelSpacing: 1,
  relationLabelSize: 1,
  defaultZoom: 1,
  nodeShape: "circle"
});

// ─── Group / surface helpers ──────────────────────────────────────────────────

/**
 * Returns the group ID assigned to a surface, or null if ungrouped.
 * @param {object} plugin
 * @param {string} surfaceId
 * @returns {string|null}
 */
function getSurfaceGroupId(plugin, surfaceId) {
  const map = (plugin && plugin.graphSurfaceGroups) || {};
  const v = map[surfaceId];
  return typeof v === "string" && v ? v : null;
}

/**
 * Returns the effective AppearanceSnapshot for a given surface.
 * Priority: group settings > DEFAULT_GRAPH_APPEARANCE.
 * @param {object} plugin
 * @param {string} surfaceId
 * @returns {{ nodeSize, nodeTextSize, arrowSize, lineThickness, nodeSpacing, levelSpacing, relationLabelSize, defaultZoom, nodeShape }}
 */
function graphAppearanceForSurface(plugin, surfaceId) {
  const groupId = getSurfaceGroupId(plugin, surfaceId);
  const groups = (plugin && plugin.appearanceGroups) || {};
  const saved = groupId && groups[groupId] ? (groups[groupId].settings || {}) : {};
  return {
    nodeSize: typeof saved.nodeSize === "number" ? saved.nodeSize : DEFAULT_GRAPH_APPEARANCE.nodeSize,
    nodeTextSize: typeof saved.nodeTextSize === "number" ? saved.nodeTextSize : DEFAULT_GRAPH_APPEARANCE.nodeTextSize,
    arrowSize: typeof saved.arrowSize === "number" ? saved.arrowSize : DEFAULT_GRAPH_APPEARANCE.arrowSize,
    lineThickness: typeof saved.lineThickness === "number" ? saved.lineThickness : DEFAULT_GRAPH_APPEARANCE.lineThickness,
    nodeSpacing: typeof saved.nodeSpacing === "number" ? saved.nodeSpacing : DEFAULT_GRAPH_APPEARANCE.nodeSpacing,
    levelSpacing: typeof saved.levelSpacing === "number" ? saved.levelSpacing : DEFAULT_GRAPH_APPEARANCE.levelSpacing,
    relationLabelSize: typeof saved.relationLabelSize === "number" ? saved.relationLabelSize : DEFAULT_GRAPH_APPEARANCE.relationLabelSize,
    defaultZoom: typeof saved.defaultZoom === "number" ? saved.defaultZoom : DEFAULT_GRAPH_APPEARANCE.defaultZoom,
    nodeShape: ["circle", "rounded-rect", "rect"].includes(saved.nodeShape) ? saved.nodeShape : DEFAULT_GRAPH_APPEARANCE.nodeShape
  };
}

/**
 * Patches the appearance settings for the group the surface belongs to,
 * then persists and broadcasts the change.
 *
 * If the surface is ungrouped the patch is stored in a private per-surface
 * fallback group (key "__ungrouped__<surfaceId>") so each ungrouped surface
 * keeps its own settings independently.
 *
 * @param {object} plugin
 * @param {string} surfaceId
 * @param {object} patch
 */
function applyGraphAppearanceForSurface(plugin, surfaceId, patch) {
  if (!plugin) return;
  let groupId = getSurfaceGroupId(plugin, surfaceId);
  if (!groupId) {
    // Ungrouped — use a private per-surface bucket
    groupId = `__ungrouped__${surfaceId}`;
    plugin.graphSurfaceGroups = Object.assign({}, plugin.graphSurfaceGroups || {}, { [surfaceId]: groupId });
    if (!plugin.appearanceGroups) plugin.appearanceGroups = {};
    if (!plugin.appearanceGroups[groupId]) {
      plugin.appearanceGroups[groupId] = { name: null, settings: {} };
    }
  }
  if (!plugin.appearanceGroups) plugin.appearanceGroups = {};
  const group = plugin.appearanceGroups[groupId] || { name: null, settings: {} };
  group.settings = Object.assign({}, group.settings || {}, patch);
  plugin.appearanceGroups[groupId] = group;

  const detail = Object.assign({ surfaceId }, graphAppearanceForSurface(plugin, surfaceId));
  window.dispatchEvent(new CustomEvent("tagstudio:graph-appearance-changed", { detail }));
  void plugin.saveSettings();
}

/**
 * Legacy shim — reads global tagGraphSettings. Used only by GraphRenderEngine
 * until it is updated to call graphAppearanceForSurface.
 * @deprecated Prefer graphAppearanceForSurface.
 */
function graphAppearance(plugin) {
  const saved = plugin && plugin.tagGraphSettings || {};
  return {
    nodeSize: typeof saved.nodeSize === "number" ? saved.nodeSize : DEFAULT_GRAPH_APPEARANCE.nodeSize,
    arrowSize: typeof saved.arrowSize === "number" ? saved.arrowSize : DEFAULT_GRAPH_APPEARANCE.arrowSize,
    lineThickness: typeof saved.lineThickness === "number" ? saved.lineThickness : DEFAULT_GRAPH_APPEARANCE.lineThickness,
    nodeSpacing: typeof saved.nodeSpacing === "number" ? saved.nodeSpacing : DEFAULT_GRAPH_APPEARANCE.nodeSpacing,
    levelSpacing: typeof saved.levelSpacing === "number" ? saved.levelSpacing : DEFAULT_GRAPH_APPEARANCE.levelSpacing,
    relationLabelSize: typeof saved.relationLabelSize === "number" ? saved.relationLabelSize : DEFAULT_GRAPH_APPEARANCE.relationLabelSize,
    defaultZoom: typeof saved.defaultZoom === "number" ? saved.defaultZoom : DEFAULT_GRAPH_APPEARANCE.defaultZoom,
    nodeShape: ["circle", "rounded-rect", "rect"].includes(saved.nodeShape) ? saved.nodeShape : DEFAULT_GRAPH_APPEARANCE.nodeShape
  };
}

/** @deprecated Prefer applyGraphAppearanceForSurface. */
function applyGraphAppearance(plugin, patch) {
  if (!plugin) return;
  plugin.tagGraphSettings = Object.assign({}, plugin.tagGraphSettings || {}, patch);
  const detail = graphAppearance(plugin);
  window.dispatchEvent(new CustomEvent("tagstudio:graph-appearance-changed", { detail }));
  void plugin.saveSettings();
}

// ─── Value helper ─────────────────────────────────────────────────────────────

function resolveOption(valOrFn, fallback) {
  if (typeof valOrFn === "function") {
    try { return valOrFn(); } catch (e) { return fallback; }
  }
  return valOrFn !== undefined ? valOrFn : fallback;
}

// ─── Range slider control ─────────────────────────────────────────────────────

/**
 * @param {HTMLElement} controls  Parent element (must have _tagStudioPlugin + _surfaceId)
 * @param {string} label
 * @param {string} key
 * @param {number} min
 * @param {number} max
 * @param {number} step
 * @param {string} suffix
 */
function addRange(controls, label, key, min, max, step, suffix) {
  const row = controls.createDiv({ cls: "tagstudio-graph-appearance-control" });
  const heading = row.createDiv({ cls: "tagstudio-graph-appearance-control-heading" });
  heading.createEl("label", { text: label });
  const value = heading.createEl("output");
  const input = row.createEl("input", { attr: { type: "range", min: String(min), max: String(max), step: String(step), "aria-label": label } });
  const sync = () => {
    const next = graphAppearanceForSurface(controls._tagStudioPlugin, controls._surfaceId);
    input.value = String(next[key]);
    value.textContent = `${Math.round(next[key] * 100)}${suffix}`;
  };
  input.addEventListener("input", () => {
    applyGraphAppearanceForSurface(controls._tagStudioPlugin, controls._surfaceId, { [key]: Number(input.value) });
    sync();
  });
  sync();
}

// ─── Appearance / Settings menu mount ─────────────────────────────────────────

/**
 * Mounts the unified graph settings button + dropdown panel on a graph host element.
 *
 * @param {HTMLElement} hostEl
 * @param {object}      plugin
 * @param {object}      [options]
 * @param {string}      [options.surfaceId]             Surface this menu controls.
 * @param {string[]|Function} [options.nodeLabels]      Available node labels.
 * @param {string[]|Function} [options.edgeRelations]   Available edge relations.
 * @param {string[]|Set|Function} [options.hiddenNodeLabels]   Currently hidden node labels.
 * @param {string[]|Set|Function} [options.hiddenEdgeRelations] Currently hidden edge relations.
 * @param {string[]|Function} [options.focusedRelationLabels] Relations eligible for focused filtering.
 * @param {string[]|Function} [options.unrestrictedRelations] Explicit focused-filter exemptions.
 * @param {Function} [options.onToggleFocusedRelation] Toggle a relation's focused-filter exemption.
 * @param {Function}    [options.onToggleNodeLabel]     Called when a node label visibility is toggled.
 * @param {Function}    [options.onToggleEdgeRelation]   Called when an edge relation visibility is toggled.
 * @param {boolean}     [options.tagGraphSettings]     Show the sidebar Tag graph settings tab.
 * @param {Function}    [options.renderExtraSections]   Called with panel el to append extra controls.
 * @returns {Function} Cleanup function.
 */
function mountGraphAppearanceMenu(hostEl, plugin, options = {}) {
  const surfaceId = options.surfaceId || null;

  hostEl.empty();
  hostEl.classList.add("tagstudio-graph-appearance-menu");
  const trigger = hostEl.createEl("button", {
    cls: "tagstudio-graph-appearance-trigger",
    attr: {
      type: "button",
      "aria-label": "Graph settings",
      title: "Graph settings",
      "aria-expanded": "false"
    }
  });
  setIcon(trigger, "sliders-horizontal");
  let panel = null;
  let closeDocumentListener = null;
  let flushTagGraphSettings = null;
  let cleanupEdgeColors = null;

  const close = () => {
    if (cleanupEdgeColors) cleanupEdgeColors();
    cleanupEdgeColors = null;
    const flush = flushTagGraphSettings;
    flushTagGraphSettings = null;
    if (flush) void flush();
    if (panel) panel.remove();
    panel = null;
    trigger.setAttribute("aria-expanded", "false");
    if (closeDocumentListener) document.removeEventListener("pointerdown", closeDocumentListener, true);
    closeDocumentListener = null;
  };

  const open = () => {
    close();
    panel = document.body.createDiv({ cls: "tagstudio-graph-appearance-panel" });
    panel._tagStudioPlugin = plugin;
    panel._surfaceId = surfaceId;

    // Header
    const titleRow = panel.createDiv({ cls: "tagstudio-graph-appearance-header" });
    titleRow.createEl("div", { text: "Graph settings", cls: "tagstudio-graph-appearance-title" });

    // Group context line
    const groupId = getSurfaceGroupId(plugin, surfaceId);
    const groups = (plugin && plugin.appearanceGroups) || {};
    let groupLabel = "Ungrouped";
    if (groupId && groups[groupId] && groups[groupId].name) {
      groupLabel = groups[groupId].name;
    } else if (groupId && groupId.startsWith("__ungrouped__")) {
      groupLabel = "Ungrouped (independent)";
    }
    panel.createEl("div", {
      text: groupLabel,
      cls: "tagstudio-graph-appearance-description"
    });

    // Check if we have filters/display sections available
    const nodeLabels = resolveOption(options.nodeLabels, []);
    const edgeRelations = resolveOption(options.edgeRelations, []);
    const hasFilterSection = (nodeLabels && nodeLabels.length > 0) ||
      (edgeRelations && edgeRelations.length > 0) ||
      typeof options.renderExtraSections === "function";

    const tabNav = panel.createDiv({ cls: "tagstudio-graph-settings-tabs" });
    if (!hasFilterSection && !options.tagGraphSettings) {
      tabNav.style.display = "none";
    }

    const appearanceTabBtn = tabNav.createEl("button", {
      cls: "tagstudio-graph-settings-tab-btn is-active",
      text: "Appearance",
      attr: { type: "button" }
    });
    const filtersTabBtn = tabNav.createEl("button", {
      cls: "tagstudio-graph-settings-tab-btn",
      text: "Filters & Display",
      attr: { type: "button" }
    });
    const tagGraphTabBtn = options.tagGraphSettings ? tabNav.createEl("button", {
      cls: "tagstudio-graph-settings-tab-btn", text: "Tag graph", attr: { type: "button" }
    }) : null;

    const contentWrap = panel.createDiv({ cls: "tagstudio-graph-settings-content" });

    // ─── TAB 1: APPEARANCE ────────────────────────────────────────────────────
    const appearanceSection = contentWrap.createDiv({ cls: "tagstudio-graph-settings-section-appearance" });

    // Sliders
    const controls = appearanceSection.createDiv({ cls: "tagstudio-graph-appearance-controls" });
    controls._tagStudioPlugin = plugin;
    controls._surfaceId = surfaceId;
    addRange(controls, "Node size", "nodeSize", 0.5, 8.0, 0.1, "%");
    addRange(controls, "Node text size", "nodeTextSize", 0.2, 4.0, 0.05, "%");
    addRange(controls, "Arrow size", "arrowSize", 0.5, 4.0, 0.1, "%");
    addRange(controls, "Edge thickness", "lineThickness", 0.2, 4.0, 0.1, "%");
    addRange(controls, "Edge length / level distance", "levelSpacing", 0.1, 3.0, 0.05, "%");
    addRange(controls, "Node spacing/distance", "nodeSpacing", 0.05, 3.0, 0.05, "%");
    addRange(controls, "Relationship label size", "relationLabelSize", 0.2, 4.0, 0.05, "%");
    addRange(controls, "Default zoom", "defaultZoom", 0.2, 8.0, 0.05, "%");

    // Node shape segmented control
    const shape = controls.createDiv({ cls: "tagstudio-graph-appearance-control" });
    shape.createEl("label", { text: "Node shape" });
    const choices = shape.createDiv({ cls: "tagstudio-graph-shape-segmented", attr: { role: "group", "aria-label": "Node shape" } });
    const buttons = [["circle", "Circle"], ["rounded-rect", "Rounded"], ["rect", "Square"]].map(([value, label]) => {
      const button = choices.createEl("button", { text: label, attr: { type: "button", "aria-pressed": "false" } });
      button.addEventListener("click", () => {
        applyGraphAppearanceForSurface(plugin, surfaceId, { nodeShape: value });
        refreshShapeButtons();
      });
      return [value, button];
    });
    const refreshShapeButtons = () => {
      const active = graphAppearanceForSurface(plugin, surfaceId).nodeShape;
      for (const [value, button] of buttons) {
        const selected = value === active;
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
      }
    };
    refreshShapeButtons();

    // Global relation colors are independent of appearance groups.
    const edgeColors = appearanceSection.createDiv({ cls: "tagstudio-graph-edge-colors" });
    edgeColors.createEl("div", { text: "Edge colors", cls: "tagstudio-graph-settings-subheading" });
    edgeColors.createDiv({ text: "Applies to all graphs", cls: "setting-item-description" });
    const colorList = edgeColors.createDiv({ cls: "tagstudio-graph-edge-color-list" });
    let pendingColorSave = Promise.resolve();
    const saveColors = (colors) => {
      plugin.graphEdgeColors = colors;
      window.dispatchEvent(new CustomEvent(EDGE_COLORS_CHANGED));
      pendingColorSave = pendingColorSave.then(() => plugin.saveSettings()).catch((error) => {
        console.error("Could not save graph edge colors", error);
        new Notice("Could not save graph edge colors.");
      });
    };
    const renderColors = () => {
      colorList.empty();
      const scopedColors = resolveOption(options.colorRelations, null);
      const names = new Map(scopedColors ? [] : [["()", "()"]]);
      const colors = plugin.graphEdgeColors || {};
      for (const name of scopedColors || [
        ...getGlobalRelations(plugin.db?.data || {}).map((group) => group.name),
        ...(resolveOption(options.edgeRelations, []) || []),
        ...Object.keys(colors)
      ]) {
        const key = relationColorKey(name);
        if (!names.has(key)) names.set(key, String(name).trim() || "()");
      }
      for (const [key, name] of [...names].sort((a, b) => a[1].localeCompare(b[1]))) {
        const row = colorList.createDiv({ cls: "tagstudio-graph-edge-color-row" });
        const label = row.createEl("label", { cls: "tagstudio-graph-edge-color-label" });
        label.createSpan({ text: name });
        const input = label.createEl("input", { attr: { type: "color", "aria-label": `Color for ${name}` } });
        input.value = Object.hasOwn(colors, key) ? colors[key] : "#555555";
        input.title = Object.hasOwn(colors, key) ? colors[key] : "Automatic theme color";
        // Commit on change so re-rendering does not interrupt the native color picker.
        input.addEventListener("change", () => saveColors({ ...plugin.graphEdgeColors, [key]: input.value }));
        const resetColor = row.createEl("button", { text: "Reset", attr: { type: "button", "aria-label": `Reset color for ${name}` } });
        resetColor.disabled = !Object.hasOwn(colors, key);
        resetColor.addEventListener("click", () => {
          const next = { ...plugin.graphEdgeColors };
          delete next[key];
          saveColors(next);
        });
        if (!Object.hasOwn(colors, key)) row.createSpan({ text: "Auto", cls: "tagstudio-graph-edge-color-auto" });
      }
    };
    const resetColors = edgeColors.createEl("button", { text: "Reset edge colors", attr: { type: "button" } });
    resetColors.addEventListener("click", () => {
      const next = { ...plugin.graphEdgeColors };
      const scoped = resolveOption(options.colorRelations, null);
      if (scoped) { for (const name of scoped) delete next[relationColorKey(name)]; }
      saveColors(scoped ? next : {});
    });
    window.addEventListener(EDGE_COLORS_CHANGED, renderColors);
    cleanupEdgeColors = () => window.removeEventListener(EDGE_COLORS_CHANGED, renderColors);
    renderColors();

    // Reset appearance button
    const appearanceFooter = appearanceSection.createDiv({ cls: "tagstudio-graph-appearance-footer" });
    const reset = appearanceFooter.createEl("button", { text: "Reset appearance", attr: { type: "button" } });
    reset.addEventListener("click", () => {
      applyGraphAppearanceForSurface(plugin, surfaceId, DEFAULT_GRAPH_APPEARANCE);
      close();
    });

    // ─── TAB 2: FILTERS & DISPLAY ─────────────────────────────────────────────
    const filtersSection = contentWrap.createDiv({ cls: "tagstudio-graph-settings-section-filters" });
    filtersSection.style.display = "none";

    const renderFiltersTab = () => {
      filtersSection.empty();

      const currentNodeLabels = resolveOption(options.nodeLabels, []);
      const currentEdgeRelations = resolveOption(options.edgeRelations, []);
      const rawHiddenNodes = resolveOption(options.hiddenNodeLabels, []);
      const rawHiddenEdges = resolveOption(options.hiddenEdgeRelations, []);
      const hiddenNodes = new Set(rawHiddenNodes instanceof Set ? rawHiddenNodes : (rawHiddenNodes || []));
      const hiddenEdges = new Set(rawHiddenEdges instanceof Set ? rawHiddenEdges : (rawHiddenEdges || []));

      // Hidden node labels
      if (currentNodeLabels && currentNodeLabels.length > 0) {
        filtersSection.createEl("div", { text: "Hidden node labels", cls: "tagstudio-graph-settings-subheading" });
        const list = filtersSection.createDiv({ cls: "tagstudio-graph-filter-list" });
        for (const label of currentNodeLabels) {
          const row = list.createEl("label", { cls: "tagstudio-graph-filter-item" });
          const input = row.createEl("input", { attr: { type: "checkbox" } });
          input.checked = hiddenNodes.has(label);
          row.appendText(` Hide ${label}`);
          input.addEventListener("change", () => {
            if (typeof options.onToggleNodeLabel === "function") {
              options.onToggleNodeLabel(label);
            }
          });
        }
      }

      // Hidden edge relations
      if (currentEdgeRelations && currentEdgeRelations.length > 0) {
        filtersSection.createEl("div", { text: "Hidden edge relations", cls: "tagstudio-graph-settings-subheading" });
        const list = filtersSection.createDiv({ cls: "tagstudio-graph-filter-list" });
        for (const rel of currentEdgeRelations) {
          const row = list.createEl("label", { cls: "tagstudio-graph-filter-item" });
          const input = row.createEl("input", { attr: { type: "checkbox" } });
          input.checked = hiddenEdges.has(rel);
          row.appendText(` Hide ${rel}`);
          input.addEventListener("change", () => {
            if (typeof options.onToggleEdgeRelation === "function") {
              options.onToggleEdgeRelation(rel);
            }
          });
        }
      }

      if (typeof options.onToggleFocusedRelation === "function") {
        const labels = resolveOption(options.focusedRelationLabels, []);
        const exemptions = new Set(resolveOption(options.unrestrictedRelations, []).map(value => String(value).trim().toLowerCase()));
        filtersSection.createEl("div", { text: "Focused configured relations", cls: "tagstudio-graph-settings-subheading" });
        filtersSection.createEl("div", { text: "Applies to the Focused variant. Right-click Configured relations to switch variants." });
        const list = filtersSection.createDiv({ cls: "tagstudio-graph-filter-list" });
        for (const relation of labels) {
          const row = list.createEl("label", { cls: "tagstudio-graph-filter-item" });
          const input = row.createEl("input", { attr: { type: "checkbox", "aria-label": `Only relevant to focused entry: ${relation}` } });
          input.checked = !exemptions.has(String(relation).trim().toLowerCase());
          row.appendText(` Only relevant to focused entry: ${relation}`);
          input.addEventListener("change", () => options.onToggleFocusedRelation(relation));
        }
      }

      // Extra consumer-provided sections
      if (typeof options.renderExtraSections === "function") {
        options.renderExtraSections(filtersSection);
      }
    };

    renderFiltersTab();

    const tagGraphSection = options.tagGraphSettings
      ? contentWrap.createDiv({ cls: "tagstudio-graph-settings-section-tags" }) : null;
    if (tagGraphSection) {
      tagGraphSection.style.display = "none";
      flushTagGraphSettings = mountTagGraphSettings(tagGraphSection, plugin);
    }

    // Tab switching
    const switchTab = (tab) => {
      appearanceTabBtn.classList.toggle("is-active", tab === "appearance");
      filtersTabBtn.classList.toggle("is-active", tab === "filters");
      if (tagGraphTabBtn) tagGraphTabBtn.classList.toggle("is-active", tab === "tags");
      appearanceSection.style.display = tab === "appearance" ? "" : "none";
      filtersSection.style.display = tab === "filters" ? "" : "none";
      if (tagGraphSection) tagGraphSection.style.display = tab === "tags" ? "" : "none";
      if (tab !== "tags" && flushTagGraphSettings) void flushTagGraphSettings();
      if (tab === "filters") {
        renderFiltersTab();
      }
    };

    appearanceTabBtn.addEventListener("click", () => switchTab("appearance"));
    filtersTabBtn.addEventListener("click", () => switchTab("filters"));
    if (tagGraphTabBtn) tagGraphTabBtn.addEventListener("click", () => switchTab("tags"));

    // Positioning
    const updatePosition = () => {
      if (!panel || !trigger.isConnected) return;
      const rect = trigger.getBoundingClientRect();
      const panelWidth = 280;
      let left = rect.right - panelWidth;
      if (left < 8) left = Math.max(8, rect.left);
      if (left + panelWidth > window.innerWidth - 8) {
        left = Math.max(8, window.innerWidth - panelWidth - 8);
      }
      let top = rect.bottom + 4;
      if (top + 340 > window.innerHeight && rect.top - 340 > 8) {
        top = Math.max(8, rect.top - 4 - 340);
      }
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      panel.style.maxHeight = `calc(100vh - ${Math.round(top + 16)}px)`;
      panel.style.overflowY = "auto";
    };

    updatePosition();
    trigger.setAttribute("aria-expanded", "true");
    closeDocumentListener = (event) => {
      if (panel && !panel.contains(event.target) && !trigger.contains(event.target)) close();
    };
    window.setTimeout(() => document.addEventListener("pointerdown", closeDocumentListener, true), 0);
  };

  trigger.addEventListener("click", () => panel ? close() : open());
  return () => close();
}

module.exports = {
  DEFAULT_GRAPH_APPEARANCE,
  graphAppearance,
  applyGraphAppearance,
  graphAppearanceForSurface,
  applyGraphAppearanceForSurface,
  getSurfaceGroupId,
  mountGraphAppearanceMenu,
  mountGraphSettingsMenu: mountGraphAppearanceMenu
};
