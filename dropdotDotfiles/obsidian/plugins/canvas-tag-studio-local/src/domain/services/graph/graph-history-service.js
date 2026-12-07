const { clone, createScopedPatch, applyScopedPatch, applyScopedPatchSequence } = require("./graph-clipboard-patch.js");
let Notice;
try { ({ Notice } = require("obsidian")); } catch (_) { Notice = class {}; }
// The Ladybug wrapper is loaded separately from the bundled plugin. Both copies
// must share the same operation context or its commits escape the history group.
const operationsKey = Symbol.for("canvas-tagstudio.graph-history.operations");
// Electron's renderer must not enable Node promise hooks. Keep synchronous
// ownership explicit there; database calls after an await join the serialized
// operation through the database wrapper below.
const rendererProcess = typeof process !== "undefined" && process.type === "renderer";
const operations = rendererProcess
  ? (globalThis[operationsKey] ||= {
    renderer: true,
    context: undefined,
    getStore() { return this.context; },
    run(context, callback) {
      const previous = this.context;
      this.context = context;
      try { return callback(); } finally { this.context = previous; }
    },
    exit(callback) { return this.run(undefined, callback); }
  })
  : (globalThis[operationsKey] ||= new (require("async_hooks").AsyncLocalStorage)());
const rendererOperations = operations.renderer === true;
const SETTINGS_FIELDS = ["fullGraphHiddenEdgeRelations", "sharedTagRelationLabels", "graphPathBreadcrumbRelationTypes",
  "fullGraphCreateEdgeType", "globalTagAddEntryEdgeLabel", "tagGraphIsARelationLabels", "graphSurfaceContentFilters", "tagPresets", "savedAddTagCommands", "savedAddRelationCommands"];
function scope(plugin) {
  const db = plugin.db;
  return { db, connection: db?._lbugConn, path: db?.jsonPath };
}
function sameScope(left, right) {
  return left && right && left.db === right.db && left.connection === right.connection && left.path === right.path;
}
function historyFor(plugin) {
  const current = scope(plugin);
  if (!sameScope(plugin.graphClipboardHistory?.scope, current)) {
    require("../system-graph-clipboard.js").invalidate(plugin);
    plugin._graphHistoryCommandContext = null;
    plugin.graphSubtreeClipboard = null;
    plugin.pendingSubtreeCut = null;
    plugin._releasedGraphCuts = [];
    plugin._entryClipboardResolving = false;
    plugin.graphClipboardHistory = { scope: current, undo: [], redo: [] };
  }
  return plugin.graphClipboardHistory;
}
function settingsSnapshot(plugin) {
  return clone(Object.fromEntries(SETTINGS_FIELDS.filter(key => Object.hasOwn(plugin, key)).map(key => [key, plugin[key]])));
}
function assignSettings(plugin, settings) {
  for (const key of SETTINGS_FIELDS) {
    if (Object.hasOwn(settings, key)) plugin[key] = settings[key];
    else delete plugin[key];
  }
}
function captureUi(plugin) {
  return [...(plugin.subtreeCutPasteRenderers || [])].filter(renderer => renderer.editorView?.session).map(renderer => ({
    view: renderer.editorView, context: renderer.editorView.session.contextId,
    editorState: clone(renderer.editorView.captureHistoryState?.() || {}),
    records: clone(renderer.editorView.session.getDetachedNodes()), pins: clone([...(renderer._pendingPinPositions || [])])
  }));
}
function uiChanges(before, after) {
  return after.map(owner => ({ view: owner.view, context: owner.context,
    patch: createScopedPatch({ editorState: before.find(item => item.view === owner.view && item.context === owner.context)?.editorState || {}, records: before.find(item => item.view === owner.view && item.context === owner.context)?.records || [],
      pins: before.find(item => item.view === owner.view && item.context === owner.context)?.pins || [] }, { editorState: owner.editorState, records: owner.records, pins: owner.pins })
  })).filter(owner => owner.patch.length);
}
function prepareUiReplay(plugin, changes, reverse) {
  const updates = [];
  for (const renderer of plugin.subtreeCutPasteRenderers || []) {
    const session = renderer.editorView?.session;
    if (!session) continue;
    const change = changes.find(item => item.view === renderer.editorView && item.context === session.contextId);
    if (change) {
      const restored = { editorState: clone(renderer.editorView.captureHistoryState?.() || {}), records: clone(session.getDetachedNodes()), pins: clone([...(renderer._pendingPinPositions || [])]) };
      for (const patch of change.patch) {
        try { Object.assign(restored, applyScopedPatch(restored, [patch], reverse)); }
        catch (_) {
          if (!patch.removed) continue;
          const key = patch.path[0];
          if (!["records", "pins"].includes(key)) continue;
          const id = row => key === "pins" ? row[0] : row.id;
          const remove = reverse ? patch.added : patch.removed;
          const add = reverse ? patch.removed : patch.added;
          const affected = new Set([...remove, ...add].map(item => id(item.value)));
          restored[key] = restored[key].filter(row => !affected.has(id(row)));
          restored[key].push(...add.map(item => clone(item.value)));
        }
      }
      updates.push({ session, renderer, ...restored });
    }
  }
  return updates;
}

