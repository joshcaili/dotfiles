/** Shared preparation and execution for graph moves and deferred cut/paste. */
const { getGlobalRelations, stripLegacyRelationRegistry } = require("../global-relation-rename-service.js");

export type GraphMoveNode = {
  id: string;
  labels: string[];
  name: string;
  entityType: "tag" | "entry" | "graph";
};

type GraphEdge = {
  id: string;
  source_id: string;
  target_id: string;
  relation_type: string;
  properties: Record<string, unknown>;
};

export function normalizeGraphMoveId(value: unknown): string {
  const trimmed = String(value == null ? "" : value).trim();
  return trimmed.startsWith("#") ? trimmed.slice(1).trim() : trimmed;
}

export function buildGraphMoveNodeIndex(data: any, state: any): Map<string, GraphMoveNode[]> {
  const index = new Map<string, GraphMoveNode[]>();
  const add = (node: GraphMoveNode) => {
    if (!node.id) return;
    const matches = index.get(node.id) || [];
    const existing = matches.find(m => m.id === node.id);
    if (existing) {
      if (existing.entityType === "graph" && node.entityType !== "graph") {
        existing.entityType = node.entityType;
        existing.labels = node.labels;
        existing.name = node.name || existing.name;
      }
      return;
    }
    matches.push(node);
    index.set(node.id, matches);
  };

  for (const tag of data && data.tags || []) {
    add({
      id: String(tag.id),
      labels: ["Tag"],
      name: String(tag.name == null ? "" : tag.name),
      entityType: "tag"
    });
  }
  for (const entry of data && data.entries || []) {
    const properties = entry && entry.properties && typeof entry.properties === "object" ? entry.properties : {};
    add({
      id: String(entry.id),
      labels: ["Entry"],
      name: String(entry.name || properties.name || ""),
      entityType: "entry"
    });
  }
  for (const node of state && state.nodes || []) {
    const properties = node && node.properties && typeof node.properties === "object" ? node.properties : {};
    const labels = Array.isArray(node.labels) ? node.labels.map(String).filter(Boolean) : [];
    const entityType: "tag" | "entry" | "graph" =
      node.entityType === "entry" || labels.includes("Entry") ? "entry" :
      node.entityType === "tag" || labels.includes("Tag") ? "tag" :
      (node.entityType || "graph");
    add({
      id: String(node.id || node.rawId),
      labels,
      name: String(properties.name || node.name || ""),
      entityType
    });
  }
  return index;
}

export function resolveGraphMoveNode(index: Map<string, GraphMoveNode[]>, rawId: unknown): GraphMoveNode | null {
  const matches = index.get(normalizeGraphMoveId(rawId)) || [];
  return matches.length === 1 ? matches[0] : null;
}

export function graphMoveNodeDisplay(node: GraphMoveNode): string {
  const label = node.labels.length ? `:${node.labels.join(":")}` : ":()";
  return `${label} — ${node.name || "(unnamed)"}`;
}

export function materializeLegacyFullGraphEdges(state: any, data: any, createEdgeId: () => string): any {
  const next = JSON.parse(JSON.stringify(state || {}));
  stripLegacyRelationRegistry({ full_graph: next });
  next.nodes = Array.isArray(next.nodes) ? next.nodes : [];
  next.edges = Array.isArray(next.edges) ? next.edges : [];
  const existing = new Set(next.edges.map((edge: GraphEdge) => `${edge.source_id}|${edge.target_id}|${edge.relation_type}`));
  const add = (source: unknown, target: unknown, relationType: unknown, properties: unknown) => {
    const sourceId = String(source);
    const targetId = String(target);
    const type = String(relationType == null ? "()" : relationType).trim() || "()";
    const key = `${sourceId}|${targetId}|${type}`;
    if (existing.has(key)) return;
    existing.add(key);
    next.edges.push({ id: createEdgeId(), source_id: sourceId, target_id: targetId, relation_type: type, properties: properties && typeof properties === "object" ? { ...properties } : {} });
  };
  for (const edge of data && data.full_graph && data.full_graph.edges || []) {
    if (edge.relation_type === "is_a") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
    else if (edge.relation_type === "()") add(edge.source_id, edge.target_id, edge.relation_type, edge.properties);
  }
  next.migrated_legacy_edges = true;

  return next;
}

