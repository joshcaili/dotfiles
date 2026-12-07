const { Notice } = require("obsidian");
const { cleanId, captureTagSubtree, prepareTagCut, prepareTagPaste, restrictTagClipboard,
  captureEntryAttachments, prepareEntryCut, prepareEntryPaste,
  captureNodeBranch, prepareBranchCut, prepareBranchPaste } = require("./graph-clipboard-data.js");
const { clone, createScopedPatch } = require("./graph-clipboard-patch.js");
const { getGlobalRelations } = require("../global-relation-rename-service.js");
const { entryConnectedIds, isAutomaticInstanceLink } = require("../instance-general-link-service.js");
const { captureEntryRoot, prepareEntryRootCut, prepareEntryRootPaste } = require("./graph-entry-root-clipboard.js");
const broker = require("../system-graph-clipboard.js");
const { directCanvasEntries, uniquelyBoundCanvasEntries, emptyCanvasEntryIds, cutEntryIds } = require("./canvas-entry-lifecycle.js");
const rawId = node => cleanId(node && (node.rawId ?? node.id));

function selectedNodes(renderer) {
  const ids = renderer.selectedNodeIds || new Set();
  return ids.size ? renderer.nodes.filter(node => ids.has(node.id)) : renderer.selectedNode ? [renderer.selectedNode] : [];
}
function graphEntryContext(plugin, renderer) {
  const entryIds = new Set((plugin.db.data.entries || []).map(entry => String(entry.id)));
  return [renderer.editorView?.session?.contextId, renderer.entryId, renderer.editorView?.entryId]
    .map(cleanId).find(id => entryIds.has(id));
}
function selectSubtreeNodes(renderer) {
  if (renderer._emptyCanvasClick) {
    renderer._cancelPendingEmptyCanvasClick();
    renderer._finishEmptyCanvasSingleClick();
  }
  const visible = new Map((renderer.nodes || []).filter(node => !node._layoutOnly).map(node => [node.id, node]));
  const roots = visible.has(renderer.selectedNode?.id)
    ? selectedNodes(renderer).filter(node => visible.has(node.id)) : [];
  const ids = new Set(roots.length ? roots.map(node => node.id) : visible.keys());
  const outgoing = new Map();
  for (const edge of renderer.edges || []) {
    if (isAutomaticInstanceLink(edge)) continue;
    const source = edge.source?.id ?? edge.source, target = edge.target?.id ?? edge.target;
    if (!visible.has(source) || !visible.has(target)) continue;
    if (!outgoing.has(source)) outgoing.set(source, []);
    outgoing.get(source).push(target);
  }
  const queue = [...ids];
  for (let index = 0; index < queue.length; index++) for (const id of outgoing.get(queue[index]) || []) {
    if (!ids.has(id)) { ids.add(id); queue.push(id); }
  }
  // Keep the clicked root focused while the normal multi-selection rings show
  // its branch. Calling _selectNode afterwards would collapse Full Graph's set.
  if (!ids.has(renderer.selectedNode?.id)) renderer.selectedNode = roots[0] || null;
  renderer.selectedEdge = null;
  if (renderer._setSelectedNodeIds) renderer._setSelectedNodeIds(ids);
  else { renderer.selectedNodeIds = ids; renderer.render?.(); }
  renderer._subtreeClipboardSelection = { rootId: renderer.selectedNode?.id, ids: new Set(ids),
    session: renderer.editorView?.session, context: renderer.editorView?.session?.contextId };
  return ids;
}
function expandedSelectionRoot(renderer) {
  const selection = renderer._subtreeClipboardSelection;
  if (!selection?.rootId || renderer.selectedNode?.id !== selection.rootId
    || renderer.editorView?.session !== selection.session || renderer.editorView?.session?.contextId !== selection.context) return null;
  const selected = selectedNodes(renderer);
  return selected.length === selection.ids.size && selected.every(node => selection.ids.has(node.id)) ? renderer.selectedNode : null;
}
function repaint(plugin) {
  for (const renderer of plugin.subtreeCutPasteRenderers || []) renderer.render();
}
function refresh(plugin, options = {}) {
  try {
    plugin.refreshFullGraphPages?.();
    plugin.refreshSidebarViews?.();
    plugin.scheduleGalleryRefresh?.({ reason: options.galleryRefresh });
    repaint(plugin);
  } catch (error) { console.error("Graph clipboard refresh failed", error); new Notice("Graph changes were saved, but a graph view could not refresh."); }
}
function clipboardState(plugin, value) {
  plugin.graphSubtreeClipboard = value;
  broker.syncPending(plugin);
}
function releaseFinalizers(plugin, pending) {
  if (!pending?.deferredFinalizers?.length) return;
  const { finalizeDetachedGraphNodes } = require("./graph-node-removal-service.js");
  const connected = ["entry", "branch"].includes(pending.kind) ? entryConnectedIds(plugin.db.data) : new Set();
  for (const item of pending.deferredFinalizers) finalizeDetachedGraphNodes(plugin,
    item.records.filter(record => !connected.has(rawId(record))), item.options);
  pending.deferredFinalizers = [];
}
function cancelGraphCut(plugin) {
  const cuts = broker.protectedCuts(plugin);
  const clear = () => {
    broker.cancel(plugin);
    clipboardState(plugin, null);
  };
  const before = plugin.db?.data;
  const next = before && cuts.length ? clearSettledCanvasEntries(before, cuts) : before;
  if (next === before) {
    clear();
  } else {
    try {
      runGraphOperation(plugin, "Cancel graph cut", () => {
        if (!plugin.db.applyGraphClipboardPatch(createScopedPatch(before, next))) {
          throw new Error("Could not clear empty Canvas Entries from the cut.");
        }
        clear();
      }, { galleryRefresh: "attachments" });
    } catch (error) {
      new Notice(error.message);
      return;
    }
  }
  for (const cut of cuts) releaseFinalizers(plugin, cut);
  for (const previous of plugin._releasedGraphCuts || []) releaseFinalizers(plugin, previous);
  plugin._releasedGraphCuts = [];
  if (next !== before) refresh(plugin, { galleryRefresh: "attachments" });
  else repaint(plugin);
}