function currentOperation(plugin) {
  const operation = operations.getStore();
  return operation?.plugin === plugin && !operation.finished ? operation : null;
}
function persistenceOperation(plugin) {
  if (operations.getStore()?.suppressed) return null;
  return currentOperation(plugin) || (rendererOperations && !operations.getStore()
    && !plugin?._graphHistoryOperation?.finished ? plugin?._graphHistoryOperation : null);
}
function canvasEntryCleanupScope(db) {
  const plugin = db.plugin;
  const operation = plugin && persistenceOperation(plugin);
  if (!operation || plugin._graphHistoryReplaying || /^Cut\b/.test(operation.label)) return null;
  const { cutEntryIds } = require("./canvas-entry-lifecycle.js");
  return cutEntryIds(require("../system-graph-clipboard.js").protectedCuts(plugin));
}
function withCanvasConnectionHistory(plugin, entryId, save) {
  // Managed House files have their own lifecycle. Record the Canvas binding
  // and its link while keeping the managed path available for redo.
  const operation = persistenceOperation(plugin);
  if (!operation) return save();
  const previous = operation.canvasConnectionId;
  operation.canvasConnectionId = String(entryId);
  try { return save(); }
  finally { operation.canvasConnectionId = previous; }
}

function canvasConnectionPatch(patch, entryId) {
  const endpoint = value => String(value ?? "").replace(/^entry:/, "") === entryId;
  return patch.flatMap(change => {
    const [bucket, field] = change.path;
    const matches = bucket === "entries" ? row => endpoint(row.id)
      : bucket === "full_graph" && field === "edges" ? row => endpoint(row.source_id) || endpoint(row.target_id) : null;
    if (!matches || !change.removed) return [];
    const added = change.added.filter(({ value }) => matches(value));
    const removed = change.removed.filter(({ value }) => matches(value));
    return added.length || removed.length ? [{ ...change, added, removed }] : [];
  });
}
function assertGraphMutationScope(db) {
  const operation = db.plugin && persistenceOperation(db.plugin);
  if (operation && !sameScope(operation.scope, scope(db.plugin))) throw new Error("The active database changed before this graph edit could save.");
}
function recordCommittedGraphChange(db, before, after, label) {
  const plugin = db.plugin, operation = plugin && persistenceOperation(plugin);
  if (!operation || operations.getStore()?.suppressed || plugin._graphHistoryReplaying || !sameScope(operation.scope, scope(plugin))) return;
  recordCommittedGraphPatch(db, before, createScopedPatch(before, after), label);
}
function recordCommittedGraphPatch(db, before, patch, label) {
  const plugin = db.plugin, operation = plugin && persistenceOperation(plugin);
  if (!operation || operations.getStore()?.suppressed || plugin._graphHistoryReplaying || !sameScope(operation.scope, scope(plugin))) return;
  if (operation.canvasConnectionId) patch = canvasConnectionPatch(patch, operation.canvasConnectionId);
  if (!patch.length) return;
  if (!operation.before) operation.before = before;
  operation.steps.push(patch);
  operation.commitLabels.push(label);
}
function collectRelationCleanup(db, names) {
  const operation = db.plugin && persistenceOperation(db.plugin);
  if (!operation) return false;
  for (const name of names) operation.removedRelations.set(name.toLowerCase(), name);
  return true;
}
function refresh(plugin, galleryRefresh) {
  try {
    plugin.syncSavedAddTagCommands?.();
    plugin.syncSavedAddRelationCommands?.();
    plugin.refreshFullGraphPages?.();
    plugin.refreshSidebarViews?.();
    plugin.scheduleGalleryRefresh?.({ reason: galleryRefresh });
    for (const renderer of plugin.subtreeCutPasteRenderers || []) renderer.render?.();
  } catch (error) {
    console.error("Graph history view refresh failed", error);
    new Notice("Graph history was restored, but a graph view could not refresh.");
  }
}
function drainGraphQueue(plugin) {
  while (!plugin._graphHistoryOperation && !plugin._graphHistoryReplayBusy && plugin._graphHistoryQueue?.length) {
    operations.exit(plugin._graphHistoryQueue.shift());
  }
}
function appendAction(plugin, action) {
  const history = historyFor(plugin);
  history.undo.push(action);
  if (history.undo.length > 100) history.undo.shift();
  history.redo.length = 0;
}
function finishOperation(operation) {
  const plugin = operation.plugin;
  let cleanup;
  try {
    if (operation.before && operation.removedRelations.size) {
      cleanup = plugin.handleUnusedRelationTypesRemoved?.([...operation.removedRelations.values()], operation.scope.db);
    }
  } catch (error) { cleanup = Promise.reject(error); }
  // The handler updates references and family policy synchronously before settings I/O.
  const record = () => {
    const cutTickets = require("../system-graph-clipboard.js").ticketChanges(plugin, operation.tickets);
    const movedClipboard = cutTickets.some(change => change.before === "pending" || change.after === "pending" || change.after === "consumed");
    if (sameScope(operation.scope, scope(plugin)) && (operation.before || operation.native?.length || movedClipboard)) {
      // Prepared gestures already supply their complete committed patch. Keep
      // it directly; legacy multi-commit actions compose once at completion.
      // COW application shares untouched branches and the diff skips them.
      let data = operation.steps[0] || [];
      if (operation.steps.length > 1) {
        try { data = createScopedPatch(operation.before, applyScopedPatchSequence(operation.before, operation.steps)); }
        catch (_) { operation.interleaved = true; data = operation.steps.flat(); }
      }
      if (data.length || operation.native?.length || movedClipboard) appendAction(plugin, { label: operation.label, data,
        steps: operation.interleaved ? operation.steps : undefined,
        settings: createScopedPatch(operation.settings, settingsSnapshot(plugin)),
        ui: uiChanges(operation.ui, captureUi(plugin)),
        beforeClipboard: operation.clipboard, afterClipboard: plugin.graphSubtreeClipboard, native: operation.native,
        galleryRefresh: operation.galleryRefresh,
        cutTickets });
      const { isCanvasPath } = require("./canvas-entry-lifecycle.js");
      if (data.some(change => change.path.length === 1 && change.path[0] === "entries"
        && [...(change.added || []), ...(change.removed || [])].some(({ value }) => isCanvasPath(value?.canvas_path)))) {
        try { plugin.refreshSidebarViews?.(false, "data"); }
        catch (error) { console.error("Canvas Tag Studio could not refresh the Canvas Entry root", error); }
      }
      // Sidebar deletion can remove its own focused control and return focus
      // to the active Gallery. Keep undo reachable from that owning leaf just
      // as it is after a command applied to graph targets. Record the origin
      // before async work so a later tab switch cannot grant the wrong leaf.
      if (data.some(change => change.path.length === 1 && change.path[0] === "entries" && change.removed?.length)) {
        plugin._graphHistoryCommandContext = operation.originView;
      }
    }
    operation.finished = true;
    if ((operation.label === "Global remove tags" || ["applyGlobalTagAddSelectionToTargets", "runSavedAddTagCommand", "applyTagPresetToEntry", "overwriteGalleryTargetsWithPreset", "deleteGlobalRelation", "renameGlobalRelation"].some(name =>
      name.replace(/([a-z])([A-Z])/g, "$1 $2") === operation.label)) && operation.before) plugin._graphHistoryCommandContext = plugin.app?.workspace?.activeLeaf?.view;
  };
  // Capture before yielding: asynchronous settings persistence must not absorb another edit.
  record();
  const release = () => {
    if (plugin._graphHistoryOperation === operation) plugin._graphHistoryOperation = null;
    operation.resolveDone();
    drainGraphQueue(plugin);
  };
  // All database/reference changes have committed and been captured. Settings
  // I/O is serialized separately; it must not make the next synchronous edit fail.
  release();
  if (cleanup) return Promise.resolve(cleanup).catch(error => {
    console.error("Graph history relation settings save failed", error);
    new Notice("Graph changes were saved, but relation settings could not be saved.");
  });
}
function runGraphOperation(plugin, label, callback, options = {}) {
  if (!plugin?.db?.enabled || operations.getStore()?.suppressed) return callback();
  if (plugin._graphHistoryReplaying && operations.getStore()?.replay === plugin) return callback();
  if (plugin._graphHistoryReplayBusy) throw new Error("Graph history is still saving. Try again when it finishes.");
  if (currentOperation(plugin)) {
    assertGraphMutationScope(plugin.db);
    // An explicitly requested content change wins over an attachment-only
    // outer gesture. Unspecified nested database calls keep their owner's mode.
    if (options.galleryRefresh === "content") currentOperation(plugin).galleryRefresh = "content";
    return callback();
  }
  if (plugin._graphHistoryOperation) throw new Error("A graph edit is still saving. Try again when it finishes.");
  historyFor(plugin);
  const operation = { plugin, label, scope: scope(plugin), settings: settingsSnapshot(plugin), ui: captureUi(plugin),
    galleryRefresh: options.galleryRefresh,
    originView: plugin.app?.workspace?.activeLeaf?.view,
    tickets: require("../system-graph-clipboard.js").ticketStates(plugin),
    clipboard: plugin.graphSubtreeClipboard, commitLabels: [], steps: [], removedRelations: new Map(), finished: false };
  operation.done = new Promise(resolve => { operation.resolveDone = resolve; });
  plugin._graphHistoryOperation = operation;
  return operations.run(operation, () => {
    let result;
    try { result = callback(); }
    catch (error) { finishOperation(operation); throw error; }
    if (result && typeof result.then === "function") {
      return Promise.resolve(result).then(async value => { await finishOperation(operation); return value; },
        async error => { await finishOperation(operation); throw error; });
    }
    finishOperation(operation);
    return result;
  });
}
// These are database authoring APIs. Ensure/read/startup/repair APIs are deliberately absent.
const DATABASE_EDITS = ["runGraphEditBatch", "insertTagBetweenEdge", "createGraphEntry", "updateEntryById", "deleteEntryById", "renameNamedNode",
  "addTagToEntry", "addTagToEntryById", "transferEntrySubgraph", "addInstanceAttribute", "setInstanceAttributeRelType",
  "removeInstanceAttribute", "addPermanentAttribute", "setPermanentAttributeRelType", "removePermanentAttribute",
  "moveInstanceAttribute", "movePermanentAttribute", "setTagShownInAttributes", "promoteAttributeToTopLevel",
  "upsertTagDefinition", "mergeDuplicatePresetTags", "updateTagDefinitionById", "deleteTagDefinitionById", "removeTagFromEntry", "upsertField",
  "updateTagLabel", "deleteGlobalRelation", "renameGlobalRelation", "moveGraphPathRelationships", "setFullGraphState",
  "updateTagProperties", "updateLabelPropertyTemplates", "updateEntryProperties", "updateEntryAvatar",
  "updateEntryTagRecord", "updateTagParentRecord", "addTagParent", "removeTagParent", "swapEntryTagDirection",
  "swapTagParent", "clearEntryTagsAndInstanceCompositions"];
