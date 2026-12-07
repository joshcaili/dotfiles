"use strict";

/*
 * Additive Neo4j merge for Canvas Tag Studio.
 *
 * Unlike the legacy Neo4j sync scripts, this never uses Neo4j as an entry
 * source of truth. Existing compatibility entries are copied unchanged, so
 * flat House media paths and virtual House hierarchy entries stay intact.
 */

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ENTRY_PATH_KEYS = ["id", "canvas_path", "node_id", "node_type", "display_name"];
const ENTRY_PROPERTY_PATH_KEYS = ["node_file", "avatar", "canvas_path", "display_name", "node_id", "node_type"];

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function id(value) {
  return value == null ? "" : String(value).trim();
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function stripNodeIdentity(raw) {
  const out = Object.assign({}, object(raw));
  delete out.id; delete out._id; delete out["<id>"];
  return out;
}

function entryPathSnapshot(entries) {
  return new Map((entries || []).map((entry) => {
    const value = {};
    for (const key of ENTRY_PATH_KEYS) value[key] = entry && entry[key];
    value.properties = {};
    for (const key of ENTRY_PROPERTY_PATH_KEYS) value.properties[key] = object(entry && entry.properties)[key];
    return [id(entry && entry.id), JSON.stringify(value)];
  }));
}

function entryPathSnapshotUnchanged(before, entries) {
  const after = entryPathSnapshot(entries);
  for (const [entryId, snapshot] of before) {
    if (after.get(entryId) !== snapshot) throw new Error(`Entry path changed for ${entryId}`);
  }
}

function defaultGraph(data) {
  const graph = object(data.full_graph);
  data.full_graph = {
    labels: Array.isArray(graph.labels) ? graph.labels.slice() : ["Tag", "Entry"],
    relation_types: Array.isArray(graph.relation_types) ? graph.relation_types.slice() : [],
    nodes: Array.isArray(graph.nodes) ? graph.nodes.slice() : [],
    edges: Array.isArray(graph.edges) ? graph.edges.slice() : [],
    migrated_legacy_edges: !!graph.migrated_legacy_edges
  };
}

function createStats() {
  return { tagsAdded: 0, tagsUpdated: 0, entriesAdded: 0, entriesSkipped: 0, graphNodesAdded: 0, edgesAdded: 0, edgesSkipped: 0, tagEntriesAdded: 0, tagParentsAdded: 0, legacyTagNamesMigrated: 0, legacyAliasesRemoved: 0, legacyColorSecondaryRemoved: 0 };
}

function normalizeLegacyTagFields(data, stats) {
  for (const tag of data.tags || []) {
    const props = object(tag.properties);
    const currentName = String(tag.name == null ? "" : tag.name).trim();
    const legacyName = tag.tag_name != null ? tag.tag_name : (props.tag_name != null ? props.tag_name : props.name);
    if (!currentName && legacyName != null && String(legacyName).trim()) {
      tag.name = String(legacyName).trim();
      if (stats) stats.legacyTagNamesMigrated++;
    }
    delete tag.tag_name;
    delete props.tag_name;
    delete props.name;
    if (Object.prototype.hasOwnProperty.call(tag, "aliases")) { delete tag.aliases; if (stats) stats.legacyAliasesRemoved++; }
    if (Object.prototype.hasOwnProperty.call(props, "aliases")) { delete props.aliases; if (stats) stats.legacyAliasesRemoved++; }
    if (Object.prototype.hasOwnProperty.call(tag, "color_secondary")) { delete tag.color_secondary; if (stats) stats.legacyColorSecondaryRemoved++; }
    if (Object.prototype.hasOwnProperty.call(props, "color_secondary")) { delete props.color_secondary; if (stats) stats.legacyColorSecondaryRemoved++; }
    if (Object.keys(props).length) tag.properties = props;
    else delete tag.properties;
  }
}

function graphEdgeKey(edge) {
  return `${id(edge.source_id)}|${id(edge.target_id)}|${String(edge.relation_type || "").trim()}`;
}

function tagEntryKey(row) {
  return `${id(row.entry_id)}|${id(row.tag_id)}|${String(row.relationType || row.label || "()").trim() || "()"}`;
}

function tagParentKey(row) {
  return `${id(row.parent_id)}|${id(row.child_id)}|${String(row.relationType || row.label || "is_a").trim() || "is_a"}`;
}

function neoTag(raw) {
  const props = stripNodeIdentity(raw.properties);
  const name = raw.name || props.name || "";
  delete props.name; delete props.tag_name; delete props.aliases; delete props.color_secondary;
  return {
    id: id(raw.id),
    name: String(name),
    shorthand: raw.shorthand == null ? null : raw.shorthand,
    label: raw.label || (raw.labels || []).find((label) => label !== "Tag") || "",
    properties: props
  };
}

function mergeTag(existing, incoming) {
  const merged = Object.assign({}, existing, incoming, { id: id(existing.id) });
  merged.properties = Object.assign({}, object(existing.properties), object(incoming.properties));
  // Legacy exports stored this name in properties. The current field keeps it
  // readable without changing any entry data.
  delete merged.properties.id;
  return merged;
}

function removeMirroredGraphNodes(data) {
  // Tag Studio renders entries/tags from their dedicated arrays. Repeating
  // either identity in full_graph.nodes renders a second visual node such as
  // `:person :tag`. This array is reserved for graph-only node identities.
  const canonicalIds = new Set(data.entries.concat(data.tags).map((item) => id(item.id)));
  data.full_graph.nodes = data.full_graph.nodes.filter((node) => node && !canonicalIds.has(id(node.id)));
}

function validate(data, pathSnapshot) {
  const duplicate = (items, label) => {
    const seen = new Set();
    for (const item of items) {
      const key = id(item && item.id);
      if (!key) throw new Error(`${label} has a missing id`);
      if (seen.has(key)) throw new Error(`Duplicate ${label} id: ${key}`);
      seen.add(key);
    }
  };
  duplicate(data.entries, "entry");
  duplicate(data.tags, "tag");
  const entryIds = new Set(data.entries.map((entry) => id(entry.id)));
  const tagIds = new Set(data.tags.map((tag) => id(tag.id)));
  const graphIds = new Set([...entryIds, ...tagIds, ...data.full_graph.nodes.map((node) => id(node.id))]);
  for (const row of data.tag_entries) if (!entryIds.has(id(row.entry_id)) || !tagIds.has(id(row.tag_id))) throw new Error("Dangling tag_entries row");
  for (const row of data.tag_parents) if (!tagIds.has(id(row.parent_id)) || !tagIds.has(id(row.child_id))) throw new Error("Dangling tag_parents row");
  for (const edge of data.full_graph.edges) if (!graphIds.has(id(edge.source_id)) || !graphIds.has(id(edge.target_id))) throw new Error(`Dangling graph edge ${edge.id || ""}`);
  entryPathSnapshotUnchanged(pathSnapshot, data.entries);
}

function mergeCompatWithNeo4j(currentCompat, neo) {
  const data = clone(currentCompat);
  data.entries = Array.isArray(data.entries) ? data.entries : [];
  data.tags = Array.isArray(data.tags) ? data.tags : [];
  data.tag_entries = Array.isArray(data.tag_entries) ? data.tag_entries : [];
  data.tag_parents = Array.isArray(data.tag_parents) ? data.tag_parents : [];
  defaultGraph(data);
  const stats = createStats();
  normalizeLegacyTagFields(data, stats);
  const originalPaths = entryPathSnapshot(data.entries);
  const entryIds = new Set(data.entries.map((entry) => id(entry.id)));
  const tags = new Map(data.tags.map((tag) => [id(tag.id), tag]));
  removeMirroredGraphNodes(data);

  for (const node of neo.nodes || []) {
    const labels = Array.isArray(node.labels) ? node.labels.map(String) : [];
    const nodeId = id(node.id);
    if (!nodeId) continue;
    if (labels.includes("Entry")) {
      // Existing entries always win in their entirety. A Neo4j-only entry is
      // harmless to add, but cannot replace any current entry.
      if (entryIds.has(nodeId)) { stats.entriesSkipped++; continue; }
      const props = stripNodeIdentity(node.properties);
      data.entries.push({ id: nodeId, canvas_path: props.canvas_path || "", node_id: props.node_id || "", node_type: props.node_type || "file", display_name: props.display_name || "", properties: props });
      entryIds.add(nodeId); stats.entriesAdded++; continue;
    }
    const incoming = neoTag(Object.assign({}, node, { labels }));
    if (tags.has(nodeId)) {
      const existing = tags.get(nodeId);
      const merged = mergeTag(existing, incoming);
      tags.set(nodeId, merged);
      if (JSON.stringify(existing) !== JSON.stringify(merged)) stats.tagsUpdated++;
    }
    else { tags.set(nodeId, incoming); stats.tagsAdded++; }
  }
  data.tags = Array.from(tags.values());

  const edges = new Set(data.full_graph.edges.map(graphEdgeKey));
  const tagged = new Set(data.tag_entries.map(tagEntryKey));
  const parents = new Set(data.tag_parents.map(tagParentKey));
  for (const rel of neo.relationships || []) {
    const sourceId = id(rel.source_id), targetId = id(rel.target_id), type = String(rel.type || "()").trim() || "()";
    if (!sourceId || !targetId) continue;
    const props = stripNodeIdentity(rel.properties);
    if (type === "TAGGED" && entryIds.has(sourceId) && tags.has(targetId)) {
      const row = { id: `neo4j:${rel.neo_id}`, entry_id: sourceId, tag_id: targetId, relationType: "()", properties: props };
      if (!tagged.has(tagEntryKey(row))) { data.tag_entries.push(row); tagged.add(tagEntryKey(row)); stats.tagEntriesAdded++; }
    } else if (type === "IS_A" && tags.has(sourceId) && tags.has(targetId)) {
      const row = { id: `neo4j:${rel.neo_id}`, parent_id: sourceId, child_id: targetId, relationType: "is_a", properties: props };
      if (!parents.has(tagParentKey(row))) { data.tag_parents.push(row); parents.add(tagParentKey(row)); stats.tagParentsAdded++; }
    }
    const edge = { id: `neo4j:${rel.neo_id || crypto.randomUUID()}`, source_id: sourceId, target_id: targetId, relation_type: type, properties: props };
    if (!edges.has(graphEdgeKey(edge))) { data.full_graph.edges.push(edge); edges.add(graphEdgeKey(edge)); stats.edgesAdded++; }
    else stats.edgesSkipped++;
    if (!data.full_graph.relation_types.includes(type)) data.full_graph.relation_types.push(type);
  }
  for (const tag of data.tags) if (tag.label && !data.full_graph.labels.includes(String(tag.label))) data.full_graph.labels.push(String(tag.label));
  validate(data, originalPaths);
  return { data, stats };
}

function neo4jRequest(config, statement) {
  const uri = String(config.httpUrl || config.uri).replace("neo4j://", "http://").replace(":7687", ":7474");
  const url = new URL(`${uri.replace(/\/$/, "")}/db/${config.database || "neo4j"}/tx/commit`);
  const auth = "Basic " + Buffer.from(`${config.user}:${config.password}`).toString("base64");
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" } }, (res) => {
      let body = ""; res.on("data", (chunk) => { body += chunk; }); res.on("end", () => {
        try { const parsed = JSON.parse(body); if (parsed.errors && parsed.errors.length) reject(new Error(parsed.errors[0].message)); else resolve(parsed.results[0].data); } catch (error) { reject(error); }
      });
    });
    req.on("error", reject); req.write(JSON.stringify({ statements: [{ statement }] })); req.end();
  });
}

