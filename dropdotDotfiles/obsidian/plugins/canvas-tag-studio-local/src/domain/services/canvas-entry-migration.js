const { VAULT_FILE_SENTINEL } = require("../utils/entry-vault-path.js");

const CARD_TYPES = new Set(["text", "group", "file", "link"]);
const bindingKey = (path, id) => JSON.stringify([path, id]);

function isLegacyPath(path) {
  return !path || path === VAULT_FILE_SENTINEL;
}

function planCanvasEntryMigration(entries, canvases, hasVaultPath) {
  const cardsById = new Map();
  for (const { path, nodes } of canvases) {
    for (const node of nodes) {
      if (!cardsById.has(node.id)) cardsById.set(node.id, []);
      cardsById.get(node.id).push({ path, type: node.type });
    }
  }
  const occupied = new Set(entries.filter(entry => !isLegacyPath(entry.canvas_path))
    .map(entry => bindingKey(entry.canvas_path, String(entry.node_id))));
  const proposals = new Map(), unresolved = [];

  for (const entry of entries) {
    const type = String(entry.node_type || entry.properties?.node_type || "").toLowerCase();
    const nodeId = String(entry.node_id ?? "");
    if (!isLegacyPath(entry.canvas_path) || !CARD_TYPES.has(type) || !nodeId) continue;
    const hint = entry.properties?.canvas_path;
    const hintedCanvas = typeof hint === "string" && /\.canvas$/i.test(hint) ? hint : null;
    const candidates = cardsById.get(nodeId) || [];
    const matching = candidates.filter(card => card.type === type && (!hintedCanvas || card.path === hintedCanvas));
    const vaultPath = hasVaultPath(nodeId);
    if (type === "file" && !candidates.length && !hintedCanvas && !entry.properties?.__tagstudio_canvas_entry
      && (vaultPath || !/^[\da-f]{16}$/i.test(nodeId))) continue;

    const record = { id: String(entry.id), nodeId, from: entry.canvas_path, candidates, hintedCanvas };
    let reason;
    if (vaultPath) reason = "standalone-path-conflict";
    else if (!candidates.length) reason = "missing-card";
    else if (!matching.length) reason = "conflicting-card-details";
    else if (matching.length > 1) reason = "multiple-cards";
    else if (occupied.has(bindingKey(matching[0].path, nodeId))) reason = "existing-entry";
    if (reason) {
      unresolved.push({ ...record, reason });
      continue;
    }

    const to = matching[0].path;
    const key = bindingKey(to, nodeId);
    if (!proposals.has(key)) proposals.set(key, []);
    proposals.get(key).push({ ...record, to });
  }

  const moves = [];
  for (const claims of proposals.values()) {
    if (claims.length === 1) moves.push(claims[0]);
    else for (const claim of claims) unresolved.push({ ...claim, reason: "multiple-entries" });
  }
  return { moves, unresolved };
}

function migrateCanvasEntryPaths(data, moves) {
  const changes = new Map(moves.map(move => [move.id, move]));
  const entries = data.entries.map(entry => {
    const move = changes.get(String(entry.id));
    if (!move) return entry;
    if (entry.canvas_path !== move.from || String(entry.node_id) !== move.nodeId) {
      throw new Error("A Canvas Entry binding changed. Run the migration again.");
    }
    changes.delete(move.id);
    return { ...entry, canvas_path: move.to };
  });
  if (changes.size) throw new Error("A Canvas Entry was removed. Run the migration again.");
  return { ...data, entries };
}

module.exports = { planCanvasEntryMigration, migrateCanvasEntryPaths };
