// Display/configuration relation policy. Storage identifiers use utils/relation-utils.js.
const { TAGSTUDIO_DEFAULT_REL_TYPE, TAGSTUDIO_DEFAULT_ISA_LABEL } = require("./constants.js");

function tagStudioNormalizeRelType(raw, opts) {
  const allowEmpty = !!(opts && opts.allowEmpty);
  if (raw == null) {
    return TAGSTUDIO_DEFAULT_REL_TYPE;
  }
  let s = String(raw).trim().toLowerCase();
  if (s === "()" || s === "(unlabeled)") return TAGSTUDIO_DEFAULT_REL_TYPE;
  if (!s) {
    return allowEmpty ? "" : TAGSTUDIO_DEFAULT_REL_TYPE;
  }
  return s;
}

function tagStudioNormalizeIsaLabel(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) {
    return TAGSTUDIO_DEFAULT_ISA_LABEL;
  }
  const lower = s.toLowerCase().replace(/[\s\-]+/g, "_");
  if (lower === "(unlabeled)") {
    return TAGSTUDIO_DEFAULT_REL_TYPE;
  }
  if (lower === "is_a" || lower === "isa" || lower === "is_an" || lower === "is") {
    return TAGSTUDIO_DEFAULT_ISA_LABEL;
  }
  return s;
}

function tagStudioNormalizeSharedTagRelationLabels(value) {
  if (!Array.isArray(value)) return [TAGSTUDIO_DEFAULT_ISA_LABEL];
  return Array.from(new Set(value
    .map((label) => String(label == null ? "" : label).trim())
    .filter(Boolean)
    .map((label) => tagStudioNormalizeRelType(label))))
    .sort((a, b) => a.localeCompare(b));
}

function tagStudioParseGraphRelationLabels(value) {
  const values = Array.isArray(value) ? value : String(value == null ? "" : value).split(",");
  const labelsByIdentity = new Map();
  for (const value of values) {
    const label = String(value == null ? "" : value).trim();
    if (!label) continue;
    const normalized = label.toLowerCase() === "(unlabeled)" ? "()" : label;
    const identity = normalized.toLocaleLowerCase();
    if (!labelsByIdentity.has(identity)) labelsByIdentity.set(identity, normalized);
  }
  return Array.from(labelsByIdentity.values()).sort((a, b) => a.localeCompare(b));
}

function tagStudioFormatGraphRelationLabels(value) {
  return tagStudioParseGraphRelationLabels(value).join(", ");
}

function tagStudioEffectiveGraphRelationLabel(rawLabel, isHierarchy) {
  if (rawLabel == null) return isHierarchy ? TAGSTUDIO_DEFAULT_ISA_LABEL : "()";
  return tagStudioNormalizeRelType(rawLabel, { allowEmpty: true }) || "()";
}

function tagStudioNormalizeTagEntryLabel(rawLabel) {
  const label = String(rawLabel == null ? "" : rawLabel).trim();
  const lower = label.toLowerCase();
  return !label || lower === "tagged" || lower === "(unlabeled)" || lower === "()" ? "()" : label;
}

// Global add stores the selected Entry -> Tag membership label separately from
// graph relation labels. An empty value is the canonical in-memory form of the
// existing unlabeled `()` membership edge.
function tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) {
  const raw = String(rawLabel == null ? "" : rawLabel).trim();
  if (!raw || raw === "()" || raw.toLowerCase() === "(unlabeled)") {
    return "";
  }
  return tagStudioNormalizeRelType(raw, { allowEmpty: true });
}

function tagStudioFormatGlobalTagAddEdgeLabel(rawLabel) {
  return tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) || "()";
}

function tagStudioNormalizeGlobalTagAddEdgeReturnMode(value) {
  return value === "automatic" ? "automatic" : "manual";
}

module.exports = { tagStudioNormalizeRelType, tagStudioNormalizeIsaLabel, tagStudioNormalizeSharedTagRelationLabels, tagStudioParseGraphRelationLabels, tagStudioFormatGraphRelationLabels, tagStudioEffectiveGraphRelationLabel, tagStudioNormalizeTagEntryLabel, tagStudioNormalizeGlobalTagAddEdgeLabel, tagStudioFormatGlobalTagAddEdgeLabel, tagStudioNormalizeGlobalTagAddEdgeReturnMode };
