import type { GraphMoveNode } from "./graph-move-service.ts";

export type GraphPathCandidate = GraphMoveNode & {
  path: string[];
  pathText: string;
  shortId: string;
  imageReference?: unknown;
};

type GraphEdge = { source_id: unknown; target_id: unknown; relation_type?: unknown };

/**
 * House filesystem Entries keep their authoritative hierarchy in node_file.
 * Keep this separate from graph-node names: node_id may be a legacy identity
 * and the stored contains projection can briefly lag behind a filesystem move
 * or startup reconciliation.
 */
export function nodeFilePathSegments(value: unknown): string[] {
  return String(value == null ? "" : value)
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function fuzzySegmentScore(query: string, value: string): number | null {
  const needle = query.trim().toLocaleLowerCase();
  const haystack = value.trim().toLocaleLowerCase();
  if (!needle) return 0;
  if (needle === haystack) return 1000;
  if (haystack.startsWith(needle)) return 750 - (haystack.length - needle.length);
  let at = 0;
  let gaps = 0;
  let previous = -1;
  for (const char of needle) {
    const found = haystack.indexOf(char, at);
    if (found < 0) return null;
    if (previous >= 0) gaps += found - previous - 1;
    previous = found;
    at = found + 1;
  }
  return 500 - gaps - (haystack.length - needle.length);
}

export function scoreGraphPathQuery(query: unknown, path: string[]): number | null {
  const parts = String(query == null ? "" : query)
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return 0;
  if (parts.length > path.length) return null;
  let best: number | null = null;
  for (let start = 0; start <= path.length - parts.length; start++) {
    let score = 0;
    let matched = true;
    for (let index = 0; index < parts.length; index++) {
      const segmentScore = fuzzySegmentScore(parts[index], path[start + index]);
      if (segmentScore == null) { matched = false; break; }
      score += segmentScore;
    }
    if (matched) {
      score -= start * 2;
      if (best == null || score > best) best = score;
    }
  }
  return best;
}

function shortGraphId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export function buildGraphPathCandidates(options: {
  nodes: GraphMoveNode[];
  edges: GraphEdge[];
  breadcrumbRelationTypes: string[];
  imageProperty: string;
  propertiesById?: Map<string, Record<string, unknown>>;
}): GraphPathCandidate[] {
  const nodeById = new Map(options.nodes.map((node) => [String(node.id), node]));
  const relations = new Set((options.breadcrumbRelationTypes || []).map(String));
  const parents = new Map<string, string[]>();
  for (const edge of options.edges || []) {
    if (!relations.has(String(edge.relation_type == null ? "" : edge.relation_type))) continue;
    const source = String(edge.source_id), target = String(edge.target_id);
    if (!nodeById.has(source) || !nodeById.has(target)) continue;
    const list = parents.get(target) || [];
    list.push(source);
    parents.set(target, list);
  }
  for (const list of parents.values()) list.sort((a, b) => a.localeCompare(b));

  const candidates: GraphPathCandidate[] = [];
  for (const node of options.nodes) {
    const chain: GraphMoveNode[] = [];
    const visited = new Set<string>();
    let current: GraphMoveNode | undefined = node;
    while (current && !visited.has(String(current.id))) {
      visited.add(String(current.id));
      chain.push(current);
      const parentId = (parents.get(String(current.id)) || [])[0];
      current = parentId ? nodeById.get(parentId) : undefined;
    }
    chain.reverse();
    // A graph path is the sequence of node `name` properties along the
    // configured parent→child edges. Labels do not affect path membership;
    // Entry→Entry paths work exactly like any other node combination.
    const path = chain.map((item) => item.name || "(unnamed)");
    if (!path.length) path.push(node.name || "(unnamed)");
    const properties = options.propertiesById && options.propertiesById.get(String(node.id));
    const imageReference = options.imageProperty && properties
      ? properties[options.imageProperty]
      : undefined;
    const avatar = (node as any).avatar || (properties ? (properties.avatar || (properties as any).__tagstudio_avatar) : undefined);
    candidates.push({
      ...node,
      path,
      pathText: path.join("/"),
      shortId: shortGraphId(String(node.id)),
      imageReference,
      avatar,
      properties
    });
  }
  return candidates.sort((a, b) => a.pathText.localeCompare(b.pathText) || a.id.localeCompare(b.id));
}

/**
 * Builds House hierarchy choices from native Entries only.  Keeping this next
 * to the general graph-path builder lets Housegraph and Graph Move share the
 * same path representation and avatar-aware picker without treating Tags as
 * House folders.
 */
export function buildEntryPathCandidates(options: {
  entries: any[];
  edges: GraphEdge[];
  relationType?: string;
  imageProperty?: string;
}): GraphPathCandidate[] {
  const entries = Array.isArray(options.entries) ? options.entries : [];
  const entryIds = new Set(entries.map((entry) => String(entry && entry.id)).filter(Boolean));
  const nodes: GraphMoveNode[] = entries
    .filter((entry) => entry && entry.id != null)
    .map((entry) => ({
      id: String(entry.id),
      labels: ["Entry"],
      name: String(entry.name || (entry.properties && entry.properties.name) || entry.node_id || (entry.properties && entry.properties.node_file) || entry.id),
      entityType: "entry"
    }));
  const propertiesById = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (!entry || entry.id == null) continue;
    const properties = { ...(entry.properties || {}) } as Record<string, unknown>;
    (properties as any).avatar = (entry as any).avatar || (properties as any).avatar;
    propertiesById.set(String(entry.id), properties);
  }
  const relationType = String(options.relationType || "contains");
  const edges = (options.edges || []).filter((edge) =>
    entryIds.has(String(edge && edge.source_id)) &&
    entryIds.has(String(edge && edge.target_id)) &&
    String(edge && edge.relation_type || "()").trim() === relationType
  );
  return buildGraphPathCandidates({
    nodes,
    edges,
    breadcrumbRelationTypes: [relationType],
    imageProperty: String(options.imageProperty || ""),
    propertiesById
  });
}
