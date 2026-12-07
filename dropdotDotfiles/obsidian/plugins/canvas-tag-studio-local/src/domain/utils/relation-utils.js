import { TAGSTUDIO_DEFAULT_REL_TYPE, TAGSTUDIO_DEFAULT_ISA_LABEL } from '../constants.js';

export function tagStudioNormalizeRelType(raw, opts) {
  const allowEmpty = !!(opts && opts.allowEmpty);
  if (raw == null) {
    return TAGSTUDIO_DEFAULT_REL_TYPE;
  }
  let s = String(raw).trim().toLowerCase();
  if (s === "()" || s === "(unlabeled)") return TAGSTUDIO_DEFAULT_REL_TYPE;
  if (!s) {
    return allowEmpty ? "" : TAGSTUDIO_DEFAULT_REL_TYPE;
  }
  s = s.replace(/[\s\-]+/g, "_").replace(/[^a-z0-9_]/g, "");
  return s || (allowEmpty ? "" : TAGSTUDIO_DEFAULT_REL_TYPE);
}

export function tagStudioNormalizeIsaLabel(raw) {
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

export function tagStudioNormalizeSharedTagRelationLabels(value) {
  if (!Array.isArray(value)) return [TAGSTUDIO_DEFAULT_ISA_LABEL];
  return Array.from(new Set(value
    .map((label) => String(label == null ? "" : label).trim())
    .filter(Boolean)
    .map((label) => tagStudioNormalizeRelType(label))))
    .sort((a, b) => a.localeCompare(b));
}

export function tagStudioParseGraphRelationLabels(value) {
  // Relation labels are display text. Unlike relationship type identifiers,
  // their capitalization is intentional and must survive the settings round
  // trip. Identity is case-insensitive so an older `hasinstance` edge still
  // matches a configured `HasInstance` label.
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

export function tagStudioFormatGraphRelationLabels(value) {
  return tagStudioParseGraphRelationLabels(value).join(", ");
}

export function tagStudioEffectiveGraphRelationLabel(rawLabel, isHierarchy) {
  if (rawLabel == null) return isHierarchy ? TAGSTUDIO_DEFAULT_ISA_LABEL : "()";
  return tagStudioNormalizeRelType(rawLabel, { allowEmpty: true }) || "()";
}

export function tagStudioNormalizeTagEntryLabel(rawLabel) {
  const label = String(rawLabel == null ? "" : rawLabel).trim();
  const lower = label.toLowerCase();
  return !label || lower === "tagged" || lower === "(unlabeled)" || lower === "()" ? "()" : label;
}

// Global add stores the selected Entry -> Tag membership label separately from
// graph relation labels. An empty value is the canonical in-memory form of the
// existing unlabeled `()` membership edge.
export function tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) {
  const raw = String(rawLabel == null ? "" : rawLabel).trim();
  if (!raw || raw === "()" || raw.toLowerCase() === "(unlabeled)") {
    return "";
  }
  return tagStudioNormalizeRelType(raw, { allowEmpty: true });
}

export function tagStudioFormatGlobalTagAddEdgeLabel(rawLabel) {
  return tagStudioNormalizeGlobalTagAddEdgeLabel(rawLabel) || "()";
}

export function tagStudioSameEntryId(a, b) {
  if (a == null || b == null) return false;
  const aText = String(a).trim();
  const bText = String(b).trim();
  if (!aText || !bText) return false;
  const aNumber = Number(aText);
  const bNumber = Number(bText);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber === bNumber;
  return aText === bText;
}
