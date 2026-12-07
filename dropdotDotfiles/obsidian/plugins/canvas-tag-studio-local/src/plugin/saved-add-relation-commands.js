const { randomUUID } = require("crypto");

const clean = value => typeof value === "string" ? value.trim() : "";
const edgeLabel = value => {
  const label = clean(value).toLowerCase();
  return label === "()" || label === "(unlabeled)" ? "" : label;
};
const generated = name => /^Global: Add relation:(?:\s|$)/i.test(name);

function savedAddRelationCommandName(name, relation) {
  const requested = clean(name);
  const base = `Global: Add relation: ${edgeLabel(relation) || "()"}`;
  if (requested && !generated(requested)) return requested;
  const suffix = requested.startsWith(base) ? requested.slice(base.length) : "";
  return /^ \((?:[2-9]|[1-9][0-9]+)\)$/.test(suffix) ? `${base}${suffix}` : base;
}

function savedAddRelationCommandDisplayName(command) {
  const name = savedAddRelationCommandName(command.name, command.edgeLabel);
  return generated(name) ? name : `${name} — Add relation: ${edgeLabel(command.edgeLabel) || "()"}`;
}

function normalizeSavedAddRelationCommands(values, createId = randomUUID) {
  if (!Array.isArray(values)) return [];
  const result = [], ids = new Set(), names = new Set();
  for (const value of values) {
    // Empty string is a valid, fixed () relation; a missing field is invalid.
    if (!value || typeof value.edgeLabel !== "string") continue;
    const id = clean(value.id) || createId();
    if (ids.has(id)) continue;
    const relation = edgeLabel(value.edgeLabel);
    let name = savedAddRelationCommandName(value.name, relation);
    if (generated(name) && names.has(name.toLocaleLowerCase())) {
      const base = savedAddRelationCommandName(null, relation);
      let suffix = 2;
      while (names.has(`${base} (${suffix})`.toLocaleLowerCase())) suffix++;
      name = `${base} (${suffix})`;
    }
    result.push({ id, name, edgeLabel: relation });
    ids.add(id);names.add(name.toLocaleLowerCase());
  }
  return result;
}

function createSavedAddRelationCommandDefinition(relation, definitions, options = {}) {
  if (typeof relation !== "string") return null;
  const id = clean(options.id) || randomUUID();
  const rows = normalizeSavedAddRelationCommands([
    ...(definitions || []).filter(row => row.id !== id),
    { id, name: options.name, edgeLabel: relation }
  ]);
  return rows.find(row => row.id === id);
}

function syncSavedAddRelationCommands(plugin, previousIds) {
  for (const localId of previousIds || []) {
    plugin.app.commands.removeCommand?.(`${plugin.manifest.id}:${localId}`);
  }
  const next = new Set();
  plugin.savedAddRelationCommands = normalizeSavedAddRelationCommands(plugin.savedAddRelationCommands);
  for (const definition of plugin.savedAddRelationCommands) {
    const id = `saved-add-relation-${definition.id}`;
    next.add(id);
    plugin.addCommand({ id, name: savedAddRelationCommandDisplayName(definition),
      callback: () => plugin.runSavedAddRelationCommand(definition.id) });
  }
  return next;
}

module.exports = { savedAddRelationCommandName, savedAddRelationCommandDisplayName,
  normalizeSavedAddRelationCommands, createSavedAddRelationCommandDefinition, syncSavedAddRelationCommands };
