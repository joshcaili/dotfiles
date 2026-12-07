const { randomUUID } = require('crypto');
const { resolveGroupLabelHoverArea } = require('../gallery/gallery-group-labels.js');
const { normalizeGallerySortMode } = require('../gallery/gallery-sort.js');
const GALLERY_VIEW_TYPE = 'tagstudio-preview-gallery-view';
const ZOOM_FIELDS = ['mediaZoom', 'textZoom', 'groupZoom', 'fileZoom'];
const VISIBILITY_FIELDS = ['hideHouseCards', 'hideGalleryCards', 'hideOtherCards'];

function normalizeGallerySettings(settings = {}) {
  if (!settings || typeof settings !== "object") settings = {};
  const result = {};
  for (const key of ZOOM_FIELDS) result[key] = Number.isFinite(settings[key]) && settings[key] >= 0 ? settings[key] : 3;
  for (const key of VISIBILITY_FIELDS) result[key] = settings[key] === true;
  result.gallerySortMode = normalizeGallerySortMode(settings.gallerySortMode);
  result.gallerySortReverse = settings.gallerySortReverse === true;
  const hover = resolveGroupLabelHoverArea(settings);
  result.groupLabelHoverAreaWidth = hover.width;
  result.groupLabelHoverAreaHeight = hover.height;
  return result;
}
function uniqueGalleryName(name, definitions, excludeId) {
  const desired = typeof name === 'string' ? name.trim() : '';
  if (!desired) return '';
  const used = new Set(definitions.filter(row => row.id !== excludeId).map(row => row.name.toLocaleLowerCase()));
  let next = desired, suffix = 2;
  while (used.has(next.toLocaleLowerCase())) next = `${desired} (${suffix++})`;
  return next;
}
function normalizeSavedPreviewGalleries(values) {
  const result = [], ids = new Set();
  for (const row of Array.isArray(values) ? values : []) {
    if (!row || typeof row.name !== 'string' || !row.name.trim()) continue;
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : randomUUID();
    if (ids.has(id)) continue;
    ids.add(id);
    result.push({ id, name: uniqueGalleryName(row.name, result), searchQuery: typeof row.searchQuery === 'string' ? row.searchQuery : '', settings: normalizeGallerySettings(row.settings) });
  }
  return result;
}
function savedPreviewGalleryDisplayName(row) { return `New tab Preview Gallery: "${row.name}"`; }
function syncSavedPreviewGalleryCommands(plugin, previousIds) {
  for (const id of previousIds || []) plugin.app.commands.removeCommand?.(`${plugin.manifest.id}:${id}`);
  const next = new Set();
  for (const row of plugin.savedPreviewGalleries || []) {
    const id = `saved-preview-gallery-${row.id}`;
    next.add(id);
    plugin.addCommand({ id, name: savedPreviewGalleryDisplayName(row), callback: () => plugin.openSavedPreviewGallery(row.id) });
    const currentId = `${id}-current-tab`;
    next.add(currentId);
    plugin.addCommand({ id: currentId, name: `replace tab Preview Gallery: "${row.name}"`,
      callback: () => plugin.openSavedPreviewGallery(row.id, 'current') });
  }
  return next;
}
async function openPreviewGallery(plugin, id = null, destination = 'tab') {
  if (id && !plugin.savedPreviewGalleries.some(row => row.id === id)) return false;
  const workspace = plugin.app.workspace;
  const currentLeaf = destination === 'current' ? workspace.getLeaf(false) : null;
  if (destination === 'current' && !currentLeaf) return false;
  // Only replacement commands coalesce concurrent requests for the same leaf.
  // Every new-tab invocation owns a fresh leaf, including rapid repeats.
  let pending;
  if (currentLeaf) {
    const byLeaf = plugin._openingCurrentPreviewGalleries ||= new WeakMap();
    pending = byLeaf.get(currentLeaf);
    if (!pending) byLeaf.set(currentLeaf, pending = new Map());
  }
  const key = id || '__ordinary__';
  if (pending?.has(key)) return pending.get(key);
  const opening = (async () => {
    let leaf = currentLeaf;
    if (!leaf) {
      // getLeaf('tab') can reuse an empty tab. Insert explicitly so the
      // new-tab command leaves the source tab intact, even when it is blank.
      const source = workspace.getMostRecentLeaf();
      const parent = source?.parent;
      leaf = parent
        ? workspace.createLeafInParent(parent, parent.children.indexOf(source) + 1)
        : workspace.getLeaf('tab');
    }
    if (!leaf) return false;
    await leaf.setViewState({ type: GALLERY_VIEW_TYPE, active: true, state: id ? { savedGalleryId: id } : {} });
    await workspace.revealLeaf(leaf);
    return true;
  })();
  pending?.set(key, opening);
  try { return await opening; } finally { pending?.delete(key); }
}
module.exports = { normalizeGallerySettings, uniqueGalleryName, normalizeSavedPreviewGalleries, savedPreviewGalleryDisplayName, syncSavedPreviewGalleryCommands, openPreviewGallery };