function clearSettledCanvasEntries(data, cuts, protectedCuts = []) {
  const settled = cutEntryIds(cuts);
  if (!settled.size) return data;
  const empty = emptyCanvasEntryIds(data, uniquelyBoundCanvasEntries(data).filter(entry => settled.has(String(entry.id))), cutEntryIds(protectedCuts));
  return empty.size ? { ...data, entries: data.entries.filter(entry => !empty.has(String(entry.id))) } : data;
}

function afterGraphClipboardPaste(plugin, data, clipboard) {
  if (clipboard.mode !== "cut") return data;
  const pending = broker.protectedCuts(plugin);
  const payloadId = clipboard.wire?.payloadId;
  const settled = pending.find(cut => cut === clipboard || (payloadId && cut.wire?.payloadId === payloadId));
  return clearSettledCanvasEntries(data, [settled || clipboard], pending.filter(cut => cut !== settled));
}

function trackDetachedCanvasEntries(clipboard, data, patch) {
  const canvasIds = new Set(directCanvasEntries(data).map(entry => String(entry.id)));
  if (!canvasIds.size) return;
  const detached = new Set();
  for (const change of patch) {
    const [bucket, field] = change.path;
    if (bucket === "entries" || bucket === "_metaProperties" || field === "nodes") continue;
    for (const { value } of change.removed || []) {
      for (const key of ["entry_id", "source_id", "target_id", "subject_id", "attribute_id", "parent_id", "child_id"]) {
        const id = cleanId(value?.[key]);
        if (canvasIds.has(id)) detached.add(id);
      }
    }
  }
  clipboard.detachedCanvasEntryIds = [...detached];
}
function clearGraphClipboardState(plugin) {
  broker.invalidate(plugin);
  // Drop pending records without finalizing them during database teardown.
  clipboardState(plugin, null);
  plugin.graphClipboardHistory = null;
  plugin._graphHistoryCommandContext = false;
  plugin._releasedGraphCuts = [];
  plugin._entryClipboardResolving = false;
}
const { historyFor, sameScope, scope, runGraphOperation,
  replayGraphHistory, handleGraphHistoryKey, installGraphViewHistory } = require("./graph-history-service.js");
