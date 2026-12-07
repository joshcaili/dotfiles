const { selectedRendererNodes } = require("../../domain/services/global-tag-add-service.js");

const editableSelector = "input, textarea, select, [contenteditable]:not([contenteditable='false']), .cm-editor";
const canvasEditingSelector = ".canvas-node.is-editing, .canvas-node-content.is-editing";

function isEditable(element) {
  return element?.isContentEditable || !!element?.closest?.(editableSelector);
}

function getDispatchingKeyTargets(app, doc) {
  // Obsidian supplies the event that invoked a command. Focus can already
  // have moved to the Canvas wrapper by the time the command is checked.
  const event = [app.lastEvent, doc?.defaultView?.event]
    .find(candidate => candidate?.type === "keydown" && candidate.eventPhase > 0);
  if (!event) return [];
  return [event.targetNode, event.target, ...(event.composedPath?.() || [])]
    .filter(target => target?.nodeType === 1);
}

function isEditingNativeCanvas(view, targets) {
  // The parent document sees the iframe while its embedded editor has focus.
  if (targets.some(target => target?.closest?.(canvasEditingSelector + ", .canvas-node iframe"))) return true;
  const canvas = view.canvas;
  if (view.containerEl?.querySelector?.(canvasEditingSelector)
    || canvas?.wrapperEl?.querySelector?.(canvasEditingSelector)) return true;
  for (const item of canvas?.selection || []) {
    const node = item?.node || item;
    if (node?.isEditing === true || node?.child?.editing === true) return true;
  }
  return false;
}

// Host focus policy belongs here, rather than in the shared target/data services.
function getFocusedTagAddTargets(plugin) {
  const workspace = plugin.app?.workspace;
  const view = workspace?.activeLeaf?.view;
  if (!view) return [];
  const doc = view.containerEl?.ownerDocument || globalThis.document;
  const focus = doc?.activeElement;
  const palette = plugin.app.internalPlugins?.getPluginById?.("command-palette")?.instance?.modal?.containerEl;
  const keyTargets = getDispatchingKeyTargets(plugin.app, doc);
  const inPalette = !!palette?.contains(focus);
  if (doc && [...doc.querySelectorAll(".modal-container")].some(el => el !== palette)) return [];
  if (keyTargets.some(target => isEditable(target) && !palette?.contains(target))) return [];
  if (!inPalette && (isEditable(focus) || (focus && focus !== doc.body && focus !== doc.documentElement
    && !view.containerEl?.contains(focus)))) return [];

  const type = view.getViewType?.();
  if (type === "canvas" && !inPalette && isEditingNativeCanvas(view, [focus, ...keyTargets])) return [];

  const renderers = [view.renderer, view._hierarchyWidgetHost?.renderer, view._houseHierarchyWidgetHost?.renderer];
  if (plugin.hierarchyWidgetEditorView === view || plugin.hierarchyWidgetEditorView?.panelView === view) {
    renderers.push(plugin.hierarchyWidgetEditorView.renderer);
  }
  // A focused embedded graph owns the command, even when gallery cards remain selected.
  const focusedRenderer = !inPalette && renderers.find(renderer => renderer
    && (renderer.canvas === focus || renderer.containerEl?.contains(focus)));
  if (focusedRenderer) return selectedRendererNodes(focusedRenderer);

  if (type === "tagstudio-preview-gallery-view") {
    const targets = plugin.getGalleryPresetOverwriteTargets();
    return Array.from(new Map(targets.map(target => {
      const entry = plugin.getEntryDetails(target.canvasPath, target.nodeId)?.entry;
      return [entry ? `entry:${entry.id}` : `${target.canvasPath}::${target.nodeId}`,
        entry ? { ...target, targetKind: "graph-node", entityType: "entry", rawId: String(entry.id) } : { ...target }];
    })).values());
  }
  for (const renderer of renderers) {
    const targets = selectedRendererNodes(renderer);
    if (targets.length) return targets;
  }
  if (type !== "canvas") return [];
  const context = plugin.getActiveCanvasContext();
  if (!context || context.canvas !== view.canvas) return [];
  return plugin.getSelectedNodeIds(context.canvas)
    .filter(id => !plugin.isIgnoredCanvasNode(context.file.path, context.nodeIndex.get(id)))
    .map(nodeId => ({ canvasPath: context.file.path, nodeId }));
}

function checkTagAddCommand(plugin, checking, run) {
  const targets = plugin.getFocusedTagAddTargets();
  if (!targets.length) return false;
  if (!checking) run(targets);
  return true;
}

module.exports = { getFocusedTagAddTargets, checkTagAddCommand };
