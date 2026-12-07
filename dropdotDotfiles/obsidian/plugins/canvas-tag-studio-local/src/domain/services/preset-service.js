const { TAGSTUDIO_PRESET_ENTRY_ID } = require("../constants.js");

function clonePresetProperties(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return Object.assign({}, value);
  }
}

function draftTagProperties(value) {
  const properties = clonePresetProperties(value);
  delete properties.label;
  delete properties.name;
  delete properties.__preset;
  delete properties.preset;
  return properties;
}

function sortPresetPickerItems(presets, currentPresetId = null) {
  const currentId = currentPresetId == null ? null : String(currentPresetId);
  return (Array.isArray(presets) ? presets : []).slice().sort((left, right) => {
    const leftCurrent = currentId != null && String(left.id) === currentId;
    const rightCurrent = currentId != null && String(right.id) === currentId;
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
    return String(left.name || left.id || "").localeCompare(String(right.name || right.id || ""));
  }).map((preset) => ({ preset, label: String(preset.name || preset.id || "Untitled preset") }));
}

/**
 * Normalizes a preset draft by retaining only the undirected connected component
 * rooted at the placeholder Entry node. Any isolated/disconnected tags and relations
 * outside Entry's reachable component are pruned.
 *
 * @param {object} draft
 * @returns {object} The normalized draft with disconnected elements removed.
 */
function retainEntryConnectedComponent(draft) {
  if (!draft || typeof draft !== "object") return draft;
  const tags = Array.isArray(draft.tags) ? draft.tags : [];
  const edges = Array.isArray(draft.edges) ? draft.edges : [];
  if (tags.length === 0) return draft;

  const entryId = TAGSTUDIO_PRESET_ENTRY_ID;
  const adj = new Map();
  const addAdj = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a).add(b);
  };

  for (const edge of edges) {
    const sourceKey = edge.sourceKey != null ? String(edge.sourceKey) : "";
    const targetKey = edge.targetKey != null ? String(edge.targetKey) : "";
    if (sourceKey && targetKey) {
      addAdj(sourceKey, targetKey);
      addAdj(targetKey, sourceKey);
    }
  }

  const visited = new Set([entryId]);
  const queue = [entryId];
  while (queue.length > 0) {
    const curr = queue.shift();
    const neighbors = adj.get(curr);
    if (neighbors) {
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
  }

  const retainedTags = tags.filter((tag) => {
    const key = tag.key != null ? String(tag.key) : null;
    const id = tag.id != null ? String(tag.id) : null;
    return (key && visited.has(key)) || (id && visited.has(id));
  });

  const retainedTagKeys = new Set(retainedTags.map((t) => String(t.key || t.id)));
  retainedTagKeys.add(entryId);

  const retainedEdges = edges.filter((edge) => {
    const s = edge.sourceKey != null ? String(edge.sourceKey) : "";
    const t = edge.targetKey != null ? String(edge.targetKey) : "";
    return retainedTagKeys.has(s) && retainedTagKeys.has(t);
  });

  draft.tags = retainedTags;
  draft.edges = retainedEdges;
  return draft;
}

module.exports = {
  clonePresetProperties,
  draftTagProperties,
  sortPresetPickerItems,
  retainEntryConnectedComponent
};
