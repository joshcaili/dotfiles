const NODE_GEOMETRY = new Set(['x', 'y', 'width', 'height']);
const VIEWPORT = new Set(['viewport', 'viewportState', 'pan', 'zoom']);
const { withoutLastOpened } = require('./canvas-node-dates.js');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

/** Null means unknown: callers must invalidate conservatively. */
function canvasSemanticFingerprint(data) {
  try {
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return null;
    data = withoutLastOpened(data);
    const records = (rows, omitted) => {
      if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row) || row.id == null)) throw new Error('Invalid Canvas record');
      return rows.map(row => canonical(Object.fromEntries(Object.entries(row).filter(([key]) => !omitted.has(key)))))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)) || JSON.stringify(a).localeCompare(JSON.stringify(b)));
    };
    return JSON.stringify(canonical({
      ...Object.fromEntries(Object.entries(data).filter(([key]) => !VIEWPORT.has(key) && key !== 'nodes' && key !== 'edges')),
      nodes: records(data.nodes, NODE_GEOMETRY), edges: records(data.edges, new Set())
    }));
  } catch (_) { return null; }
}

module.exports = { canvasSemanticFingerprint };
