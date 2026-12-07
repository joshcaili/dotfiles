const broker = require("../domain/services/system-graph-clipboard.js");
const { Notice } = require("obsidian");
const { randomUUID } = require("crypto");
const { clone, equal, createScopedPatch, applyScopedPatch } = require("../domain/services/graph/graph-clipboard-patch.js");
const { newCardDates, withoutLastOpened, preserveLastOpened } = require("../domain/canvas-node-dates.js");
const { historyFor, scope, sameScope, runGraphOperation, replayGraphHistory, addNativeHistoryStep, withoutGraphHistory, captureUi, settingsSnapshot } = require("../domain/services/graph/graph-history-service.js");
const { captureEntryClipboard, commitEntryCut, commitEntryPaste, clipboardState, refresh, forgetSubtree } = require("../domain/services/graph/graph-cut-paste.js");
const { existingEntry, canvasEntryTarget, stageEntryTargets } = require("../domain/services/entry-clipboard-targets.js");
const { graphHasKeyboardFocus, handleGalleryClipboardKey } = require("../ui/entry-clipboard-shortcuts.js");
const { prepareGraphSubtreeRemoval } = require("../domain/services/graph/graph-subtree-removal.js");
const { forgetRemovedGraphNodes } = require("../domain/services/graph/graph-node-removal-service.js");
const { captureCanvasBatch, prepareCanvasBatchCut, prepareCanvasBatchPaste } = require("../domain/services/graph/canvas-batch-clipboard.js");

const CLIPBOARD_TYPE = "application/x-tagstudio-entry-attachments";
const pathFor = record => record.leaf.view.file?.path || record.leaf.view.getFile?.()?.path;
const historyState = canvas => canvas.history?.data?.[canvas.history.current];
const selectedCards = canvas => [...(canvas.selection || [])].map(item => item.node || item).filter(item => item.getData?.()?.type || item.type);
function editable(plugin, event) {
  const doc = event.target?.ownerDocument || globalThis.document;
  return event.isComposing || plugin.isEditableDomTarget?.(event.target)
    || event.target?.closest?.('input, textarea, select, [contenteditable="true"], .cm-editor, .canvas-node-content.is-editing')
    || doc?.activeElement?.closest?.('input, textarea, [contenteditable="true"], .cm-editor, .canvas-node-content.is-editing')
    || doc?.querySelector?.(".modal-container");
}
function stop(event) { event.preventDefault(); event.stopImmediatePropagation(); }
function flushHistory(canvas) {
  canvas.requestPushHistory?.run?.();
  const data = canvas.getData();
  if (!equal(historyState(canvas), data)) canvas.pushHistory(clone(data));
}

function applyCanvasPatch(plugin, path, data, patch, reverse) {
  const next = preserveLastOpened(applyScopedPatch(withoutLastOpened(data), patch, reverse), data);
  return plugin.canvasNodeDates?.retainOpened(path, next) || next;
}

/** Native snapshots remain ordinary Canvas JSON. The journal and graph actions
 * live in memory, never on cards (ordinary native copies must carry no metadata).
 */
function createNativeStep(plugin, record, beforeData, afterData, beforeState) {
  const canvas = record.canvas, path = pathFor(record), requestedScope = scope(plugin);
  const patch = createScopedPatch(withoutLastOpened(beforeData), withoutLastOpened(afterData));
  const step = { beforeState, afterState: null,
    prepare(reverse) {
      if (!sameScope(requestedScope, scope(plugin)) || !record.closed && pathFor(record) !== path) throw new Error("The Canvas clipboard history belongs to another context.");
      if (record.closed) return prepareSavedCanvas(plugin, path, patch, reverse);
      const expected = reverse ? step.afterState : step.beforeState;
      const replacement = reverse ? step.beforeState : step.afterState;
      if (!expected || historyState(canvas) !== expected || !canvas.history.data.includes(replacement)) {
        throw new Error("Undo or redo the newer Canvas edit first.");
      }
      const original = clone(canvas.getData()), index = canvas.history.current;
      const updated = applyCanvasPatch(plugin, path, original, patch, reverse);
      let applied = false;
      const importState = data => {
        record.replaying = true;
        try {
          canvas.importData(data, true);
          canvas.data = data;
          canvas.view?.requestSave?.();
          canvas.updateHistoryUI?.();
        } finally { record.replaying = false; }
      };
      return {
        apply() {
          applied = true;
          importState(updated);
          canvas.history.current = canvas.history.data.indexOf(replacement);
          canvas.updateHistoryUI?.();
        },
        rollback() { if (applied) { importState(original); canvas.history.current = index; canvas.updateHistoryUI?.(); } }
      };
    }
  };
  return step;
}

