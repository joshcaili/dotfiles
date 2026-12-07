const crypto = require("crypto");

function newSavedAddTagCommandId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `saved-add-tag-${Date.now()}-${crypto.randomBytes(8).toString("hex")}`;
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function savedAddTagCommandLocalId(id) {
  return `saved-add-tag-${String(id)}`;
}

function savedAddTagCommandName(name, tagName) {
  const requested = cleanText(name);
  const base = `Global: Add ${cleanText(tagName)}`;
  if (requested && !/^Global: Add(?:\s|$)/i.test(requested)) return requested;
  // Generated names always describe the target. Retain a duplicate suffix
  // only when it already belongs to this target (including tags named "X (2)").
  const suffix = requested.startsWith(base) ? requested.slice(base.length) : "";
  return /^ \((?:[2-9]|[1-9][0-9]+)\)$/.test(suffix) ? `${base}${suffix}` : base;
}

function savedAddTagCommandDisplayName(definition) {
  const name = savedAddTagCommandName(definition.name, definition.tagName);
  return /^Global: Add(?:\s|$)/i.test(name) ? name : `${name} — Add tag: ${cleanText(definition.tagName)}`;
}

function normalizeSavedAddTagCommand(value, createId = newSavedAddTagCommandId) {
  if (!value || typeof value !== "object") return null;
  const tagName = cleanText(value.tagName);
  if (!tagName) return null;
  const id = cleanText(value.id) || createId();
  const name = savedAddTagCommandName(value.name, tagName);
  return {
    id,
    name,
    tagName,
    presetName: cleanText(value.presetName) || null,
    forceNewInstance: value.forceNewInstance === true,
    edgeLabel: cleanText(value.edgeLabel)
  };
}

function normalizeSavedAddTagCommands(values, createId = newSavedAddTagCommandId) {
  if (!Array.isArray(values)) return [];
  const seenIds = new Set();
  const result = [];
  for (const value of values) {
    const definition = normalizeSavedAddTagCommand(value, createId);
    if (!definition || seenIds.has(definition.id)) continue;
    if (/^Global: Add(?:\s|$)/i.test(definition.name)
      && result.some(item => item.name.toLocaleLowerCase() === definition.name.toLocaleLowerCase())) {
      definition.name = nextSavedAddTagCommandName(definition.tagName, result);
    }
    seenIds.add(definition.id);
    result.push(definition);
  }
  return result;
}

function nextSavedAddTagCommandName(tagName, definitions, excludeId = null) {
  const base = `Global: Add ${cleanText(tagName) || "tag"}`;
  const existingNames = new Set((definitions || [])
    .filter((definition) => definition && definition.id !== excludeId)
    .map((definition) => cleanText(definition.name).toLocaleLowerCase())
  );
  if (!existingNames.has(base.toLocaleLowerCase())) return base;
  let suffix = 2;
  while (existingNames.has(`${base} (${suffix})`.toLocaleLowerCase())) suffix += 1;
  return `${base} (${suffix})`;
}

function createSavedAddTagCommandDefinition(selection, definitions, options = {}) {
  const tagName = cleanText(selection && selection.tagName);
  if (!tagName) return null;
  const id = cleanText(options.id) || (options.createId || newSavedAddTagCommandId)();
  let name = savedAddTagCommandName(options.name, tagName);
  if (/^Global: Add(?:\s|$)/i.test(name) && (definitions || []).some(definition => definition.id !== id
    && definition.id !== options.excludeId && cleanText(definition.name).toLocaleLowerCase() === name.toLocaleLowerCase())) {
    name = nextSavedAddTagCommandName(tagName, definitions, options.excludeId || id);
  }
  return {
    id,
    name,
    tagName,
    presetName: cleanText(selection && selection.presetName) || null,
    forceNewInstance: !!(selection && selection.forceNewInstance),
    edgeLabel: cleanText(selection && selection.edgeLabel)
  };
}

function syncSavedAddTagCommands(plugin, previousIds) {
  const prior = previousIds instanceof Set ? previousIds : new Set(previousIds || []);
  const removeCommand = plugin && plugin.app && plugin.app.commands && plugin.app.commands.removeCommand;
  if (typeof removeCommand === "function") {
    for (const localId of prior) {
      removeCommand.call(plugin.app.commands, `${plugin.manifest.id}:${localId}`);
    }
  }
  const next = new Set();
  plugin.savedAddTagCommands = normalizeSavedAddTagCommands(plugin.savedAddTagCommands);
  for (const definition of plugin.savedAddTagCommands || []) {
    const localId = savedAddTagCommandLocalId(definition.id);
    next.add(localId);
    plugin.addCommand({
      id: localId,
      name: savedAddTagCommandDisplayName(definition),
      checkCallback: checking => require("./commands/tag-add-command-context.js").checkTagAddCommand(
        plugin, checking, targets => { void plugin.runSavedAddTagCommand(definition.id, targets); })
    });
  }
  return next;
}

module.exports = {
  newSavedAddTagCommandId,
  savedAddTagCommandLocalId,
  savedAddTagCommandName,
  savedAddTagCommandDisplayName,
  normalizeSavedAddTagCommand,
  normalizeSavedAddTagCommands,
  nextSavedAddTagCommandName,
  createSavedAddTagCommandDefinition,
  syncSavedAddTagCommands
};
