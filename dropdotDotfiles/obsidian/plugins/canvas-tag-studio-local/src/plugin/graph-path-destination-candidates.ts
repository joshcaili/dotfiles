const { buildGraphMoveNodeIndex } = require("../domain/services/graph/graph-move-service.ts");
const { buildGraphPathCandidates } = require("../domain/services/graph/graph-path-picker.ts");

function terminalPathSegment(value: unknown): string {
  const normalized = String(value == null ? "" : value).trim().replace(/\\/g, "/");
  return normalized.split("/").filter(Boolean).at(-1) || "";
}

function pathNameWithoutExtension(value: unknown): string {
  const segment = terminalPathSegment(value);
  const extensionAt = segment.lastIndexOf(".");
  return extensionAt > 0 && extensionAt < segment.length - 1
    ? segment.slice(0, extensionAt)
    : segment;
}

function hasTerminalFileExtension(value: unknown): boolean {
  const segment = terminalPathSegment(value);
  const extensionAt = segment.lastIndexOf(".");
  return extensionAt > 0 && extensionAt < segment.length - 1;
}

function fileItemKey(candidate: any): string {
  return terminalPathSegment(candidate && candidate.name).toLocaleLowerCase();
}

function isFileItemCandidate(candidate: any): boolean {
  return candidate && candidate.entityType !== "tag" && hasTerminalFileExtension(candidate.name);
}

function candidateFileReferenceKeys(candidate: any): string[] {
  const properties = candidate && candidate.properties || {};
  const avatar = candidate && candidate.avatar;
  const values = [
    candidate && candidate.name,
    properties.node_file,
    candidate && candidate.imageReference,
    typeof avatar === "object" && avatar ? (avatar.imagePath || avatar.path || avatar.source) : avatar
  ];
  return Array.from(new Set(values
    .filter(hasTerminalFileExtension)
    .map((value) => terminalPathSegment(value).toLocaleLowerCase())
    .filter(Boolean)));
}

function asFolderStylePathCandidate(candidate: any): any {
  const path = Array.isArray(candidate.path) ? candidate.path.map(String) : [];
  const normalizedName = pathNameWithoutExtension(candidate.name || path.at(-1));
  if (path.length) path[path.length - 1] = normalizedName || path[path.length - 1];
  else if (normalizedName) path.push(normalizedName);
  return {
    ...candidate,
    name: normalizedName || candidate.name,
    path,
    pathText: `${path.join("/")}/`
  };
}

/**
 * Builds the path destinations shared by Graph Move and the Gallery search
 * picker. Keeping the plugin-facing setup here guarantees both consumers use
 * the same graph snapshot, breadcrumb configuration, node identities, and
 * avatar/property data.
 */
export function graphPathDestinationCandidates(
  plugin: any,
  state: any,
  excludedIds: Iterable<string> = []
): any[] | null {
  const breadcrumbRelationTypes = Array.isArray(plugin && plugin.graphPathBreadcrumbRelationTypes)
    ? plugin.graphPathBreadcrumbRelationTypes.map(String).filter(Boolean)
    : [];
  if (!breadcrumbRelationTypes.length) return null;

  const data = plugin && plugin.db && plugin.db.data || {};
  const index = buildGraphMoveNodeIndex(data, state || {});
  const nodes: any[] = [];
  const seen = new Set<string>();
  for (const matches of index.values()) {
    for (const node of matches) {
      const id = String(node.id);
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push(node);
    }
  }

  const propertiesById = new Map<string, Record<string, unknown>>();
  const rememberProperties = (record: any) => {
    if (!record || record.id == null) return;
    propertiesById.set(String(record.id), { ...(record.properties || {}) });
  };
  for (const record of data.tags || []) rememberProperties(record);
  for (const record of data.entries || []) rememberProperties(record);
  for (const record of state && state.nodes || []) rememberProperties(record);

  const excluded = new Set(Array.from(excludedIds, String));
  const incomingNodeIds = new Set(
    (state && Array.isArray(state.edges) ? state.edges : [])
      .filter((edge: any) => edge && edge.target_id != null)
      .map((edge: any) => String(edge.target_id))
  );
  const candidates = buildGraphPathCandidates({
    nodes,
    edges: state && state.edges || [],
    breadcrumbRelationTypes,
    imageProperty: String(plugin && plugin.fullGraphImageProperty || ""),
    propertiesById
  }).filter((candidate: any) => candidate.entityType === "entry");
  const attachedFileItemKeys = new Set(
    candidates
      .filter((candidate: any) => incomingNodeIds.has(String(candidate.id)))
      .flatMap(candidateFileReferenceKeys)
  );
  return candidates
    .filter((candidate: any) => {
      if (excluded.has(String(candidate.id))) return false;
      if (!isFileItemCandidate(candidate)) return true;
      // Attached file/item nodes are represented by their breadcrumb parent.
      // Also suppress an unlinked duplicate when the same file-like name is
      // already attached elsewhere in the graph.
      return !incomingNodeIds.has(String(candidate.id))
        && !attachedFileItemKeys.has(fileItemKey(candidate));
    })
    .map((candidate: any) => isFileItemCandidate(candidate)
      ? asFolderStylePathCandidate(candidate)
      : candidate);
}

export function canonicalGraphPathCandidateId(candidate: any): string | null {
  if (!candidate || candidate.id == null) return null;
  const kind = String(candidate.entityType || "").trim();
  if (!["entry", "tag", "graph"].includes(kind)) return null;
  return `${kind}:${String(candidate.id)}`;
}
