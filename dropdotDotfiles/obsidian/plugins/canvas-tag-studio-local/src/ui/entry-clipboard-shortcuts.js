const broker = require("../domain/services/system-graph-clipboard.js");
const { Notice } = require("obsidian");
const { historyFor, scope, sameScope } = require("../domain/services/graph/graph-history-service.js");
const { copyEntryAttachments, cutEntryAttachments, pasteGraphClipboardToEntries } = require("../domain/services/graph/graph-cut-paste.js");
const { resolveEntryTargets, stageEntryTargets } = require("../domain/services/entry-clipboard-targets.js");

function graphHasKeyboardFocus(plugin, event) {
  return [...(plugin.subtreeCutPasteRenderers || [])].some(renderer => renderer.canvas === event.target
    || renderer.canvas === event.target?.ownerDocument?.activeElement
    || renderer.containerEl?.contains?.(event.target));
}

function handleGalleryClipboardKey(view, event) {
  const plugin = view.plugin;
  if (event.defaultPrevented || !plugin.db?.enabled || graphHasKeyboardFocus(plugin, event) || event.isComposing
    || view.isGalleryEditableKeyTarget(event.target) || !view.isGalleryKeyboardContext(event)
    || event.target?.ownerDocument?.querySelector?.(".modal-container")) return false;
  historyFor(plugin);
  const nativeKey = { copy: "c", cut: "x", paste: "v" }[event.type];
  const key = nativeKey || String(event.key).toLowerCase();
  if (!nativeKey && (!(event.metaKey || event.ctrlKey) || event.altKey || (event.shiftKey && key !== "v") || !["c", "x", "v"].includes(key))) return false;
  if (nativeKey === "v" && !broker.isClipboardText(event.clipboardData?.getData("text/plain"))) return false;
  const targets = view.getSelectedTagTargets();
  if (!targets.length) return false;
  view.stopGalleryEvent(event);
  if (plugin._entryClipboardResolving || plugin.graphPasteBusy) return true;
  const requestedScope = scope(plugin);
  let clipboard;
  const pasteText = nativeKey === "v" ? event.clipboardData.getData("text/plain") : null;
  const signature = JSON.stringify(targets), activeView = plugin.app.workspace.activeLeaf?.view;
  const resolving = {};
  plugin._entryClipboardResolving = resolving;
  void (async () => {
    try {
      if (key === "v") {
        clipboard = pasteText !== null ? broker.decode(plugin, pasteText) : await broker.read(plugin);
        if (!clipboard) return;
      }
      if (key !== "v" && targets.length !== 1) throw new Error("Select one source Entry/card.");
      if (key === "v" && clipboard.mode === "cut" && targets.length !== 1) throw new Error("Select one destination for cut attachments.");
      const resolved = await resolveEntryTargets(plugin, targets);
      if (!sameScope(requestedScope, scope(plugin)) || plugin._tagStudioUnloading
        || plugin.app.workspace.activeLeaf?.view !== activeView || JSON.stringify(view.getSelectedTagTargets()) !== signature
        || key === "v" && plugin.graphSubtreeClipboard !== clipboard) return;
      let changed;
      if (key === "v") changed = await pasteGraphClipboardToEntries(plugin, resolved.map(target => target.id), {
        clipboard, link: !!event.shiftKey, prepareData: data => stageEntryTargets(data, resolved),
        isCurrent: () => plugin.app.workspace.activeLeaf?.view === activeView
          && JSON.stringify(view.getSelectedTagTargets()) === signature
      });
      else {
        if (resolved[0].newEntry) throw new Error("This card has no persisted plugin attachments.");
        changed = key === "c" ? await copyEntryAttachments(plugin, resolved[0].id)
          : await cutEntryAttachments(plugin, resolved[0].id, { galleryRefresh: "attachments",
            isCurrent: () => plugin.app.workspace.activeLeaf?.view === activeView && JSON.stringify(view.getSelectedTagTargets()) === signature });
      }
      if (changed && key !== "c") plugin._graphHistoryCommandContext = activeView;
    } catch (error) { new Notice(error.message); }
    finally { if (plugin._entryClipboardResolving === resolving) plugin._entryClipboardResolving = false; }
  })();
  return true;
}

module.exports = { graphHasKeyboardFocus, handleGalleryClipboardKey };