/** Closing a tab discards native history but must not strand a pending cut.
 * The same scoped node/edge patch can restore its saved Canvas through graph
 * history, preserving unrelated edits made after the tab was closed.
 */
async function prepareSavedCanvas(plugin, path, patch, reverse) {
  const vault = plugin.app.vault, file = vault.getAbstractFileByPath(path);
  if (!file || file.extension !== "canvas") throw new Error("The original Canvas no longer exists.");
  const read = async () => JSON.parse(await vault.cachedRead(file));
  applyCanvasPatch(plugin, path, await read(), patch, reverse);
  const update = async direction => {
    if (typeof vault.process === "function") {
      await vault.process(file, raw => JSON.stringify(applyCanvasPatch(plugin, path, JSON.parse(raw), patch, direction), null, 2));
    } else {
      const next = applyCanvasPatch(plugin, path, await read(), patch, direction);
      await vault.modify(file, JSON.stringify(next, null, 2));
    }
  };
  let applied = false;
  return {
    async apply() {
      if (!patch.length) return;
      await update(reverse);
      applied = true;
    },
    async rollback() {
      if (!applied) return;
      await update(!reverse);
    }
  };
}

function registerNativeEntryClipboard(plugin, hostWindow = globalThis.window) {
  const records = new Map();
  let disposed = false;
  const report = error => { console.error("Entry/card operation failed", error); new Notice(error.message); };
  const galleryClipboard = event => {
    const view = plugin.app.workspace.activeLeaf?.view;
    const gallery = typeof view?.getSelectedTagTargets === "function" && typeof view?.isGalleryKeyboardContext === "function"
      ? view : plugin.gallerySelectionOwner;
    return !!(gallery && handleGalleryClipboardKey(gallery, event));
  };
  const current = event => {
    if (disposed || !plugin.db?.enabled || editable(plugin, event) || graphHasKeyboardFocus(plugin, event)) return null;
    const leaf = plugin.app.workspace.activeLeaf;
    if (leaf?.view?.getViewType?.() !== "canvas" || !leaf.view.canvas || leaf.view.canvas.readonly) return null;
    reconcile();
    return records.get(leaf.view.canvas);
  };
  const bind = (record, name, factory) => {
    const canvas = record.canvas, original = canvas[name];
    if (typeof original !== "function") return;
    const descriptor = Object.getOwnPropertyDescriptor(canvas, name);
    const implementation = factory(original);
    const wrapper = function(...args) {
      // Later plugins may retain our function inside their own wrapper. Leave
      // their wrapper installed, and make this retained layer inert on unload.
      return (disposed || record.closed ? original : implementation).apply(this, args);
    };
    canvas[name] = wrapper;
    record.cleanups.push(() => {
      if (canvas[name] !== wrapper) return;
      if (descriptor) Object.defineProperty(canvas, name, descriptor); else delete canvas[name];
    });
  };
  const rememberAction = (record, step) => {
    const history = historyFor(plugin), action = history.undo.at(-1);
    const states = new Set(record.canvas.history.data);
    record.journal = record.journal.filter(item => states.has(item.step.beforeState) && states.has(item.step.afterState)
      && (history.undo.includes(item.action) || history.redo.includes(item.action)));
    if (action?.native?.includes(step)) record.journal.push({ action, step });
  };
  const finishBoundary = (record, step) => {
    record.canvas.requestPushHistory?.cancel?.();
    record.canvas.pushHistory(clone(record.canvas.getData()));
    step.afterState = historyState(record.canvas);
    rememberAction(record, step);
  };
  const restoreNative = (record, beforeData, beforeState) => {
    record.replaying = true;
    try {
      record.canvas.importData(beforeData, true);
      record.canvas.data = beforeData;
      if (beforeState && record.canvas.history.data.includes(beforeState)) record.canvas.history.current = record.canvas.history.data.indexOf(beforeState);
      record.canvas.requestPushHistory?.cancel?.();
      record.canvas.view?.requestSave?.();
      record.canvas.updateHistoryUI?.();
    } finally { record.replaying = false; }
  };
  // Canvas removes a selection one card at a time. Delay the save until the
  // synchronous gesture finishes so all cards share one database/native step.
  const flushDeletion = record => {
    const pending = record.deletion;
    if (!pending) return true;
    record.deletion = null;
    const canvas = record.canvas, db = plugin.db;
    let history, beforeDb, beforeUndo, beforeRedo, beforeJournal, beforeUi, beforeStandalone, beforeSettings;
    try {
      if (!sameScope(pending.scope, scope(plugin)) || !db?.enabled || db._closed || pending.path !== pathFor(record)) {
        throw new Error("The database or Canvas changed before the card deletion could save.");
      }
      const removedIds = new Set(pending.beforeData.nodes.filter(node => !canvas.nodes.has(String(node.id))).map(node => String(node.id)));
      const entries = db.data.entries.filter(entry => entry.canvas_path === pending.path && removedIds.has(String(entry.node_id)));
      if (!entries.length) {
        if (removedIds.size || pending.saveArgs) record.saveOriginal.apply(canvas, pending.saveArgs || []);
        return true;
      }
      history = historyFor(plugin);
      beforeDb = clone(db.data); beforeUndo = history.undo.slice(); beforeRedo = history.redo.slice();
      beforeJournal = record.journal.slice();
      beforeUi = captureUi(plugin); beforeSettings = settingsSnapshot(plugin);
      if (plugin.tagGraphStandaloneNodes) beforeStandalone = new Map(plugin.tagGraphStandaloneNodes);
      const step = createNativeStep(plugin, record, pending.beforeData, clone(canvas.getData()), pending.beforeState);
      runGraphOperation(plugin, "Delete Canvas cards and attachments", () => {
        const result = prepareGraphSubtreeRemoval(db.data, entries[0].id, {
          contextEntryId: entries[0].id, preserveOtherEntries: true, additionalEntryIds: entries.slice(1).map(entry => entry.id)
        });
        if (!result.ok) throw new Error("Could not prepare Canvas attachment cleanup.");
        if (!db.applyGraphClipboardPatch(createScopedPatch(db.data, result.data))) throw new Error("Could not save Canvas attachment cleanup.");
        record.saveOriginal.call(canvas, false);
        const remaining = new Set([...db.data.tags, ...db.data.entries, ...(db.data.full_graph?.nodes || [])].map(row => String(row.id)));
        const removed = [...beforeDb.tags, ...beforeDb.entries, ...(beforeDb.full_graph?.nodes || [])]
          .map(row => String(row.id)).filter(id => !remaining.has(id));
        forgetRemovedGraphNodes(plugin, { removedNodeIds: removed, preservedNodeIds: result.preservedNodeIds });
        addNativeHistoryStep(plugin, step);
      });
      finishBoundary(record, step);
      refresh(plugin);
      return true;
    } catch (error) {
      try {
        if (beforeDb && sameScope(pending.scope, scope(plugin))) {
          const patch = createScopedPatch(beforeDb, db.data);
          if (patch.length && !withoutGraphHistory(() => db.applyGraphClipboardPatch(patch, true, { historySteps: [patch] }))) {
            throw new Error("Could not restore the previous Canvas attachments.");
          }
          history.undo = beforeUndo; history.redo = beforeRedo;
          record.journal = beforeJournal;
          for (const owner of beforeUi) {
            const session = owner.view.session;
            if (session.contextId !== owner.context) continue;
            for (const node of session.getDetachedNodes()) session.forgetDetachedNode(node.id);
            owner.view.restoreHistoryState?.(owner.editorState);
            session.restoreDetachedNodes(owner.records);
            const renderer = [...(plugin.subtreeCutPasteRenderers || [])].find(current => current.editorView === owner.view);
            if (renderer) renderer._pendingPinPositions = new Map(owner.pins);
          }
          if (beforeStandalone) plugin.tagGraphStandaloneNodes = beforeStandalone;
          if (!equal(beforeSettings, settingsSnapshot(plugin))) {
            for (const key of Object.keys({ ...settingsSnapshot(plugin), ...beforeSettings })) {
              if (Object.hasOwn(beforeSettings, key)) plugin[key] = beforeSettings[key]; else delete plugin[key];
            }
            Promise.resolve(plugin.saveSettings?.()).catch(report);
          }
        }
      } catch (rollbackError) { report(rollbackError); }
      if (pending.path === pathFor(record)) {
        restoreNative(record, pending.beforeData, pending.beforeState);
        Object.assign(canvas.history, pending.beforeHistory);
        canvas.deselectAll?.();
        for (const id of pending.selection) {
          const node = canvas.nodes.get(id);
          if (node) { if (canvas.select) canvas.select(node); else canvas.selection?.add(node); }
        }
      }
      report(error);
      return false;
    }
  };
  const beginDeletion = record => {
    const canvas = record.canvas;
    if (record.deletion || record.replaying || record.importing || record.cut || record.paste
      || !plugin.db?.enabled || plugin.db._closed || plugin._tagStudioUnloading || canvas.readonly) return;
    flushHistory(canvas);
    const pending = { scope: scope(plugin), path: pathFor(record), beforeData: clone(canvas.getData()), beforeState: historyState(canvas),
      beforeHistory: { data: canvas.history.data.slice(), current: canvas.history.current }, selection: selectedCards(canvas).map(node => String(node.id)) };
    record.deletion = pending;
    queueMicrotask(() => { if (record.deletion === pending) flushDeletion(record); });
  };
  function attach(leaf) {
    const canvas = leaf.view.canvas;
    const record = { canvas, leaf, path: leaf.view.file?.path, cleanups: [], journal: [], replaying: false };
    // These APIs are present in the installed Obsidian Canvas implementation.
    if (!canvas.getData || !canvas.importData || !canvas.pushHistory || !canvas.requestSave || !Array.isArray(canvas.history?.data)) return;
    record.saveOriginal = canvas.requestSave;
    records.set(canvas, record);
    bind(record, "removeNode", original => function(node, ...args) {
      if (!record.replaying && record.cut?.nodeId === String(node?.id)) {
        flushHistory(canvas);
        record.cut.beforeData = clone(canvas.getData());
        record.cut.beforeState = historyState(canvas);
        record.cut.beforeHistory = { data: canvas.history.data.slice(), current: canvas.history.current };
      } else if (canvas.nodes.has(String(node?.id))) beginDeletion(record);
      return original.call(this, node, ...args);
    });
    bind(record, "deleteSelection", original => function(...args) {
      // Selected edges can be removed before the first selected card.
      if (selectedCards(canvas).length) beginDeletion(record);
      return original.apply(this, args);
    });
    for (const name of ["clear", "unload"]) bind(record, name, original => function(...args) {
      // Importing a snapshot and closing a tab also dispose native nodes.
      if (!record.replaying && !record.importing) flushDeletion(record);
      record.importing = (record.importing || 0) + 1;
      try { return original.apply(this, args); }
      finally { record.importing--; }
    });
    bind(record, "importData", original => function(data, clear, ...args) {
      if (!record.replaying && !flushDeletion(record)) return;
      if (!record.replaying && record.paste && !clear && data?.nodes?.length === 1) {
        flushHistory(canvas);
        record.paste.beforeData = clone(canvas.getData());
        record.paste.beforeState = historyState(canvas);
        record.paste.beforeHistory = { data: canvas.history.data.slice(), current: canvas.history.current };
        record.paste.nodeId = String(data.nodes[0].id);
      }
      record.importing = (record.importing || 0) + 1;
      try { return original.call(this, data, clear, ...args); }
      finally { record.importing--; }
    });
    bind(record, "requestSave", original => function(...args) {
      if (record.batch) return;
      if (record.replaying) return original.apply(this, args);
      if (record.deletion) { record.deletion.saveArgs = args; return; }
      const cut = record.cut, paste = record.paste;
      const pending = cut?.beforeData && !canvas.nodes.has(cut.nodeId) ? cut
        : paste?.beforeData && canvas.nodes.has(paste.nodeId) ? paste : null;
      if (!pending) return original.apply(this, args);
      clearTimeout(record.cutTimer); clearTimeout(record.pasteTimer);
      record.cut = null; record.paste = null;
      const history = historyFor(plugin), requestedScope = scope(plugin);
      const beforeDb = clone(plugin.db.data), beforeClipboard = plugin.graphSubtreeClipboard;
      const beforeTickets = broker.ticketStates(plugin);
      const undoLength = history.undo.length, previousRedo = history.redo.slice();
      try {
        if (!sameScope(pending.clipboard.scope, scope(plugin)) || pending.path !== pathFor(record)) throw new Error("The database or Canvas changed before the clipboard operation saved.");
        const step = createNativeStep(plugin, record, pending.beforeData, clone(canvas.getData()), pending.beforeState);
        runGraphOperation(plugin, pending === cut ? "Cut Canvas card and attachments" : "Move Canvas card and attachments", () => {
          if (pending === cut) commitEntryCut(plugin, pending.clipboard);
          else {
            if (plugin.graphSubtreeClipboard !== pending.clipboard) throw new Error("The clipboard changed before the move could save.");
            const entryId = pending.clipboard.sourceId;
            commitEntryPaste(plugin, [entryId], pending.clipboard, data => {
              const entry = data.entries.find(row => String(row.id) === entryId);
              if (!entry) throw new Error("The cut Entry no longer exists.");
              if (data.entries.some(row => String(row.id) !== entryId && row.canvas_path === pathFor(record) && String(row.node_id) === pending.nodeId)) throw new Error("The destination card ID already belongs to another Entry.");
              entry.canvas_path = pathFor(record); entry.node_id = pending.nodeId;
              return data;
            }, { nativeMove: true });
          }
          addNativeHistoryStep(plugin, step);
        });
        // Clipboard boundaries get their own native history entry, without
        // the debounced save later inserting an unpaired duplicate snapshot.
        const result = original.call(this, false);
        finishBoundary(record, step);
        if (pending === paste && pending.clipboard.native) {
          plugin.canvasNodeDates?.linkMove(pending.clipboard.native.sourcePath, pathFor(record), pending.nodeId);
        }
        return result;
      } catch (error) {
        if (sameScope(requestedScope, scope(plugin))) {
          const rollback = createScopedPatch(beforeDb, plugin.db.data);
          if (rollback.length) withoutGraphHistory(() => plugin.db.applyGraphClipboardPatch(rollback, true));
          history.undo.length = undoLength; history.redo = previousRedo;
          const transitions = broker.ticketChanges(plugin, beforeTickets);
          broker.replayTickets(plugin, transitions, true);
          clipboardState(plugin, beforeClipboard);
          refresh(plugin);
        }
        restoreNative(record, pending.beforeData, pending.beforeState);
        if (pending.beforeHistory) Object.assign(canvas.history, pending.beforeHistory);
        report(error);
        return false;
      }
    });
    for (const [name, redo] of [["undo", false], ["redo", true]]) bind(record, name, original => function(...args) {
      if (!record.replaying && !flushDeletion(record)) return false;
      if (!record.replaying) flushHistory(canvas);
      const state = historyState(canvas);
      const item = record.journal.slice().reverse().find(item => (redo ? item.step.beforeState : item.step.afterState) === state);
      if (!record.replaying && item) return replayGraphHistory(plugin, redo, item.action);
      const replaying = record.replaying;
      record.replaying = true;
      try { return original.apply(this, args); }
      finally { record.replaying = replaying; }
    });
  }
  function reconcile() {
    if (disposed) return;
    const leaves = plugin.app.workspace.getLeavesOfType("canvas");
    const present = new Set(leaves.map(leaf => leaf.view?.canvas));
    for (const [canvas, record] of records) if (!present.has(canvas) || record.path !== pathFor(record)) {
      flushDeletion(record);
      record.closed = true;
      clearTimeout(record.cutTimer); clearTimeout(record.pasteTimer);
      record.cleanups.forEach(cleanup => cleanup()); records.delete(canvas);
    }
    for (const leaf of leaves) {
      const canvas = leaf.view?.canvas;
      if (canvas && !records.has(canvas)) attach(leaf);
      else if (records.has(canvas)) records.get(canvas).leaf = leaf;
    }
  }
  const boundaryRollback = record => {
    const requestedScope = scope(plugin), beforeDb = clone(plugin.db.data), beforeClipboard = plugin.graphSubtreeClipboard;
    const beforeTickets = broker.ticketStates(plugin), history = historyFor(plugin);
    const previousUndo = history.undo.slice(), previousRedo = history.redo.slice();
    const beforeSettings = settingsSnapshot(plugin);
    const beforeData = clone(record.canvas.getData()), beforeState = historyState(record.canvas);
    const nativeHistory = { data: record.canvas.history.data.slice(), current: record.canvas.history.current };
    const selection = selectedCards(record.canvas).map(node => String(node.id)), journal = record.journal.slice();
    return () => {
      if (sameScope(requestedScope, scope(plugin))) {
        const patch = createScopedPatch(beforeDb, plugin.db.data);
        if (patch.length) withoutGraphHistory(() => {
          if (!plugin.db.applyGraphClipboardPatch(patch, true)) throw new Error("Could not restore the previous Canvas attachment association.");
        });
        broker.replayTickets(plugin, broker.ticketChanges(plugin, beforeTickets), true);
        clipboardState(plugin, beforeClipboard);
        history.undo = previousUndo; history.redo = previousRedo;
        if (!equal(beforeSettings, settingsSnapshot(plugin))) {
          for (const key of Object.keys({ ...settingsSnapshot(plugin), ...beforeSettings })) {
            if (Object.hasOwn(beforeSettings, key)) plugin[key] = beforeSettings[key]; else delete plugin[key];
          }
          Promise.resolve(plugin.saveSettings?.()).catch(report);
        }
        refresh(plugin);
      }
      restoreNative(record, beforeData, beforeState);
      Object.assign(record.canvas.history, nativeHistory);
      record.journal = journal;
      record.canvas.deselectAll?.();
      record.canvas.selection.clear();
      for (const id of selection) {
        const node = record.canvas.nodes.get(id);
        if (node) { if (record.canvas.select) record.canvas.select(node); else record.canvas.selection.add(node); }
      }
    };
  };
  const commitBatch = (record, clipboard, cutting, nativeData, nodeIds) => {
    const canvas = record.canvas, liveCut = clipboard.mode === "cut";
    flushHistory(canvas);
    const rollback = boundaryRollback(record);
    const beforeData = clone(canvas.getData()), beforeState = historyState(canvas);
    try {
      record.batch = true;
      record.importing = (record.importing || 0) + 1;
      runGraphOperation(plugin, cutting ? "Cut Canvas cards and attachments" : "Paste Canvas cards and attachments", () => {
        if (cutting) broker.assertPrepared(plugin, clipboard);
        if (cutting || liveCut) {
          const before = plugin.db.data;
          const next = cutting ? prepareCanvasBatchCut(before, clipboard.snapshot)
            : prepareCanvasBatchPaste(before, clipboard.snapshot, pathFor(record), nodeIds);
          const patch = createScopedPatch(before, next);
          if (patch.length && !plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not save Canvas batch attachments.");
          if (cutting) broker.activate(plugin, clipboard);
        }
        if (cutting) {
          const ids = new Set(clipboard.snapshot.items.map(item => item.node.id));
          for (const edge of beforeData.edges) if (ids.has(edge.fromNode) || ids.has(edge.toNode)) {
            const nativeEdge = canvas.edges?.get(edge.id);
            if (nativeEdge) canvas.removeEdge(nativeEdge);
          }
          for (const id of ids) canvas.removeNode(canvas.nodes.get(id));
        } else canvas.importData(nativeData, false);
        record.saveOriginal.call(canvas, false);
        if (!cutting && liveCut) {
          forgetSubtree(plugin, clipboard.snapshot.ids);
          broker.consume(plugin, clipboard);
        }
        clipboardState(plugin, cutting ? clipboard : null);
        const step = createNativeStep(plugin, record, beforeData, clone(canvas.getData()), beforeState);
        addNativeHistoryStep(plugin, step);
        finishBoundary(record, step);
      });
      // The history action is available only after its operation has finished.
      const action = historyFor(plugin).undo.at(-1);
      for (const step of action?.native || []) if (step.afterState === historyState(canvas)) rememberAction(record, step);
      if (!cutting) {
        canvas.deselectAll?.(); canvas.selection.clear();
        for (const node of nativeData.nodes) {
          const currentNode = canvas.nodes.get(node.id);
          if (canvas.select) canvas.select(currentNode); else canvas.selection.add(currentNode);
        }
        if (liveCut) for (const [sourceId, destinationId] of nodeIds) {
          plugin.canvasNodeDates?.linkMove(clipboard.snapshot.sourcePath, pathFor(record), sourceId, destinationId);
        }
      }
    } catch (error) {
      rollback();
      throw error;
    } finally { record.batch = false; record.importing--; }
    refresh(plugin);
  };
  const pasteBatch = (record, clipboard, link) => {
    if (link) throw new Error("Paste a Canvas card batch with Cmd/Ctrl+V.");
    const liveCut = clipboard.mode === "cut", snapshot = clipboard.snapshot;
    const destinationPath = pathFor(record);
    const sourceEntries = new Map(snapshot.items.map(({ node, attachments }) => [node.id, attachments?.sourceId]));
    if (liveCut && snapshot.items.some(({ node }) => record.canvas.nodes.has(node.id))) {
      throw new Error("A Canvas card or edge with a cut ID already exists here.");
    }
    // An Entry can still claim an ID even if its card is absent. Keep that
    // binding intact and allocate a new ID for the incoming card.
    const reservedByEntry = new Set();
    for (const entry of plugin.db.data.entries) {
      if (entry.canvas_path !== destinationPath) continue;
      const id = String(entry.node_id);
      if (destinationPath !== snapshot.sourcePath || sourceEntries.get(id) !== String(entry.id)) reservedByEntry.add(id);
    }
    const usedIds = new Set([...record.canvas.nodes.keys(), ...sourceEntries.keys(), ...reservedByEntry]);
    const mapping = new Map();
    for (const { node } of snapshot.items) {
      let id = node.id;
      if (!liveCut || reservedByEntry.has(id)) {
        do { id = randomUUID(); } while (usedIds.has(id));
        usedIds.add(id);
      }
      mapping.set(node.id, id);
    }
    const nodes = snapshot.items.map(item => {
      let node = { ...clone(item.node), id: mapping.get(item.node.id) };
      if (!liveCut && plugin.canvasNodeDates?.enabled) node = newCardDates(node);
      return node;
    });
    const edges = snapshot.edges.map(edge => ({ ...clone(edge), id: liveCut ? edge.id : randomUUID(),
      fromNode: mapping.get(edge.fromNode), toNode: mapping.get(edge.toNode) }));
    if (nodes.some(node => record.canvas.nodes.has(node.id)) || edges.some(edge => record.canvas.edges?.has(edge.id))) {
      throw new Error("A Canvas card or edge with a cut ID already exists here.");
    }
    const bbox = record.canvas.getViewportBBox?.();
    if (bbox) {
      const minX = Math.min(...nodes.map(node => node.x)), maxX = Math.max(...nodes.map(node => node.x + node.width));
      const minY = Math.min(...nodes.map(node => node.y)), maxY = Math.max(...nodes.map(node => node.y + node.height));
      const dx = (bbox.minX + bbox.maxX - minX - maxX) / 2, dy = (bbox.minY + bbox.maxY - minY - maxY) / 2;
      for (const node of nodes) { node.x += dx; node.y += dy; }
    }
    commitBatch(record, clipboard, false, { nodes, edges }, mapping);
  };
  const onCopyOrCut = (event, mode) => {
    if (galleryClipboard(event)) return;
    const record = current(event);
    if (!record) return;
    if (!flushDeletion(record)) { stop(event); return; }
    try {
      historyFor(plugin);
      if (record.batch || record.cut || plugin._entryClipboardResolving || plugin.graphPasteBusy) {
        stop(event); throw new Error("A clipboard operation is still saving.");
      }
      const cards = selectedCards(record.canvas);
      if (cards.length > 1) {
        stop(event);
        if (!event.clipboardData) throw new Error("System clipboard access is unavailable.");
        const entryIds = new Map(cards.map(card => [String(card.id), existingEntry(plugin,
          { canvasPath: pathFor(record), nodeId: String(card.id) })?.id]));
        const snapshot = captureCanvasBatch(plugin.db.data, pathFor(record), cards.map(card => card.getData?.() || card),
          record.canvas.getData().edges, entryIds);
        const clipboard = { kind: "canvas-batch", mode, scope: scope(plugin), sourceId: snapshot.items[0].node.id,
          snapshot, componentIds: new Set(snapshot.ids), deferredFinalizers: [] };
        broker.publish(plugin, clipboard, event);
        if (mode === "copy") clipboardState(plugin, clipboard);
        else commitBatch(record, clipboard, true);
        return;
      }
      if (cards.length !== 1) return;
      const node = cards[0].getData?.() || cards[0];
      const entry = existingEntry(plugin, { canvasPath: pathFor(record), nodeId: String(node.id) });
      if (!entry && mode === "cut") return;
      const sourceId = entry?.id || randomUUID();
      const data = entry ? plugin.db.data : { ...plugin.db.data, entries: [...plugin.db.data.entries, { id: sourceId }] };
      const clipboard = captureEntryClipboard(plugin, sourceId, mode, data);
      clipboard.native = { nodeId: String(node.id), sourcePath: pathFor(record), node: clone(node) };
      // Capture at window before the ID-preserve plugin's document listener.
      // Its node ID is included in our single authoritative text envelope.
      stop(event);
      if (!event.clipboardData) throw new Error("System clipboard access is unavailable.");
      broker.publish(plugin, clipboard, event);
      if (mode === "copy") clipboardState(plugin, clipboard);
      else {
        record.cut = { clipboard, nodeId: String(node.id), path: pathFor(record) };
        record.canvas.removeNode(cards[0]);
        record.canvas.requestSave();
      }
    } catch (error) {
      stop(event);
      const pending = record.cut; record.cut = null;
      if (pending?.beforeData) restoreNative(record, pending.beforeData, pending.beforeState);
      report(error);
    }
  };
  const onPaste = (event, suppliedClipboard = null, link = false) => {
    if (galleryClipboard(event)) return;
    const record = current(event);
    if (!record) return;
    if (!flushDeletion(record)) { stop(event); return; }
    const text = event.clipboardData?.getData("text/plain");
    if (!suppliedClipboard && !broker.isClipboardText(text)) return;
    // Even invalid recognized text must not become a native text card.
    stop(event);
    let rollback;
    try {
      historyFor(plugin);
      const clipboard = broker.resolve(plugin, suppliedClipboard || broker.decode(plugin, text));
      if (!clipboard) return;
      if (record.batch || plugin.graphPasteBusy || plugin._entryClipboardResolving || record.cut || record.paste) throw new Error("A clipboard operation is still saving.");
      if (clipboard.kind === "canvas-batch") { pasteBatch(record, clipboard, link); return; }
      const cards = selectedCards(record.canvas);
      if (cards.length) {
        rollback = boundaryRollback(record);
        const targets = cards.map(node => canvasEntryTarget(plugin, pathFor(record), node));
        flushHistory(record.canvas);
        const beforeData = clone(record.canvas.getData()), beforeState = historyState(record.canvas);
        const step = createNativeStep(plugin, record, beforeData, beforeData, beforeState);
        if (clipboard.kind !== "entry") {
          // Graph payloads keep their graph destination rules and grouped patch.
          const { pasteGraphClipboardToEntries } = require("../domain/services/graph/graph-cut-paste.js");
          const activeLeaf = plugin.app.workspace.activeLeaf;
          void runGraphOperation(plugin, "Paste graph attachments onto Canvas", async () => {
            const changed = await pasteGraphClipboardToEntries(plugin, targets.map(target => target.id), {
              clipboard, link, prepareData: data => stageEntryTargets(data, targets),
              isCurrent: () => plugin.app.workspace.activeLeaf === activeLeaf && equal(record.canvas.getData(), beforeData) && equal(selectedCards(record.canvas).map(node => node.id), cards.map(node => node.id))
            });
            if (changed) addNativeHistoryStep(plugin, step);
            return changed;
          }).then(changed => { if (changed) finishBoundary(record, step); }).catch(error => { rollback(); report(error); });
          return;
        }
        const changed = runGraphOperation(plugin, "Paste Entry/card attachments", () => {
          const result = commitEntryPaste(plugin, targets.map(target => target.id), clipboard, data => stageEntryTargets(data, targets), { link });
          if (result) addNativeHistoryStep(plugin, step);
          return result;
        });
        if (changed) finishBoundary(record, step);
      } else {
        if (link && clipboard.mode !== "cut") throw new Error("Select a destination card to paste a link.");
        if (!clipboard.native) throw new Error("Select a destination card for these attachments.");
        const liveCut = clipboard.mode === "cut";
        let node = clone(clipboard.native.node);
        if (!liveCut) {
          node.id = randomUUID();
          if (plugin.canvasNodeDates?.enabled) node = newCardDates(node);
        }
        if (record.canvas.nodes.has(node.id)) throw new Error("A Canvas card with the cut ID already exists here.");
        // Match native/preserve-plugin placement while plain text alone supplies
        // the original card. Ordinary copies deliberately add no plugin data.
        const bbox = record.canvas.getViewportBBox?.();
        if (bbox) {
          node.x = (bbox.minX + bbox.maxX - (node.width || 0)) / 2;
          node.y = (bbox.minY + bbox.maxY - (node.height || 0)) / 2;
        }
        const beforeData = clone(record.canvas.getData()), beforeState = historyState(record.canvas);
        if (liveCut) record.paste = { clipboard, path: pathFor(record) };
        try {
          record.canvas.importData({ nodes: [node], edges: [] }, false);
          record.canvas.requestSave();
          if (!liveCut) flushHistory(record.canvas);
          record.canvas.deselectAll?.();
          record.canvas.select?.(record.canvas.nodes.get(node.id));
        } catch (error) {
          record.paste = null;
          restoreNative(record, beforeData, beforeState);
          throw error;
        }
      }
    } catch (error) {
      try { rollback?.(); } catch (rollbackError) { report(rollbackError); }
      report(error);
    }
  };
  plugin.registerDomEvent(hostWindow, "copy", event => onCopyOrCut(event, "copy"), true);
  plugin.registerDomEvent(hostWindow, "cut", event => onCopyOrCut(event, "cut"), true);
  plugin.registerDomEvent(hostWindow, "paste", onPaste, true);
  plugin.registerDomEvent(hostWindow, "keydown", event => {
    if (!event.defaultPrevented && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && String(event.key).toLowerCase() === "v") {
      const record = current(event);
      if (!record) return;
      stop(event);
      historyFor(plugin);
      const requestedScope = scope(plugin), leaf = plugin.app.workspace.activeLeaf;
      const selection = selectedCards(record.canvas).map(node => String(node.id));
      void broker.read(plugin).then(clipboard => {
        if (!sameScope(requestedScope, scope(plugin)) || plugin.app.workspace.activeLeaf !== leaf
          || !equal(selectedCards(record.canvas).map(node => String(node.id)), selection)) return;
        if (clipboard) onPaste(event, clipboard, true);
      }).catch(report);
      return;
    }
  }, true);
  for (const event of ["layout-change", "active-leaf-change", "file-open"]) plugin.registerEvent(plugin.app.workspace.on(event, reconcile));
  plugin.app.workspace.onLayoutReady(reconcile);
  const dispose = () => {
    for (const record of records.values()) flushDeletion(record);
    disposed = true;
    for (const record of records.values()) {
      record.closed = true;
      clearTimeout(record.cutTimer); clearTimeout(record.pasteTimer);
      record.cleanups.forEach(cleanup => cleanup());
    }
    records.clear();
    broker.shutdown(plugin);
  };
  plugin.register(dispose);
  return { reconcile, dispose, records };
}

module.exports = { registerNativeEntryClipboard, createNativeStep, CLIPBOARD_TYPE };