const PLUGIN_EDITS = ["applyGlobalTagAddSelectionToTargets", "runSavedAddTagCommand", "applyTagPresetToEntry",
  "overwriteGalleryTargetsWithPreset", "deleteGlobalRelation", "renameGlobalRelation", "renameGraphNode",
  "deleteGraphNode", "clearEntryTagsAndInstanceCompositions", "removeTagFromEntry", "deleteTagDefinitionById",
  "updateTagDefinitionById", "addTagToEntry", "mergeDuplicatePresetTags", "cleanupOrphanedContains"];
const VIEW_EDITS = ["deleteNode", "deleteEdge", "removeEdge", "swapEdge", "saveNodeField", "saveNodeProperties",
  "saveEntryProperties", "saveEdgeRecord", "saveEdgeField", "saveEdgeProperties", "createFullGraphEdge",
  "createFullGraphNode", "createFullGraphNodeAndEdge", "deleteFullGraphNode", "addFullGraphLabel"];
function wrapEdits(owner, names, plugin) {
  if (!owner) return;
  for (const name of names) {
    const original = owner[name];
    if (typeof original !== "function" || original._graphHistoryWrapped) continue;
    const label = name.replace(/([a-z])([A-Z])/g, "$1 $2");
    const wrapped = function(...args) {
      // Async user actions queue behind the current action; synchronous DB APIs retain their contract.
      if (name === "finalizeDetachedNodes" && plugin._graphHistoryReplaying) return { ok: true, attempted: 0, results: [] };
      const invoke = () => runGraphOperation(plugin, label, () => original.apply(this, args));
      // DB authoring APIs are synchronous. An async operation retains ownership
      // until it settles, while new async UI commands queue as separate actions.
      if (rendererOperations && owner === plugin.db && !operations.getStore()
        && plugin._graphHistoryOperation) {
        return operations.run(plugin._graphHistoryOperation, invoke);
      }
      const houseCreation = typeof this._createHouseEntryPath === "function" && (
        (name === "createFullGraphNode" && args[0] === "Entry" && !args[3]?.houseEntry?.existingEntryId)
        || (name === "createFullGraphNodeAndEdge" && args[1] === "Entry" && !args[0]?._temporaryCanvasRoot && !args[4]?.houseEntry?.existingEntryId));
      if (houseCreation || (name === "deleteGraphNode" && args[0]?.entityType === "entry")) return withoutGraphHistory(() => original.apply(this, args));
      if (!currentOperation(plugin) && (plugin._graphHistoryOperation || plugin._graphHistoryReplayBusy) && original.constructor.name === "AsyncFunction") {
        return new Promise((resolve, reject) => {
          const queuedScope = scope(plugin);
          (plugin._graphHistoryQueue ||= []).push(() => {
            if (!sameScope(queuedScope, scope(plugin)) || plugin._tagStudioUnloading) { reject(new Error("The active database changed before the graph edit could run.")); return; }
            try { resolve(invoke()); } catch (error) { reject(error); }
          });
        });
      }
      return invoke();
    };
    wrapped._graphHistoryWrapped = true;
    owner[name] = wrapped;
  }
}
function withoutGraphHistory(callback) { return operations.run({ suppressed: true }, callback); }
function addNativeHistoryStep(plugin, step) {
  // A Canvas relation picker may yield before adding its native boundary. The
  // serialized renderer owner still holds the same gesture across that await.
  const operation = persistenceOperation(plugin);
  if (!operation) throw new Error("Native Canvas history must join a clipboard operation.");
  (operation.native ||= []).push(step);
}
function wrapMaintenance(owner, names) {
  if (!owner) return;
  for (const name of names) {
    const original = owner[name];
    if (typeof original !== "function" || original._graphHistoryWrapped) continue;
    const wrapped = function(...args) { return withoutGraphHistory(() => original.apply(this, args)); };
    wrapped._graphHistoryWrapped = true;
    owner[name] = wrapped;
  }
}
function installGraphHistory(plugin) {
  if (typeof plugin.saveSettings === "function" && !plugin.saveSettings._graphHistoryWrapped) {
    const save = plugin.saveSettings;
    const wrapped = function(...args) {
      const previous = this._graphHistorySettingsSave || Promise.resolve();
      const next = previous.catch(() => {}).then(() => save.apply(this, args));
      this._graphHistorySettingsSave = next;
      return next;
    };
    wrapped._graphHistoryWrapped = true;
    plugin.saveSettings = wrapped;
  }
  wrapEdits(plugin, PLUGIN_EDITS, plugin);
  wrapEdits(plugin.db, DATABASE_EDITS, plugin);
  wrapMaintenance(plugin.db, ["initialize", "close", "rebuildFromNeo4j", "onRename",
    "ensureVaultFileEntries", "consolidateHouseImageEntries", "applyHouseMigrationCleanupPlan",
    "applyApprovedMissingHouseEntryDeletions", "applyReviewedMissingHouseEntryActions", "applyHouseFilesystemProjection",
    "applyHouseCliProjection", "applyHouseIconRecovery", "repairMissingHouseEntryAvatars", "migrateStandaloneHouseImageNodeIds"]);
}
function installGraphViewHistory(renderer) {
  installGraphHistory(renderer.plugin);
  wrapEdits(renderer.editorView, VIEW_EDITS, renderer.plugin);
  wrapEdits(renderer, ["_createTagInstanceAndEdge", "_createEdgeWithLabel", "deleteNode"], renderer.plugin);
  wrapEdits(renderer.adapter, ["createEdgeWithLabel", "deleteEdgeRecord", "deleteNode"], renderer.plugin);
  wrapEdits(renderer.editorView?.session, ["deleteEdge", "deleteIncidentEdges", "finalizeDetachedNodes"], renderer.plugin);
  wrapMaintenance(renderer.editorView, ["migrateLegacyEdges"]);
}
async function replayGraphHistory(plugin, redo = false, expectedAction = null) {
  const requestedScope = scope(plugin);
  while (plugin._graphHistoryOperation || plugin._graphHistoryReplayBusy) {
    await (plugin._graphHistoryOperation?.done || plugin._graphHistoryReplayDone);
    if (!sameScope(requestedScope, scope(plugin)) || plugin._tagStudioUnloading) return false;
  }
  const history = historyFor(plugin), source = redo ? history.redo : history.undo, target = redo ? history.undo : history.redo;
  if (!source.length || plugin._graphHistoryReplayBusy || plugin.graphPasteBusy) return false;
  const action = source.at(-1), reverse = !redo;
  if (expectedAction && action !== expectedAction) {
    new Notice("Undo or redo the newer plugin edit first."); return false;
  }
  plugin._graphHistoryReplaying = true;
  plugin._graphHistoryReplayBusy = true;
  let resolveReplay;
  plugin._graphHistoryReplayDone = new Promise(resolve => { resolveReplay = resolve; });
  try {
    const native = [];
    for (const step of action.native || []) native.push(await step.prepare(reverse));
    if (!sameScope(requestedScope, scope(plugin)) || plugin._tagStudioUnloading) return false;
    const settings = applyScopedPatch(settingsSnapshot(plugin), action.settings, reverse);
    const ui = prepareUiReplay(plugin, action.ui || [], reverse);
    const policy = plugin.getFamilyRelationPolicy?.();
    const options = { historySteps: action.steps, ...(policy ? { familyPolicy: { ...policy, sharedTagRelationLabels: settings.sharedTagRelationLabels ?? policy.sharedTagRelationLabels } } : {}) };
    const replayDb = requestedScope.db;
    if (action.data.length && !operations.run({ replay: plugin }, () => (replayDb.applyGraphHistoryPatch || replayDb.applyGraphClipboardPatch).call(replayDb, action.data, reverse, options))) throw new Error("Could not restore the graph edit.");
    try { for (const step of native) await step.apply(); }
    catch (error) {
      // Native imports normally cannot fail after preflight. If an interacting
      // plugin throws, compensate both sides before leaving history untouched.
      try { for (const step of native.slice().reverse()) await step.rollback(); }
      finally {
        if (action.data.length) operations.run({ replay: plugin }, () => (replayDb.applyGraphHistoryPatch || replayDb.applyGraphClipboardPatch).call(replayDb,
          action.data, !reverse, { historySteps: action.steps, ...(policy ? { familyPolicy: policy } : {}) }));
      }
      throw error;
    }
    // Native file I/O may have yielded while the database connection changed.
    // Keep the committed edit's settings, clipboard, and history with its owner.
    if (!sameScope(requestedScope, scope(plugin)) || plugin._tagStudioUnloading) return false;
    assignSettings(plugin, settings);
    // Ordinary actions must not undo a later copy or Escape.
    if (action.beforeClipboard !== action.afterClipboard) {
      plugin.graphSubtreeClipboard = reverse ? action.beforeClipboard : action.afterClipboard;
      // Runtime capabilities are restored independently of the system selection.
    }
    require("../system-graph-clipboard.js").replayTickets(plugin, action.cutTickets || [], reverse);
    for (const { session, renderer, records, pins, editorState } of ui) {
      try {
        for (const record of session.getDetachedNodes()) session.forgetDetachedNode(record.id);
        renderer.editorView.restoreHistoryState?.(editorState);
        session.restoreDetachedNodes(records);
        renderer._pendingPinPositions = new Map(pins);
      } catch (error) { console.error("Graph history detached view restore failed", error); }
    }
    source.pop(); target.push(action);
    // Native Canvas history adds/removes actual cards; it still needs a full
    // refresh even when joined to an attachment transfer.
    refresh(plugin, action.native?.length ? "content" : action.galleryRefresh);
    if (action.settings.length) {
      try { await plugin.saveSettings?.(); }
      catch (error) { console.error("Graph history settings save failed", error); new Notice("Graph history was restored, but relation settings could not be saved."); }
    }
    return true;
  } catch (error) {
    console.error("Graph history replay failed", error);
    new Notice(`Could not ${redo ? "redo" : "undo"} ${action.label || "graph edit"}: ${error.message}`);
    return false;
  } finally {
    plugin._graphHistoryReplaying = false; plugin._graphHistoryReplayBusy = false;
    resolveReplay();
    drainGraphQueue(plugin);
  }
}
function registerGraphHistoryShortcuts(plugin) {
  if (plugin._graphHistoryKeysRegistered) return;
  plugin._graphHistoryKeysRegistered = true;
  plugin.registerDomEvent(window, "keydown", event => handleGraphHistoryKey(plugin, event), true);
}
function handleGraphHistoryKey(plugin, event) {
  if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey) || String(event.key).toLowerCase() !== "z"
    || plugin.isEditableDomTarget?.(event.target) || event.target?.closest?.('input, textarea, [contenteditable="true"], .cm-editor')) return false;
  const activeView = plugin.app?.workspace?.activeLeaf?.view;
  const renderers = [...(plugin.subtreeCutPasteRenderers || [])];
  const inGraph = renderers.some(renderer => (
    renderer.canvas === event.target || renderer.containerEl?.contains?.(event.target)
    || renderer.editorView?.containerEl?.contains?.(event.target) || renderer.editorView?.rootEl?.contains?.(event.target)
    || renderer.editorView?.inspectorEl?.contains?.(event.target) || renderer.editorView?.panelView?.containerEl?.contains?.(event.target)
    || renderer.editorView === activeView || renderer.editorView?.panelView === activeView));
  // A command applied to graph targets may return focus to a gallery instead of a graph canvas.
  if (!inGraph && (!plugin._graphHistoryCommandContext || plugin._graphHistoryCommandContext !== activeView)) return false;
  if (!inGraph && ["markdown", "canvas"].includes(activeView?.getViewType?.())) return false;
  const history = historyFor(plugin);
  if (!(event.shiftKey ? history.redo : history.undo).length) return false;
  event.preventDefault(); event.stopImmediatePropagation();
  void replayGraphHistory(plugin, !!event.shiftKey);
  return true;
}
module.exports = { historyFor, sameScope, scope, settingsSnapshot, captureUi, uiChanges, runGraphOperation,
  canvasEntryCleanupScope, withCanvasConnectionHistory,
  recordCommittedGraphChange, recordCommittedGraphPatch, assertGraphMutationScope, collectRelationCleanup, installGraphHistory, installGraphViewHistory,
  replayGraphHistory, handleGraphHistoryKey, registerGraphHistoryShortcuts, withoutGraphHistory, addNativeHistoryStep };
