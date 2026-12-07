// Graph interaction labels differ from persisted relationship identifiers.
const crypto = require("crypto");
const { TAGSTUDIO_DEFAULT_ISA_LABEL } = require("../domain/constants.js");

function tagStudioNewGraphId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return crypto.randomBytes(16).toString("hex");
}

function tagStudioNormalizeRelType(raw, options = {}) {
  const allowEmpty = !!options.allowEmpty;
  if (raw == null) return allowEmpty ? "" : "()";
  let value = String(raw).trim().toLowerCase();
  if (value === "()" || value === "(unlabeled)") return "()";
  if (!value) return allowEmpty ? "" : "()";
  return value;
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

function tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) {
  const raw = String(rawLabel == null ? "" : rawLabel).trim();
  return !raw || raw === "()" || raw.toLowerCase() === "(unlabeled)"
    ? ""
    : tagStudioNormalizeRelType(raw, { allowEmpty: true });
}

function tagStudioFormatGlobalTagAddEdgeLabel(rawLabel) {
  return tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) || "()";
}

function tagStudioNormalizeGlobalTagAddEdgeReturnMode(value) {
  return value === "automatic" ? "automatic" : "manual";
}

module.exports = { tagStudioNewGraphId, tagStudioNormalizeRelType, tagStudioEffectiveGraphRelationLabel, tagStudioNormalizeTagEntryLabel, tagStudioNormalizeGlobalTagAddEdgeLabel, tagStudioFormatGlobalTagAddEdgeLabel, tagStudioNormalizeGlobalTagAddEdgeReturnMode };
