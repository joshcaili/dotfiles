const { buildSharedFullGraphData } = require("../full-graph-data.js");
const { tagPreset } = require("./preset-tag-duplicate-service.js");
const { tagStudioParseGraphRelationLabels } = require("../relation-labels.js");
const PARENTOF_RELATION = "parentof";
const isParentOf = value => String(value ?? "").trim().toLowerCase() === PARENTOF_RELATION;

function hierarchyRelationLabels(additional = []) {
  return [PARENTOF_RELATION, ...tagStudioParseGraphRelationLabels(additional).filter(label => !isParentOf(label))];
}
function relationMatcher(relations) {
  const allowed = new Set(hierarchyRelationLabels(relations).map(label => label.toLocaleLowerCase()));
  return value => allowed.has(String(value ?? "").trim().toLocaleLowerCase());
}

function parentOfGraph(data, state, imageProperty = "", relations = []) {
  const includes = relationMatcher(relations);
  const graph = buildSharedFullGraphData({ data, state, imageProperty });
  const records = new Map([
    ...(data.tags || []).map(node => [`tag:${node.id}`, node]),
    ...(data.entries || []).map(node => [`entry:${node.id}`, node]),
    ...(state.nodes || []).map(node => [`graph:${node.id}`, node])
  ]);
  for (const node of graph.nodes) node.preset = tagPreset(records.get(node.id) || node);
  graph.edges = graph.edges.filter(edge => includes(edge.relationType));
  return graph;
}

function matchParentOfRoots(graph, name, preset) {
  const nameQuery = String(name ?? "").trim().toLocaleLowerCase();
  const presetQuery = String(preset ?? "").trim().toLocaleLowerCase();
  if (!nameQuery && !presetQuery) return [];
  return graph.nodes.filter(node =>
    (!nameQuery || String(node.name ?? "").toLocaleLowerCase() === nameQuery)
    && (!presetQuery || String(node.preset ?? tagPreset(node)).toLocaleLowerCase() === presetQuery)
  ).map(node => String(node.id));
}

function parentOfComponent(graph, roots, relations = []) {
  const includes = relationMatcher(relations);
  const existing = new Set(graph.nodes.map(node => String(node.id)));
  const visited = new Set(Array.from(roots || [], String).filter(id => existing.has(id)));
  const adjacency = new Map();
  for (const edge of graph.edges) {
    if (!includes(edge.relationType)) continue;
    const a = String(edge.source.id), b = String(edge.target.id);
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a).push(b); adjacency.get(b).push(a);
  }
  const queue = [...visited];
  for (let index = 0; index < queue.length; index++) {
    for (const id of adjacency.get(queue[index]) || []) {
      if (!visited.has(id)) { visited.add(id); queue.push(id); }
    }
  }
  return {
    nodes: graph.nodes.filter(node => visited.has(String(node.id))),
    edges: graph.edges.filter(edge => includes(edge.relationType)
      && visited.has(String(edge.source.id)) && visited.has(String(edge.target.id)))
  };
}
module.exports = { hierarchyRelationLabels, PARENTOF_RELATION, isParentOf, parentOfGraph, matchParentOfRoots, parentOfComponent };
