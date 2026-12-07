const { matchesGalleryNodeSearch } = require("./gallery-node-search.js");

function isGallerySearchMatch(hits, mode, canvasPath, nodeId, node, nodeClauses, containedNodes) {
  if (!matchesGalleryNodeSearch(node, nodeClauses, containedNodes)) return false;
  if (!hits) return true;
  const matched = nodeId != null && !!hits.get(canvasPath)?.has(nodeId);
  return mode === "exclude" ? !matched : matched;
}

function splitGallerySearchPolarity(ast) {
  let positiveAst = ast;
  let isNegated = false;
  while (positiveAst && positiveAst.expression && positiveAst.expression.type === "Not") {
    isNegated = !isNegated;
    positiveAst = { ...positiveAst, expression: positiveAst.expression.expression };
  }
  return { ast: positiveAst, mode: isNegated ? "exclude" : "include" };
}

module.exports = { isGallerySearchMatch, splitGallerySearchPolarity };
