"use strict";

// Loaded inside Obsidian by canvas-filter-query.el through `obsidian eval'.
// Completion and query semantics come from the Canvas Tag Studio source
// modules themselves, so Emacs matches the Gallery search box.

const path = require("path");

let catalogCache = null;

function pluginModule(pluginDir, relative) {
  return require(path.join(pluginDir, "src", relative));
}

function canvasPlugin(app) {
  const plugin = app && app.plugins && app.plugins.plugins && app.plugins.plugins["canvas-filter"];
  if (!plugin || !plugin.db || !plugin.db.data) throw new Error("Canvas Tag Studio is not loaded in Obsidian");
  return plugin;
}

function completionCatalog(plugin, pluginDir, session) {
  if (catalogCache && session && catalogCache.session === session) return catalogCache.catalog;
  const completions = pluginModule(pluginDir, "ui/search/gallery-search-completions.js");
  const catalog = completions.gallerySearchCompletionCatalog(
    typeof plugin.getNamedGraphNodes === "function" ? plugin.getNamedGraphNodes() : [],
    Array.isArray(plugin.db.data.tags) ? plugin.db.data.tags : []
  );
  catalogCache = { session, catalog };
  return catalog;
}

function complete(plugin, request, catalog) {
  const completions = pluginModule(request.pluginDir, "ui/search/gallery-search-completions.js");
  const text = String(request.text || "");
  const cursor = Number.isFinite(request.cursor) ? request.cursor : text.length;
  const context = completions.analyzeGallerySearchCompletionContext(text, cursor);
  if (!context) return { ok: true, from: cursor, items: [] };
  const items = completions.gallerySearchCompletionDescriptors(
    catalog || completionCatalog(plugin, request.pluginDir, request.session), context
  ).slice(0, request.limit || 100);
  return { ok: true, from: context.from, items };
}

function applyCompletion(request) {
  const completions = pluginModule(request.pluginDir, "ui/search/gallery-search-completions.js");
  const text = String(request.text || "");
  const cursor = Number.isFinite(request.cursor) ? request.cursor : text.length;
  const context = completions.analyzeGallerySearchCompletionContext(text, cursor);
  if (!context) return { ok: true, text, cursor };
  const edit = completions.applyGallerySearchCompletion(text, context, request.descriptor || {});
  return { ok: true, text: edit.text, cursor: edit.cursor };
}

function entryFilePath(entry, vaultPaths) {
  if (!entry) return "";
  if (entry.canvas_path === vaultPaths.VAULT_FILE_SENTINEL) return vaultPaths.entryVaultFilePath(entry);
  return String(entry.properties && entry.properties.node_file || "").trim();
}

// Canvas file cards store only the card id; the file lives in the canvas JSON.
async function canvasFileCardPaths(app, entries, paths) {
  const byCanvas = new Map();
  for (const entry of entries) {
    if (String(entry.node_type || "").toLowerCase() !== "file" || !entry.canvas_path || !entry.node_id) continue;
    if (!byCanvas.has(entry.canvas_path)) byCanvas.set(entry.canvas_path, new Set());
    byCanvas.get(entry.canvas_path).add(String(entry.node_id));
  }
  for (const [canvasPath, nodeIds] of byCanvas) {
    try {
      const canvas = JSON.parse(await app.vault.adapter.read(canvasPath));
      for (const node of canvas.nodes || []) {
        if (node && node.type === "file" && node.file && nodeIds.has(String(node.id))) paths.add(String(node.file));
      }
    } catch (_error) {
      // A missing or malformed canvas only loses its own cards.
    }
  }
}

async function evaluate(app, plugin, request) {
  const queryLanguage = pluginModule(request.pluginDir, "domain/services/query-language.js");
  const vaultPaths = pluginModule(request.pluginDir, "domain/utils/entry-vault-path.js");
  const query = String(request.query || "").trim();
  if (!query) return { ok: true, entries: 0, paths: [] };
  const data = plugin.db.data;
  let entries;
  if (queryLanguage.isRawCypherQuery(query) || queryLanguage.isLegacyGallerySearchQuery(query)) {
    const routed = queryLanguage.isRawCypherQuery(query) ? "cypher:" + query : query;
    const hits = await plugin.searchEntries(null, routed, "all") || [];
    const byId = new Map((data.entries || []).filter((entry) => entry && entry.id != null)
      .map((entry) => [String(entry.id), entry]));
    entries = hits.map((hit) => hit && hit.entry_id != null && byId.get(String(hit.entry_id))).filter(Boolean);
  } else {
    entries = queryLanguage.evaluateEntryQuery(data, queryLanguage.parseQueryLanguage(query), {
      projectLabeledNodes: true,
      entryResultKey: (entry) => entryFilePath(entry, vaultPaths) || null,
      underRelationTypes: plugin.graphPathBreadcrumbRelationTypes
    });
  }
  const paths = new Set();
  for (const entry of entries) {
    const filePath = entryFilePath(entry, vaultPaths);
    if (filePath) paths.add(filePath);
  }
  await canvasFileCardPaths(app, entries, paths);
  return { ok: true, entries: entries.length, paths: Array.from(paths) };
}

async function handle(app, request) {
  try {
    const plugin = canvasPlugin(app);
    switch (request && request.op) {
      case "catalog": return { ok: true, catalog: JSON.stringify(completionCatalog(plugin, request.pluginDir, request.session)) };
      case "complete": return complete(plugin, request);
      case "apply": return applyCompletion(request);
      case "evaluate": return await evaluate(app, plugin, request);
      default: return { ok: false, error: `Unknown request: ${request && request.op}` };
    }
  } catch (error) {
    return { ok: false, error: String(error && error.message || error) };
  }
}

module.exports = { handle };

// Suggestions use the Gallery's exact implementation in a local Node process.
// Keeping this work outside Obsidian prevents a slow query evaluation from
// blocking keyboard completions on Obsidian's renderer thread.
if (require.main === module) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    try {
      const request = JSON.parse(input);
      let result;
      if (request.op === "complete") {
        const catalog = JSON.parse(require("fs").readFileSync(request.catalogFile, "utf8"));
        result = complete(null, request, catalog);
      } else if (request.op === "apply") {
        result = applyCompletion(request);
      } else {
        throw new Error(`Unsupported local operation: ${request.op}`);
      }
      process.stdout.write(JSON.stringify(result));
    } catch (error) {
      process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error) }));
    }
  });
}
