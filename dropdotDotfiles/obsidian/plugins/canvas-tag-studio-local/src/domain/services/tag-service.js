function normalizeTagName(value) {
  return String(value == null ? "" : value).trim().replace(/^#+/, "").trim();
}

function isValidEntryTagName(name) {
  const normalized = normalizeTagName(name);
  if (!normalized) return { valid: false, reason: "empty" };
  if (normalized.includes(":")) return { valid: false, reason: "colon" };
  return { valid: true, name: normalized };
}

module.exports = { normalizeTagName, isValidEntryTagName };
