/** Domain rules for identifying a tag family from its shared relations. */
function normalizeFamilyIdentityRules(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const result = {};
  for (const rawLabel of Object.keys(source).sort((a, b) => a.localeCompare(b))) {
    const label = String(rawLabel || "").trim();
    if (!label) continue;
    const rawKeys = Array.isArray(source[rawLabel]) ? source[rawLabel] : [source[rawLabel]];
    const keys = Array.from(new Set(rawKeys.map((key) => String(key == null ? "" : key).trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b));
    if (keys.length) result[label] = keys;
  }
  return result;
}

function parseFamilyIdentityRules(text) {
  const rules = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const label = trimmed.slice(0, colon).trim();
    const keys = trimmed.slice(colon + 1).split(",").map((key) => key.trim()).filter(Boolean);
    if (label && keys.length) rules[label] = keys;
  }
  return normalizeFamilyIdentityRules(rules);
}

function formatFamilyIdentityRules(rules) {
  return Object.entries(normalizeFamilyIdentityRules(rules))
    .map(([label, keys]) => `${label}: ${keys.join(", ")}`)
    .join("\n");
}

module.exports = { normalizeFamilyIdentityRules, parseFamilyIdentityRules, formatFamilyIdentityRules };