export function isDirectedReachable(edges: GraphEdge[], sourceId: string, destinationId: string): boolean {
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    const source = String(edge.source_id), target = String(edge.target_id);
    const targets = outgoing.get(source) || [];
    targets.push(target);
    outgoing.set(source, targets);
  }
  const seen = new Set<string>([sourceId]);
  const queue = [sourceId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const target of outgoing.get(current) || []) {
      if (target === destinationId) return true;
      if (!seen.has(target)) { seen.add(target); queue.push(target); }
    }
  }
  return false;
}

export function computeGraphMoveSet(edges: GraphEdge[], sourceId: string, destinationId?: string): Set<string> {
  const destId = destinationId ? String(destinationId) : null;
  const incident = new Map<string, GraphEdge[]>();
  const outgoing = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const source = String(edge.source_id), target = String(edge.target_id);
    const sourceEdges = outgoing.get(source) || [];
    sourceEdges.push(edge); outgoing.set(source, sourceEdges);
    for (const id of [source, target]) {
      const edgesForNode = incident.get(id) || [];
      edgesForNode.push(edge); incident.set(id, edgesForNode);
    }
  }

  const moveSet = new Set<string>([sourceId]);
  const queue: string[] = [];
  // Deliberately seed only from the source's outgoing edges. Incoming parents
  // are not part of the component traversal. Destination is a traversal barrier.
  for (const edge of outgoing.get(sourceId) || []) {
    const target = String(edge.target_id);
    if (target === destId) continue;
    if (!moveSet.has(target)) { moveSet.add(target); queue.push(target); }
  }
  while (queue.length) {
    const current = queue.shift()!;
    for (const edge of incident.get(current) || []) {
      const source = String(edge.source_id), target = String(edge.target_id);
      const other = source === current ? target : source;
      // Destination is a traversal barrier and never enters the move-set.
      if (other === destId) continue;
      // Do not use an incoming edge to re-expand from the root. It remains a
      // boundary edge even when discovered from a descendant.
      if (other === sourceId && target === sourceId) continue;
      if (!moveSet.has(other)) { moveSet.add(other); queue.push(other); }
    }
  }
  return moveSet;
}

export type GraphMovePrepareResult =
  | {
      ok: true;
      needsRelationPrompt: false;
      state: any;
      moveSet: Set<string>;
      selectedRelationType?: string;
      oldIncomingEdges: GraphEdge[];
      sourceNode: GraphMoveNode;
      destinationNode: GraphMoveNode | null;
    }
  | {
      ok: true;
      needsRelationPrompt: true;
      distinctOldRelationTypes: string[];
      knownRelationTypes: string[];
      sourceNode: GraphMoveNode;
      destinationNode: GraphMoveNode | null;
    }
  | {
      ok: false;
      error: "source_not_found" | "destination_not_found" | "same_node" | "cycle";
    };