async function fetchNeo4j(config) {
  const [nodeRows, relRows] = await Promise.all([
    neo4jRequest(config, "MATCH (n) RETURN id(n) AS neo_id, labels(n) AS labels, properties(n) AS properties"),
    neo4jRequest(config, "MATCH (a)-[r]->(b) RETURN id(r) AS neo_id, a.id AS source_id, b.id AS target_id, type(r) AS type, properties(r) AS properties")
  ]);
  return {
    nodes: nodeRows.map((row) => ({ neo_id: row.row[0], labels: row.row[1], properties: row.row[2], id: id(row.row[2] && row.row[2].id) || `neo4j:${row.row[0]}` })),
    relationships: relRows.map((row) => ({ neo_id: row.row[0], source_id: row.row[1], target_id: row.row[2], type: row.row[3], properties: row.row[4] }))
  };
}

async function main() {
  const pluginDir = __dirname;
  const compatPath = path.join(pluginDir, "tagstudio_compat.json");
  const configPath = path.join(pluginDir, "neo4j-connection.json");
  const apply = process.argv.includes("--apply");
  const current = JSON.parse(fs.readFileSync(compatPath, "utf8"));
  const neo = await fetchNeo4j(JSON.parse(fs.readFileSync(configPath, "utf8")));
  const result = mergeCompatWithNeo4j(current, neo);
  const report = { mode: apply ? "applied" : "dry-run", neo: { nodes: neo.nodes.length, relationships: neo.relationships.length }, final: { tags: result.data.tags.length, entries: result.data.entries.length, graphNodes: result.data.full_graph.nodes.length, graphEdges: result.data.full_graph.edges.length }, stats: result.stats };
  if (apply) {
    const backup = path.join(pluginDir, `tagstudio_compat.backup_pre_safe_neo4j_merge_${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.copyFileSync(compatPath, backup);
    fs.writeFileSync(compatPath, JSON.stringify(result.data, null, 2) + "\n");
    report.backup = backup;
  }
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });

module.exports = { mergeCompatWithNeo4j, entryPathSnapshot, entryPathSnapshotUnchanged, normalizeLegacyTagFields, validate };
