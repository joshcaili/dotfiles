const { clone, equal } = require("./graph-clipboard-patch.js");
const { captureEntryAttachments, prepareEntryCut, prepareEntryPaste } = require("./graph-clipboard-data.js");
const { findCanvasEntry } = require("../../utils/entry-vault-path.js");

function captureCanvasBatch(data, sourcePath, nodes, edges, entryIds) {
  const selected = new Set(nodes.map(node => node.id));
  const items = nodes.map(node => ({ node: clone(node),
    attachments: entryIds.get(node.id) ? captureEntryAttachments(data, entryIds.get(node.id)) : null }));
  const tags = new Map(items.flatMap(item => item.attachments?.tags || []).map(tag => [tag.id, tag]));
  return clone({ sourcePath, items, edges: edges.filter(edge => selected.has(edge.fromNode) && selected.has(edge.toNode)),
    ids: [...tags.keys()], tags: [...tags.values()] });
}

function assertBinding(data, snapshot, item) {
  if (!item.attachments) return;
  const entry = findCanvasEntry(data.entries, snapshot.sourcePath, item.node.id);
  if (!entry || String(entry.id) !== item.attachments.sourceId || entry.canvas_path !== item.attachments.entry.canvas_path) {
    throw new Error("A cut card's Entry binding changed. Cut the cards again.");
  }
  return entry;
}

function prepareCanvasBatchCut(data, snapshot) {
  // Validate every capture before detaching any of their shared attachments.
  for (const item of snapshot.items) {
    assertBinding(data, snapshot, item);
    if (item.attachments && !equal(captureEntryAttachments(data, item.attachments.sourceId), item.attachments)) {
      throw new Error("The source attachments changed before they could be cut. Cut again.");
    }
  }
  let next = data;
  for (const item of snapshot.items) if (item.attachments) next = prepareEntryCut(next, item.attachments);
  return next;
}

function prepareCanvasBatchPaste(data, snapshot, destinationPath, nodeIds) {
  let next = clone(data);
  for (const item of snapshot.items) {
    const entry = assertBinding(next, snapshot, item);
    const nodeId = nodeIds?.get(item.node.id) ?? item.node.id;
    if (next.entries.some(row => row !== entry && row.canvas_path === destinationPath && String(row.node_id) === nodeId)) {
      throw new Error("A destination card ID already belongs to another Entry.");
    }
    if (!entry) continue;
    entry.canvas_path = destinationPath;
    entry.node_id = nodeId;
    next = prepareEntryPaste(next, { mode: "cut", snapshot: item.attachments }, [entry.id]).data;
  }
  return next;
}

module.exports = { captureCanvasBatch, prepareCanvasBatchCut, prepareCanvasBatchPaste };