export function prepareGraphMove(
  state: any,
  data: any,
  sourceInput: unknown,
  destinationInput: unknown,
  createEdgeId: () => string,
  options?: { selectedRelationType?: string }
): GraphMovePrepareResult {
  const next = materializeLegacyFullGraphEdges(state, data, createEdgeId);
  const index = buildGraphMoveNodeIndex(data, next);
  const sourceId = normalizeGraphMoveId(sourceInput);
  const destinationId = normalizeGraphMoveId(destinationInput);
  const sourceNode = resolveGraphMoveNode(index, sourceId);
  const destinationNode = resolveGraphMoveNode(index, destinationId);

  if (!sourceNode) return { ok: false, error: "source_not_found" };
  if (destinationInput != null && !destinationNode) return { ok: false, error: "destination_not_found" };
  if (sourceId === destinationId) return { ok: false, error: "same_node" };

  if (isDirectedReachable(next.edges, sourceId, destinationId)) return { ok: false, error: "cycle" };

  const oldIncomingEdges = next.edges.filter((edge: GraphEdge) => String(edge.target_id) === sourceId);

  if (destinationInput == null) {
    next.edges = next.edges.filter((edge: GraphEdge) => String(edge.target_id) !== sourceId);
    return { ok: true, needsRelationPrompt: false, state: next,
      moveSet: computeGraphMoveSet(next.edges, sourceId), oldIncomingEdges, sourceNode, destinationNode: null };
  }

  let distinctOldRelationTypes: string[] = [];
  if (data && data.full_graph && data.full_graph.edges) {
    const nativeParents = data.full_graph.edges.filter((p: any) => String(p.target_id) === sourceId && p.relation_type === "is_a");
    if (nativeParents.length > 0) {
      distinctOldRelationTypes = Array.from(new Set(
        nativeParents.map((p: any) => String(p.relation_type || "()").trim()).filter(Boolean)
      ));
    }
  }

  if (distinctOldRelationTypes.length === 0) {
    distinctOldRelationTypes = Array.from(new Set(
      oldIncomingEdges.map((edge: GraphEdge) => String(edge.relation_type || "()").trim()).filter(Boolean)
    ));
  }

  let selectedRelationType: string | null = null;
  if (options?.selectedRelationType != null && String(options.selectedRelationType).trim() !== "") {
    selectedRelationType = String(options.selectedRelationType).trim();
  } else if (distinctOldRelationTypes.length === 1) {
    selectedRelationType = distinctOldRelationTypes[0];
  }

  if (!selectedRelationType) {
    const known = new Set<string>([
      ...getGlobalRelations({ ...data, full_graph: next, full_graph_state: next }).map((group: { name: string }) => group.name),
      ...distinctOldRelationTypes
    ]);
    return {
      ok: true,
      needsRelationPrompt: true,
      distinctOldRelationTypes,
      knownRelationTypes: Array.from(known).filter(Boolean),
      sourceNode,
      destinationNode
    };
  }

  const moveSet = computeGraphMoveSet(next.edges, sourceId, destinationId);
  // Unconditionally remove every old incoming relationship targeting Source.
  next.edges = next.edges.filter((edge: GraphEdge) => String(edge.target_id) !== sourceId);
  next.edges.push({ id: createEdgeId(), source_id: destinationId, target_id: sourceId, relation_type: selectedRelationType, properties: {} });

  return {
    ok: true,
    needsRelationPrompt: false,
    state: next,
    moveSet,
    selectedRelationType,
    oldIncomingEdges,
    sourceNode,
    destinationNode
  };
}

export function verifyCompletedGraphMove(state: any, sourceId: string, destinationId: string, relationshipType: string): boolean {
  const incoming = (state && state.edges || []).filter((edge: GraphEdge) => String(edge.target_id) === sourceId);
  return incoming.length === 1 && String(incoming[0].source_id) === destinationId && String(incoming[0].relation_type) === relationshipType;
}

const createEdgeId = () => require("crypto").randomUUID();
const defaultRelationPrompt = (app: any, options: any) => require("../../../modals/graph-move-prompts.ts").promptForGraphMoveRelationType(app, options);

