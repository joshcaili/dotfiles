const { randomUUID } = require("crypto");
const { presetTagKey } = require("./preset-tag-duplicate-service.js");

/** The same name/preset/instance identity policy used by Global Add Tag. */
function resolveTagSelectionIdentity(tags, name, options = {}, newId = randomUUID) {
  name = String(name || "").trim();
  if (!name) return null;
  const preset = String(options.preset ?? "").trim();
  const existing = preset
    ? (tags || []).find(tag => presetTagKey(tag) === presetTagKey({ name, preset }))
    : options.forceNewInstance ? null
      : (tags || []).find(tag => String(tag.name || "").toLowerCase() === name.toLowerCase());
  return { id: existing ? existing.id : newId(), existing: existing || null, name, preset };
}

module.exports = { resolveTagSelectionIdentity };
