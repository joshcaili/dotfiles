const EDGE_COLORS_CHANGED = "tagstudio:graph-edge-colors-changed";

function relationColorKey(name) {
  const label = String(name == null ? "" : name).trim();
  return !label || label.toLowerCase() === "(unlabeled)" ? "()" : label.toLowerCase();
}

function edgeColorName(edge) {
  const name = edge.relationType;
  if (edge.edgeKind === "tagged" && String(name || "").trim().toLowerCase() === "tagged") return "()";
  if (name == null && (edge.edgeKind === "is_a" || !edge.edgeKind)) return "is_a";
  return String(name == null ? "" : name).trim() || "()";
}

function normalizeGraphEdgeColors(value) {
  return Object.fromEntries(Object.entries(value && typeof value === "object" && !Array.isArray(value) ? value : {})
    .filter(([, color]) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))
    .map(([name, color]) => [relationColorKey(name), color.toLowerCase()]));
}

function resolveEdgeColor(edge, colors, style, fallback) {
  const custom = colors && Object.hasOwn(colors, relationColorKey(edgeColorName(edge)))
    ? colors[relationColorKey(edgeColorName(edge))] : null;
  if (custom) return custom;
  if (["is_a", "global"].includes(edge.edgeKind)) return style.getPropertyValue("--color-blue").trim() || "#086dd7";
  if (["tagged", "entry"].includes(edge.edgeKind)) return style.getPropertyValue("--interactive-accent").trim() || "#7c6ef8";
  return fallback || style.getPropertyValue("--graph-line").trim() || "#555555";
}

module.exports = { EDGE_COLORS_CHANGED, relationColorKey, edgeColorName, normalizeGraphEdgeColors, resolveEdgeColor };