function retainSubtree(plugin, renderer, ids, useOriginalPositions = false) {
  const session = renderer.editorView?.session;
  if (!session) return;
  const bounds = renderer.canvas.getBoundingClientRect();
  const position = renderer._screenToSim(bounds.width / 2, bounds.height / 2);
  const tags = new Map((plugin.db.data.tags || []).map(tag => [String(tag.id), tag]));
  ids.forEach((id, index) => {
    const node = renderer.nodes.find(item => rawId(item) === id);
    const at = useOriginalPositions && node && Number.isFinite(node.x) && Number.isFinite(node.y)
      ? { x: node.x, y: node.y, pinned: true } : { x: position.x + index * 40, y: position.y + index * 40, pinned: true };
    const key = renderer.config.fullGraph ? `tag:${id}` : id;
    session.retainDetachedNode(key, at, tags.get(id)?.name || "", { rawId: id, entityType: "tag" });
    renderer._pendingPinPositions?.set(key, at);
  });
}
function forgetSubtree(plugin, ids) {
  for (const renderer of plugin.subtreeCutPasteRenderers || []) {
    for (const id of ids) renderer.editorView?.session?.forgetDetachedNode(id);
  }
}
function retainCutOrphans(plugin, renderer, before, subtreeIds) {
  const ids = new Set(subtreeIds), context = renderer.editorView?.session?.contextId;
  if (context != null && (before.entries || []).some(entry => String(entry.id) === cleanId(context))) {
    const previouslyConnected = entryConnectedIds(before, [context]);
    const stillConnected = entryConnectedIds(plugin.db.data, [context]);
    const tags = new Set((plugin.db.data.tags || []).map(tag => String(tag.id)));
    for (const node of renderer.nodes) {
      const id = rawId(node);
      if (tags.has(id) && previouslyConnected.has(id) && !stillConnected.has(id)) ids.add(id);
    }
  }
  // Incoming shared neighbours can become orphans without belonging to the
  // directed clipboard. Retain them through the normal focus-change lifecycle.
  retainSubtree(plugin, renderer, [...ids], true);
}
function immutable(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(immutable); Object.freeze(value); }
  return value;
}
function captureClipboard(plugin, renderer, mode, options = {}) {
  const selected = selectedNodes(renderer);
  const expandedRoot = expandedSelectionRoot(renderer);
  if (selected.length !== 1 && !expandedRoot) throw new Error("Focus one persisted node, then use Cmd+A to include it and its descendants.");
  const node = expandedRoot || selected[0], branchOnly = options.branchOnly;
  if (branchOnly) {
    if (node.entityType && !["tag", "entry"].includes(node.entityType) || String(node.id).startsWith("graph:")) throw new Error("Select a persisted Tag or Entry node.");
    const entryId = graphEntryContext(plugin, renderer);
    const snapshot = immutable(captureNodeBranch(plugin.db.data, rawId(node), {
      ...(entryId ? { entryId } : {}),
      ...(renderer.config.fixedRelationType ? {
        relationType: renderer.config.fixedRelationType, allowedIds: new Set(renderer.nodes.map(rawId))
      } : {})
    }));
    return { kind: "branch", mode, scope: scope(plugin), sourceId: snapshot.sourceId, snapshot,
      componentIds: new Set(snapshot.ids), deferredFinalizers: [] };
  }
  if (node.entityType === "entry" || String(node.id).startsWith("entry:")) {
    if (options.includeSelectedRoot) {
      const snapshot = immutable(captureEntryRoot(plugin.db.data, rawId(node), renderer.config.fixedRelationType ? {
        relationType: renderer.config.fixedRelationType, allowedIds: new Set(renderer.nodes.map(rawId))
      } : {}));
      return { kind: "entry", mode, scope: scope(plugin), sourceId: snapshot.sourceId, snapshot,
        componentIds: new Set([snapshot.sourceId, ...snapshot.ids]), deferredFinalizers: [] };
    }
    return captureEntryClipboard(plugin, rawId(node), mode);
  }
  if (node.entityType && node.entityType !== "tag" || String(node.id).startsWith("graph:")) throw new Error("Select a persisted Tag or Entry/card.");
  const snapshot = immutable(captureTagSubtree(plugin.db.data, rawId(node), renderer.config.fixedRelationType ? {
    relationType: renderer.config.fixedRelationType, allowedIds: new Set(renderer.nodes.map(rawId))
  } : {}));
  return { kind: "tag", mode, scope: scope(plugin), sourceId: snapshot.sourceId, snapshot, componentIds: new Set(snapshot.ids), deferredFinalizers: [] };
}
function captureEntryClipboard(plugin, entryId, mode = "copy", data = plugin.db.data) {
  historyFor(plugin);
  const snapshot = immutable(captureEntryAttachments(data, entryId));
  return { kind: "entry", mode, scope: scope(plugin), sourceId: snapshot.sourceId,
    snapshot, componentIds: new Set(snapshot.ids), deferredFinalizers: [] };
}
function assertClipboardScope(plugin, clipboard) {
  if (clipboard?.scope && !sameScope(clipboard.scope, scope(plugin))) throw new Error("The clipboard belongs to a different database connection.");
}
async function copyEntryAttachments(plugin, entryId) {
  historyFor(plugin);
  if (plugin.graphPasteBusy) return false;
  try {
    const clipboard = captureEntryClipboard(plugin, entryId);
    await broker.publish(plugin, clipboard);
    assertClipboardScope(plugin, clipboard);
    rememberReleasedCut(plugin, plugin.pendingSubtreeCut);
    clipboardState(plugin, clipboard);
    repaint(plugin);
    new Notice(`Copied attachments from Entry/card (${clipboard.snapshot.ids.length} nodes).`);
    return true;
  } catch (error) { new Notice(error.message); return false; }
}
function commitEntryCut(plugin, clipboard, options = {}) {
  assertClipboardScope(plugin, clipboard);
  if (plugin.graphPasteBusy) throw new Error("A clipboard operation is still saving.");
  broker.assertPrepared(plugin, clipboard);
  const before = clone(plugin.db.data), next = clipboard.snapshot.includeRoot
    ? prepareEntryRootCut(before, clipboard.snapshot) : prepareEntryCut(before, clipboard.snapshot);
  const patch = createScopedPatch(before, next);
  if (!patch.length && !clipboard.native && !clipboard.snapshot.includeRoot) throw new Error("This Entry/card has no attached data to cut.");
  trackDetachedCanvasEntries(clipboard, before, patch);
  if (patch.length && !plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not cut Entry/card attachments.");
  broker.activate(plugin, clipboard);
  clipboardState(plugin, clipboard);
  refresh(plugin, options);
  new Notice("Cut Entry/card attachments to clipboard.");
  return true;
}
function cutEntryAttachments(plugin, entryId, options = {}) {
  return runGraphOperation(plugin, "Cut Entry/card attachments", async () => {
    try {
      const clipboard = captureEntryClipboard(plugin, entryId, "cut");
      await broker.publish(plugin, clipboard);
      if (options.isCurrent && !options.isCurrent()) throw new Error("The source selection changed while writing the clipboard.");
      return commitEntryCut(plugin, clipboard, options);
    }
    catch (error) { new Notice(error.message); return false; }
  }, options);
}
function commitEntryPaste(plugin, destinationIds, clipboard = plugin.graphSubtreeClipboard, prepareData, options = {}) {
  clipboard = broker.resolve(plugin, clipboard);
  assertClipboardScope(plugin, clipboard);
  if (clipboard?.kind !== "entry") throw new Error("Copy or cut an Entry/card first.");
  if (plugin.graphPasteBusy) throw new Error("A clipboard operation is still saving.");
  const { includeRoot, ids, fields, flags } = clipboard.snapshot;
  if (!includeRoot && !options.nativeMove && !ids.length && !fields.length && !flags.length) return false;
  const before = clone(plugin.db.data);
  // A surface can add missing destination Entries or rebind a native moved
  // card to its canvas in the same transaction as its attachment transfer.
  const base = prepareData ? prepareData(clone(before)) : before;
  const result = clipboard.snapshot.includeRoot ? prepareEntryRootPaste(base, clipboard, destinationIds, undefined, options)
    : prepareEntryPaste(base, clipboard, destinationIds, undefined, options);
  const next = options.nativeMove ? result.data : afterGraphClipboardPaste(plugin, result.data, clipboard);
  const patch = createScopedPatch(before, next);
  if (!patch.length && !(clipboard.mode === "cut" && (clipboard.native || clipboard.snapshot.includeRoot))) return false;
  if (patch.length && !plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not paste Entry/card attachments.");
  if (clipboard.mode === "cut") { forgetSubtree(plugin, result.ids); broker.consume(plugin, clipboard); clipboardState(plugin, null); }
  refresh(plugin, options);
  new Notice(`Pasted attachments onto ${result.destinationIds.length} Entry/card(s).`);
  return true;
}
function pasteEntryAttachments(plugin, destinationIds, options = {}) {
  return runGraphOperation(plugin, "Paste Entry/card attachments", async () => {
    try {
      const clipboard = options.clipboard || await broker.read(plugin, options.event);
      if (!clipboard) return false;
      if (options.isCurrent && !options.isCurrent()) return false;
      return commitEntryPaste(plugin, destinationIds, clipboard, options.prepareData, options);
    }
    catch (error) { new Notice(error.message); return false; }
  }, options);
}
function rememberReleasedCut(plugin, previous) {
  if (previous?.mode === "cut" && previous.deferredFinalizers.length) {
    (plugin._releasedGraphCuts = plugin._releasedGraphCuts || []).push(previous);
  }
}
async function copySubtree(plugin, renderer, options = {}) {
  historyFor(plugin);
  if (plugin.graphPasteBusy) return false;
  try {
    const clipboard = captureClipboard(plugin, renderer, "copy", options);
    await broker.publish(plugin, clipboard);
    assertClipboardScope(plugin, clipboard);
    rememberReleasedCut(plugin, plugin.pendingSubtreeCut);
    clipboardState(plugin, clipboard);
    repaint(plugin);
    new Notice(`Copied ${clipboard.snapshot.ids.length} ${clipboard.kind === "branch" ? "branch" : clipboard.kind === "entry" ? "attached" : "Tag"} node(s).`);
    return true;
  } catch (error) { new Notice(error.message); return false; }
}
async function finishMutation(plugin, updateUi, message) {
  updateUi();
  refresh(plugin, { galleryRefresh: "attachments" });
  new Notice(message);
  return true;
}
async function cutSubtree(plugin, renderer, options = {}) {
  historyFor(plugin);
  if (plugin.graphPasteBusy) return false;
  plugin.graphPasteBusy = true;
  try {
    const clipboard = captureClipboard(plugin, renderer, "cut", options);
    const sourceSession = renderer.editorView?.session, sourceContext = sourceSession?.contextId;
    const sourceView = plugin.app?.workspace?.activeLeaf?.view, sourceRelation = renderer.config.fixedRelationType;
    await broker.publish(plugin, clipboard);
    assertClipboardScope(plugin, clipboard);
    if (renderer.editorView?.session !== sourceSession || sourceSession?.contextId !== sourceContext
      || plugin.app?.workspace?.activeLeaf?.view !== sourceView || renderer.config.fixedRelationType !== sourceRelation) throw new Error("The source graph context changed while writing the clipboard.");
    if (!broker.equal(captureClipboard(plugin, renderer, "cut", options).snapshot, clipboard.snapshot)) throw new Error("The source selection or data changed while writing the clipboard. Cut again.");
    broker.assertPrepared(plugin, clipboard);
    if (clipboard.kind === "branch") {
      const before = clone(plugin.db.data), next = prepareBranchCut(before, clipboard.snapshot);
      const patch = createScopedPatch(before, next);
      trackDetachedCanvasEntries(clipboard, before, patch);
      if (!plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not cut the branch.");
      return await finishMutation(plugin, () => {
        broker.activate(plugin, clipboard);
        clipboardState(plugin, clipboard);
        retainCutOrphans(plugin, renderer, before, clipboard.snapshot.ids);
      }, `Cut ${clipboard.snapshot.ids.length} branch node(s) to clipboard.`);
    }
    if (clipboard.kind === "entry") {
      plugin.graphPasteBusy = false;
      const before = clone(plugin.db.data);
      const result = commitEntryCut(plugin, clipboard, { galleryRefresh: "attachments" });
      retainCutOrphans(plugin, renderer, before, clipboard.snapshot.ids);
      return result;
    }
    const before = clone(plugin.db.data), beforeClipboard = plugin.graphSubtreeClipboard;
    const next = prepareTagCut(before, clipboard.snapshot);
    const patch = createScopedPatch(before, next);
    trackDetachedCanvasEntries(clipboard, before, patch);
    if (!plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not cut the Tag subtree.");
    return await finishMutation(plugin, () => {
      rememberReleasedCut(plugin, beforeClipboard);
      broker.activate(plugin, clipboard);
      clipboardState(plugin, clipboard);
      retainCutOrphans(plugin, renderer, before, clipboard.snapshot.ids);
    }, `Cut ${clipboard.snapshot.ids.length} Tag node(s) to clipboard.`);
  } catch (error) { console.error("Tag subtree cut failed", error); new Notice(error.message); return false; }
  finally { plugin.graphPasteBusy = false; }
}
async function pasteSubtree(plugin, renderer, dependencies = {}) {
  const history = historyFor(plugin);
  const selectionBeforeRead = selectedNodes(renderer).map(rawId).join("\n"), requestedScope = scope(plugin);
  const requestedSession = renderer.editorView?.session, requestedContext = requestedSession?.contextId;
  const requestedView = plugin.app?.workspace?.activeLeaf?.view, requestedRelation = renderer.config.fixedRelationType;
  let clipboard;
  try { clipboard = await broker.read(plugin); } catch (error) { new Notice(error.message); return false; }
  if (!sameScope(requestedScope, scope(plugin)) || selectedNodes(renderer).map(rawId).join("\n") !== selectionBeforeRead
    || renderer.editorView?.session !== requestedSession || requestedSession?.contextId !== requestedContext
    || plugin.app?.workspace?.activeLeaf?.view !== requestedView || renderer.config.fixedRelationType !== requestedRelation) return false;
  if (!clipboard || plugin.graphPasteBusy) return false;
  if (clipboard.kind === "canvas-batch") { new Notice("Paste this card batch into a Canvas."); return false; }
  if (renderer._emptyCanvasClick) { renderer._cancelPendingEmptyCanvasClick(); renderer._finishEmptyCanvasSingleClick(); }
  const selected = selectedNodes(renderer);
  const { materializeGraphRoot } = require("../../../graph/views/canvas-sidebar-root.js");
  const destination = (data, node) => node ? rawId(materializeGraphRoot(renderer, data, node)) : null;
  if (clipboard.kind === "branch") {
    if (selected.length !== 1 || selected[0].entityType && !["tag", "entry"].includes(selected[0].entityType)
      || String(selected[0]?.id).startsWith("graph:")) { new Notice("Select one Tag or Entry destination for the branch."); return false; }
    plugin.graphPasteBusy = true;
    try {
      assertClipboardScope(plugin, clipboard);
      const before = clone(plugin.db.data);
      const next = selected[0]._temporaryCanvasRoot ? clone(before) : before;
      const destinationId = destination(next, selected[0]);
      const result = prepareBranchPaste(next, clipboard, destinationId, undefined, renderer.config.fixedRelationType,
        { ...dependencies, destinationEntryId: selected[0]._temporaryCanvasRoot ? destinationId : graphEntryContext(plugin, renderer) });
      const patch = createScopedPatch(before, afterGraphClipboardPaste(plugin, result.data, clipboard));
      if (!patch.length) return false;
      if (!plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not paste the branch.");
      return await finishMutation(plugin, () => {
        if (clipboard.mode === "cut") { forgetSubtree(plugin, result.ids); broker.consume(plugin, clipboard); clipboardState(plugin, null); }
      }, `Pasted ${result.ids.length} branch node(s).`);
    } catch (error) { new Notice(error.message); return false; }
    finally { plugin.graphPasteBusy = false; }
  }
  if (clipboard.kind === "entry") {
    if (!clipboard.snapshot.includeRoot && selected.some(node => node.entityType !== "entry" && !String(node.id).startsWith("entry:"))) {
      new Notice("Select Entry/card destinations for these attachments."); return false;
    }
    // The outer graph gesture already owns history, including the asynchronous
    // clipboard read. Do not open another operation after that renderer await.
    try {
      const draft = selected.some(node => node._temporaryCanvasRoot) ? clone(plugin.db.data) : plugin.db.data;
      const targets = selected.map(node => destination(draft, node));
      const stage = draft !== plugin.db.data ? data => {
        selected.forEach(node => destination(data, node));
        return data;
      } : undefined;
      return commitEntryPaste(plugin, targets, clipboard, stage, { ...dependencies, galleryRefresh: "attachments" });
    }
    catch (error) { new Notice(error.message); return false; }
  }
  if (selected.length > 1) { new Notice("Select one destination node, or clear selection to paste unattached."); return false; }
  const destinationId = selected.length ? rawId(selected[0]) : null;
  if (destinationId == null && dependencies.link && clipboard.mode !== "cut") { new Notice("Select a destination node to paste a link."); return false; }
  if (destinationId == null && !renderer.editorView?.session) { new Notice("This graph cannot retain unattached nodes."); return false; }
  const context = renderer.editorView?.session?.contextId;
  plugin.graphPasteBusy = true;
  try {
    assertClipboardScope(plugin, clipboard);
    // Validate before opening a modal; custom nodes and stale clipboards never
    // cause a prompt or a partial creation.
    let type = renderer.config.fixedRelationType || (clipboard.snapshot.incomingNames.length === 1 ? clipboard.snapshot.incomingNames[0] : null);
    // Other graph clipboards may contain unrelated connections. Narrow the
    // snapshot at this boundary rather than importing hidden relationships.
    const effectiveClipboard = restrictTagClipboard(clipboard, renderer.config.fixedRelationType);
    const draft = selected[0]?._temporaryCanvasRoot ? clone(plugin.db.data) : plugin.db.data;
    prepareTagPaste(draft, effectiveClipboard, destination(draft, selected[0]), type, undefined, dependencies);
    if (destinationId != null && !type) {
      const prompt = dependencies.promptForGraphMoveRelationType || require("../../../modals/graph-move-prompts.ts").promptForGraphMoveRelationType;
      type = await prompt(plugin.app, { title: "Choose pasted Tag relation", description: "Choose the relation from the destination to the pasted Tag root.",
        knownTypes: [...new Set([...clipboard.snapshot.incomingNames, ...getGlobalRelations(plugin.db.data).map(group => group.name)])],
        defaultType: clipboard.snapshot.incomingNames[0] || "()" });
      if (!type) return false;
    }
    if (!sameScope(history.scope, scope(plugin)) || plugin.graphSubtreeClipboard !== clipboard
      || !plugin.subtreeCutPasteRenderers?.has(renderer) || renderer.editorView?.session?.contextId !== context
      || selectedNodes(renderer).length !== selected.length || selected.length && rawId(selectedNodes(renderer)[0]) !== destinationId) return false;
    const before = clone(plugin.db.data);
    const next = selected[0]?._temporaryCanvasRoot ? clone(before) : before;
    const result = prepareTagPaste(next, effectiveClipboard, destination(next, selected[0]), type, undefined, dependencies);
    const patch = createScopedPatch(before, afterGraphClipboardPaste(plugin, result.data, clipboard));
    if (!patch.length) return false;
    if (!plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not paste the Tag subtree.");
    return await finishMutation(plugin, () => {
      if (clipboard.mode === "cut") { forgetSubtree(plugin, result.ids); broker.consume(plugin, clipboard); clipboardState(plugin, null); }
      if (destinationId == null) retainSubtree(plugin, renderer, result.ids);
    }, `Pasted ${result.ids.length} Tag node(s).`);
  } catch (error) { console.error("Tag subtree paste failed", error); new Notice(error.message); return false; }
  finally { plugin.graphPasteBusy = false; }
}
const replayGraphClipboardHistory = replayGraphHistory;

/** A Gallery card is an Entry destination even when the source was copied
 * from its sidebar graph. Stage all destination bindings and subtrees in one
 * patch; never require a rendered graph selection to resolve the destination.
 */
async function pasteGraphClipboardToEntries(plugin, destinationIds, options = {}) {
  historyFor(plugin);
  const clipboard = broker.resolve(plugin, options.clipboard || await broker.read(plugin, options.event));
  if (clipboard?.kind === "canvas-batch") throw new Error("Paste this card batch into a Canvas.");
  if (clipboard?.kind === "entry") return pasteEntryAttachments(plugin, destinationIds, { ...options, clipboard, galleryRefresh: "attachments" });
  if (!["tag", "branch"].includes(clipboard?.kind) || plugin.graphPasteBusy) return false;
  const destinations = [...new Set(destinationIds.map(cleanId))];
  if (!destinations.length) return false;
  if (clipboard.mode === "cut" && destinations.length !== 1) throw new Error("Select one destination for a cut subtree.");
  const requestedScope = scope(plugin);
  const isCurrent = () => sameScope(requestedScope, scope(plugin)) && !plugin._tagStudioUnloading
    && plugin.graphSubtreeClipboard === clipboard && (!options.isCurrent || options.isCurrent());
  return runGraphOperation(plugin, "Paste graph subtree onto cards", async () => {
    plugin.graphPasteBusy = true;
    try {
      assertClipboardScope(plugin, clipboard);
      const build = relationType => {
        const before = plugin.db.data;
        let next = options.prepareData ? options.prepareData(clone(before)) : before;
        const ids = [];
        for (const destination of destinations) {
          if (!next.entries.some(row => String(row.id) === destination)) throw new Error("The destination Entry no longer exists.");
          const result = clipboard.kind === "branch" ? prepareBranchPaste(next, clipboard, destination, undefined, null, options)
            : prepareTagPaste(next, clipboard, destination, relationType, undefined, options);
          next = result.data; ids.push(...result.ids);
        }
        return { patch: createScopedPatch(before, afterGraphClipboardPaste(plugin, next, clipboard)), ids };
      };
      let relationType = clipboard.snapshot.relationType || (clipboard.snapshot.incomingNames.length === 1 ? clipboard.snapshot.incomingNames[0] : null);
      // Validate bindings/endpoints before showing an optional relation picker.
      let prepared = build(relationType);
      if (clipboard.kind === "tag" && !relationType) {
        const prompt = options.promptForGraphMoveRelationType || require("../../../modals/graph-move-prompts.ts").promptForGraphMoveRelationType;
        relationType = await prompt(plugin.app, { title: "Choose pasted Tag relation",
          description: "Choose the relation from the destination card to the pasted Tag root.",
          knownTypes: [...new Set([...clipboard.snapshot.incomingNames, ...getGlobalRelations(plugin.db.data).map(group => group.name)])],
          defaultType: clipboard.snapshot.incomingNames[0] || "()" });
        if (!relationType) return false;
        // The picker yielded: recheck bindings against the latest committed
        // data rather than reusing the preflight snapshot.
        prepared = null;
      }
      if (!isCurrent()) return false;
      const { patch, ids } = prepared || build(relationType);
      if (!patch.length) return false;
      if (!plugin.db.applyGraphClipboardPatch(patch)) throw new Error("Could not paste the graph subtree onto the cards.");
      if (clipboard.mode === "cut") { forgetSubtree(plugin, ids); broker.consume(plugin, clipboard); clipboardState(plugin, null); }
      refresh(plugin, { galleryRefresh: "attachments" });
      new Notice(`Pasted graph subtree onto ${destinations.length} card(s).`);
      return true;
    } finally { plugin.graphPasteBusy = false; }
  }, { galleryRefresh: "attachments" });
}
function handleSubtreeCutPasteKey(plugin, event) {
  if (handleGraphHistoryKey(plugin, event)) return true;
  if (event.defaultPrevented || event.isComposing || plugin.isEditableDomTarget?.(event.target)
    || event.target?.closest?.('input, textarea, [contenteditable="true"], .cm-editor')) return false;
  if (event.target?.ownerDocument?.querySelector?.(".modal-container")) return false;
  const renderer = [...(plugin.subtreeCutPasteRenderers || [])].find(item =>
    item.canvas === event.target || item.canvas === item.canvas.ownerDocument?.activeElement
    || item.containerEl?.contains?.(event.target));
  if (!renderer || !plugin.db?.enabled) return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
  const key = String(event.key).toLowerCase();
  if (key === "a" && !event.shiftKey) {
    event.preventDefault(); event.stopImmediatePropagation();
    selectSubtreeNodes(renderer);
    return true;
  }
  historyFor(plugin);
  if (!["x", "c", "v", "z"].includes(key)) return false;
  if (key === "z" && !(event.shiftKey ? plugin.graphClipboardHistory.redo : plugin.graphClipboardHistory.undo).length) return false;
  event.preventDefault(); event.stopImmediatePropagation();
  if (plugin.graphPasteBusy) return true;
  const root = expandedSelectionRoot(renderer);
  const focused = root || selectedNodes(renderer)[0];
  const entry = focused?.entityType === "entry" || String(focused?.id).startsWith("entry:");
  const options = { branchOnly: !!event.shiftKey || (!root && !entry), includeSelectedRoot: !!root && !event.shiftKey };
  if (key === "c") void copySubtree(plugin, renderer, options);
  else {
    const task = key === "x" ? cutWithHistory(plugin, renderer, options) : key === "v" ? pasteWithHistory(plugin, renderer, { link: !!event.shiftKey }) : replayGraphClipboardHistory(plugin, !!event.shiftKey);
    void task.catch(error => { console.error("Graph clipboard operation failed", error); new Notice("Could not complete the clipboard operation."); });
  }
  return true;
}
function registerSubtreeCutPasteRenderer(renderer) {
  const plugin = renderer.plugin;
  if (!plugin) return;
  if (!plugin.subtreeCutPasteRenderers) {
    plugin.subtreeCutPasteRenderers = new Set();
    plugin.registerDomEvent(window, "keydown", event => handleSubtreeCutPasteKey(plugin, event), true);
    plugin.register(() => { broker.shutdown(plugin); clearGraphClipboardState(plugin); plugin.subtreeCutPasteRenderers.clear(); });
  }
  installGraphViewHistory(renderer);
  plugin.subtreeCutPasteRenderers.add(renderer);
  renderer.canvas.tabIndex = 0;
}
const cutWithHistory = async (plugin, renderer, options = {}) => runGraphOperation(plugin,
  options.branchOnly ? "Cut outgoing branch" : "Cut Tag subtree", () => cutSubtree(plugin, renderer, options), { galleryRefresh: "attachments" });
const pasteWithHistory = async (plugin, renderer, dependencies) => runGraphOperation(plugin, "Paste Tag subtree", () => pasteSubtree(plugin, renderer, dependencies), { galleryRefresh: "attachments" });
module.exports = { rawId, selectedNodes, selectSubtreeNodes, copySubtree, cutSubtree: cutWithHistory, pasteSubtree: pasteWithHistory, cancelGraphCut, clearGraphClipboardState,
  replayGraphClipboardHistory, handleSubtreeCutPasteKey, registerSubtreeCutPasteRenderer,
  captureEntryClipboard, copyEntryAttachments, cutEntryAttachments, pasteEntryAttachments, rememberReleasedCut,
  commitEntryCut, commitEntryPaste, pasteGraphClipboardToEntries, clipboardState, refresh, forgetSubtree };
