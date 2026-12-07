function galleryCardKey(canvasPath, nodeId) {
  return JSON.stringify([String(canvasPath || ""), String(nodeId || "")]);
}

function isGalleryMultiSelectEvent(event, modifier, isMacOS) {
  if (!event) return false;
  if (modifier === "alt") {
    return !!event.altKey && !event.metaKey && !event.ctrlKey;
  }
  return isMacOS
    ? !!event.metaKey && !event.altKey
    : !!event.ctrlKey && !event.altKey && !event.metaKey;
}

function toggleGallerySelection(selectedKeys, key) {
  const next = new Set(selectedKeys || []);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function replaceGallerySelection(key) {
  return new Set(key == null ? [] : [key]);
}

function toggleGallerySelections(selectedKeys, keys) {
  const next = new Set(selectedKeys || []);
  for (const key of keys || []) {
    if (next.has(key)) next.delete(key);
    else next.add(key);
  }
  return next;
}

function getSelectedGalleryTargets(selectedKeys, descriptors) {
  const selected = selectedKeys instanceof Set ? selectedKeys : new Set(selectedKeys || []);
  const result = [];
  const source = descriptors instanceof Map ? descriptors.values() : descriptors || [];
  for (const descriptor of source) {
    if (!descriptor || !descriptor.key || !selected.has(descriptor.key)) continue;
    const target = descriptor.target || descriptor;
    if (!target || !target.canvasPath || target.nodeId == null) continue;
    result.push({ canvasPath: String(target.canvasPath), nodeId: String(target.nodeId) });
  }
  return result;
}

function remapVaultFileGalleryState(descriptors, selectedKeys, vaultFileSentinel, oldPath, newPath) {
  const source = descriptors instanceof Map ? descriptors : new Map();
  const oldKey = galleryCardKey(vaultFileSentinel, oldPath);
  const descriptor = source.get(oldKey);
  if (!descriptor) return { changed: false, oldKey, newKey: null, descriptor: null, selectedKeys: new Set(selectedKeys || []) };

  const newKey = galleryCardKey(vaultFileSentinel, newPath);
  source.delete(oldKey);
  descriptor.key = newKey;
  descriptor.target = { canvasPath: String(vaultFileSentinel), nodeId: String(newPath) };
  source.set(newKey, descriptor);
  const nextSelected = new Set(selectedKeys || []);
  if (nextSelected.delete(oldKey)) nextSelected.add(newKey);
  return { changed: true, oldKey, newKey, descriptor, selectedKeys: nextSelected };
}

module.exports = {
  galleryCardKey,
  isGalleryMultiSelectEvent,
  toggleGallerySelection,
  replaceGallerySelection,
  toggleGallerySelections,
  getSelectedGalleryTargets,
  remapVaultFileGalleryState
};