export async function performGraphMove(
  plugin: any,
  options: {
    sourceInput: unknown;
    destinationInput?: unknown;
    canCommit?: () => boolean;
    onCommitted?: (result: any) => void;
    selectedRelationType?: string;
    dependencies?: {
      Notice?: any;
      promptForGraphMoveRelationType?: any;
    };
  }
): Promise<boolean> {
  const Notice = options.dependencies?.Notice || require("obsidian").Notice;
  const promptForRelationType = options.dependencies?.promptForGraphMoveRelationType || defaultRelationPrompt;

  if (!plugin.db || !plugin.db.enabled || typeof plugin.db.getFullGraphState !== "function" || typeof plugin.db.moveGraphPathRelationships !== "function") {
    new Notice("Graph storage is not ready.");
    return false;
  }
  const sourceId = normalizeGraphMoveId(options.sourceInput);
  if (!sourceId) {
    new Notice("Invalid source node ID.");
    return false;
  }
  const state = plugin.fullGraphStateSnapshot ? plugin.fullGraphStateSnapshot() : plugin.db.getFullGraphState();
  const index = buildGraphMoveNodeIndex(plugin.db.data, state);
  const source = resolveGraphMoveNode(index, sourceId);
  if (!source) {
    new Notice(`Node #${sourceId || options.sourceInput} was not found.`);
    return false;
  }

  const destinationId = normalizeGraphMoveId(options.destinationInput);
  if (options.destinationInput != null && !destinationId) {
    new Notice("Invalid destination node ID.");
    return false;
  }

  let selectedRelationType = options.selectedRelationType;
  let result = prepareGraphMove(state, plugin.db.data, sourceId, options.destinationInput == null ? null : destinationId, createEdgeId, { selectedRelationType });

  if (!result.ok) {
    const messages: Record<string, string> = {
      source_not_found: `Node #${sourceId} was not found.`,
      destination_not_found: `Node #${destinationId || options.destinationInput} was not found.`,
      same_node: "A node cannot be moved under itself.",
      cycle: "Cannot move a node beneath one of its descendants.",
    };
    new Notice(messages[result.error] || "Move operation cannot be completed.");
    return false;
  }

  if (result.needsRelationPrompt) {
    const chosenType = await promptForRelationType(plugin.app, {
      title: `Choose Relation Type for #${sourceId} → #${destinationId}`,
      description: result.distinctOldRelationTypes.length > 1
        ? "Source has multiple incoming relation types. Choose the type for Destination → Source:"
        : "Source has no incoming parent. Choose the type for Destination → Source:",
      knownTypes: result.knownRelationTypes,
      defaultType: result.knownRelationTypes[0]
    });
    if (!chosenType) {
      // User canceled prompt -> abort without modifications
      return false;
    }
    selectedRelationType = chosenType;
    result = prepareGraphMove(state, plugin.db.data, sourceId, options.destinationInput == null ? null : destinationId, createEdgeId, { selectedRelationType });
    if (!result.ok || result.needsRelationPrompt) {
      new Notice("Could not prepare the graph move with the selected relation type.");
      return false;
    }
  }

  // Modal interaction may have changed both storage and the destination view.
  if (options.canCommit && !options.canCommit()) return false;
  const freshState = plugin.db.getFullGraphState();
  result = prepareGraphMove(freshState, plugin.db.data, sourceId,
    options.destinationInput == null ? null : destinationId, createEdgeId, { selectedRelationType });
  if (!result.ok || result.needsRelationPrompt) {
    new Notice("The graph changed. Paste again to choose a valid destination or relationship.");
    return false;
  }
  const effectiveRelationType = result.selectedRelationType || "";
  try {
    if (!plugin.db.moveGraphPathRelationships({
      sourceId, destinationId: options.destinationInput == null ? null : destinationId,
      relationshipType: effectiveRelationType, fullGraphState: result.state
    })) {
      new Notice("Could not move the graph path.");
      return false;
    }
  } catch (error) {
    console.error("Canvas Tag Studio: graph move failed", error);
    new Notice("Could not move the graph path.");
    return false;
  }
  if (options.onCommitted) options.onCommitted(result);

  if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
  if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
  new Notice(destinationId ? `Moved #${sourceId} to #${destinationId}` : `Detached #${sourceId}`);
  return true;
}
