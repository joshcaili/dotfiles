function quoteExactQueryTerm(value) {
  return `"${String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function exactSubtreeQuery(nodeId) {
  return `under:${quoteExactQueryTerm(nodeId)}`;
}

function clampOffset(value, length) {
  return Math.max(0, Math.min(Number.isFinite(value) ? value : 0, length));
}

/**
 * Creates a whitespace-safe replacement for a Gallery query. A focused
 * CodeMirror editor supplies its selection; an unfocused editor uses its end.
 */
function gallerySearchTermInsertion(documentText, expression, selection) {
  const text = String(documentText == null ? "" : documentText);
  const range = selection || { from: text.length, to: text.length };
  const from = clampOffset(range.from, text.length);
  const to = clampOffset(range.to, text.length);
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const queryExpression = String(expression == null ? "" : expression);
  const prefix = before && !/\s$/.test(before) ? " " : "";
  const suffix = after && !/^\s/.test(after) ? " " : "";
  const insert = `${prefix}${queryExpression}${suffix}`;
  const cursor = start + prefix.length + queryExpression.length;
  return { from: start, to: end, insert, cursor };
}

module.exports = { quoteExactQueryTerm, exactSubtreeQuery, gallerySearchTermInsertion };
