"use strict";

const { scanQueryLanguage } = require("../../domain/services/query-language.js");
const { isGalleryNodeSearchPayload } = require("../../domain/services/gallery/gallery-node-search.js");

const QUERY_TOKEN_BOUNDARY_RE = /[\s"'=<>:{},()]/;
const RESERVED_QUERY_WORDS = new Set(["and", "or", "not"]);
const INTERNAL_PROPERTY_KEYS = new Set(["<id>", "_id", "id", "__preset", "__tagstudio_full_labels"]);

function cleanText(value) {
  return String(value == null ? "" : value).trim();
}

function normalizedLabels(node) {
  const labels = Array.isArray(node && node.labels)
    ? node.labels.map(cleanText).filter(Boolean)
    : [];
  const fallback = cleanText(node && node.structuralLabel)
    || (String(node && node.entityType || "").toLowerCase() === "tag" ? "Tag" : "Graph");
  return Array.from(new Set(labels.length ? labels : [fallback]));
}

function scalarPropertyValues(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) scalarPropertyValues(item, output);
  } else if (value != null && typeof value !== "object") {
    output.push(value);
  }
  return output;
}

function firstPresentPreset(tag, properties) {
  const tagProperties = tag && tag.properties && typeof tag.properties === "object" ? tag.properties : {};
  for (const value of [tag && tag.preset, tagProperties.preset, tagProperties.__preset, properties.preset, properties.__preset]) {
    if (value != null && cleanText(value)) return value;
  }
  return null;
}

function normalizedCompletionProperties(node, rawTag) {
  const source = node && node.properties && typeof node.properties === "object" ? node.properties : {};
  const properties = {};
  for (const [key, value] of Object.entries(source)) {
    if (INTERNAL_PROPERTY_KEYS.has(String(key).toLocaleLowerCase())) continue;
    if (!scalarPropertyValues(value).length) continue;
    properties[key] = value;
  }
  properties.name = cleanText(node && node.name);
  const preset = firstPresentPreset(rawTag, source);
  if (preset != null) properties.preset = preset;
  return properties;
}

/**
 * Build a live, query-oriented projection of every named non-Entry node.
 * Canonical tags also match the virtual `Tag` label, and legacy preset storage
 * is exposed as the single public query key `preset`.
 */
function gallerySearchCompletionCatalog(namedNodes, rawTags = []) {
  const tagsById = new Map((Array.isArray(rawTags) ? rawTags : [])
    .filter((tag) => tag && tag.id != null)
    .map((tag) => [String(tag.id), tag]));
  const nodes = [];
  const seen = new Set();

  for (const node of Array.isArray(namedNodes) ? namedNodes : []) {
    if (!node) continue;
    const entityType = String(node.entityType || "").toLowerCase();
    const labels = normalizedLabels(node);
    if (entityType === "entry" || labels.some((label) => label.toLocaleLowerCase() === "entry")) continue;
    if (!["tag", "graph"].includes(entityType)) continue;

    const name = cleanText(node.name);
    if (!name) continue;
    if (entityType === "graph") {
      const properties = node.properties && typeof node.properties === "object" ? node.properties : null;
      if (!properties || !Object.prototype.hasOwnProperty.call(properties, "name")) continue;
    }

    const matchLabels = entityType === "tag"
      ? Array.from(new Set([...labels, "Tag"]))
      : labels.slice();
    const primaryLabel = labels[0] || (entityType === "tag" ? "Tag" : "Graph");
    const rawId = node.rawId == null ? "" : String(node.rawId);
    const rawTag = entityType === "tag" ? tagsById.get(rawId) : null;
    const properties = normalizedCompletionProperties(node, rawTag);
    const identity = rawId
      ? `${entityType}\u0001${rawId}`
      : `${name.toLocaleLowerCase()}\u0001${labels.map((label) => label.toLocaleLowerCase()).sort().join("\u0000")}\u0001${entityType}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    nodes.push({ name, labels, matchLabels, primaryLabel, entityType, properties });
  }

  nodes.sort((left, right) => {
    const byName = left.name.localeCompare(right.name);
    return byName || left.labels.join("\u0000").localeCompare(right.labels.join("\u0000"));
  });
  return { nodes };
}

function clampPosition(value, length) {
  const numeric = Number.isFinite(value) ? value : length;
  return Math.max(0, Math.min(numeric, length));
}

function openQuoteAt(text, position) {
  let quote = null;
  let quoteStart = -1;
  let escaped = false;
  for (let index = 0; index < position; index++) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
        quoteStart = -1;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      quoteStart = index;
    }
  }
  return quote ? { quote, quoteStart } : null;
}

function closingQuoteAt(text, start, quote) {
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === quote) return index;
  }
  return text.length;
}

function gallerySearchCompletionToken(documentText, cursor) {
  const text = String(documentText == null ? "" : documentText);
  const position = clampPosition(cursor, text.length);
  const quoted = openQuoteAt(text, position);
  if (quoted) {
    const from = quoted.quoteStart + 1;
    const to = closingQuoteAt(text, from, quoted.quote);
    return { from, to, query: text.slice(from, position).replace(/\\(.)/g, "$1"), quote: quoted.quote, quoteStart: quoted.quoteStart };
  }
  let from = position;
  while (from > 0 && !QUERY_TOKEN_BOUNDARY_RE.test(text[from - 1])) from--;
  let to = position;
  while (to < text.length && !QUERY_TOKEN_BOUNDARY_RE.test(text[to])) to++;
  return { from, to, query: text.slice(from, position), quote: null, quoteStart: -1 };
}

function scanStructure(text, position) {
  const braceStack = [];
  let quote = null;
  let escaped = false;
  let lastComma = -1;
  for (let index = 0; index < position; index++) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{") {
      braceStack.push(index);
      lastComma = -1;
    } else if (char === "}") {
      braceStack.pop();
      lastComma = -1;
    } else if (char === "," && braceStack.length) {
      lastComma = index;
    }
  }
  return { braceStart: braceStack.length ? braceStack[braceStack.length - 1] : -1, lastComma };
}

function unquoteQueryAtom(value) {
  const text = cleanText(value);
  if (text.length >= 2 && ((text[0] === '"' && text.at(-1) === '"') || (text[0] === "'" && text.at(-1) === "'"))) {
    return text.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return text;
}

function labelBeforeBrace(text, braceStart) {
  // Lex the prefix, without parsing the unfinished pattern. Relationship
  // expressions end in DASH/ARROW tokens, whereas labels end in WORD/STRING.
  // This also handles adjacent labels and quoted labels containing punctuation.
  try {
    const tokens = scanQueryLanguage(text.slice(0, braceStart));
    const last = tokens[tokens.length - 2]; // skip EOF
    return last && ["WORD", "STRING"].includes(last.type) ? String(last.value) : null;
  } catch (_) {
    return null;
  }
}

function operatorAndPropertyBefore(text, boundary, minimum) {
  let end = boundary;
  while (end > minimum && /\s/.test(text[end - 1])) end--;
  const quoteStart = end > minimum && (text[end - 1] === '"' || text[end - 1] === "'") ? end - 1 : -1;
  const operatorEnd = quoteStart >= 0 ? quoteStart : end;
  let operatorStart = operatorEnd;
  const pair = text.slice(Math.max(minimum, operatorEnd - 2), operatorEnd);
  if (pair === "<=" || pair === ">=") operatorStart = operatorEnd - 2;
  else if (/[:=<>]/.test(text[operatorEnd - 1] || "")) operatorStart = operatorEnd - 1;
  else return null;

  let keyEnd = operatorStart;
  while (keyEnd > minimum && /\s/.test(text[keyEnd - 1])) keyEnd--;
  let keyStart = keyEnd;
  if (keyEnd > minimum && (text[keyEnd - 1] === '"' || text[keyEnd - 1] === "'")) {
    const quote = text[keyEnd - 1];
    keyStart = keyEnd - 2;
    while (keyStart >= minimum) {
      if (text[keyStart] === quote && text[keyStart - 1] !== "\\") break;
      keyStart--;
    }
  } else {
    while (keyStart > minimum && !/[\s{}(),]/.test(text[keyStart - 1])) keyStart--;
  }
  const property = unquoteQueryAtom(text.slice(keyStart, keyEnd));
  return property ? { property, operator: text.slice(operatorStart, operatorEnd) } : null;
}

/** Determine which query-language symbol the cursor is completing. */
function analyzeGallerySearchCompletionContext(documentText, cursor) {
  const text = String(documentText == null ? "" : documentText);
  const position = clampPosition(cursor, text.length);
  if (isGalleryNodeSearchPayload(text, position)) return null;
  const token = gallerySearchCompletionToken(text, position);
  const structure = scanStructure(text, position);

  if (structure.braceStart >= 0) {
    const segmentStart = Math.max(structure.braceStart, structure.lastComma) + 1;
    const valueBoundary = token.quote ? token.quoteStart : token.from;
    const valueContext = operatorAndPropertyBefore(text, valueBoundary, segmentStart);
    if (valueContext) return { kind: "value", label: labelBeforeBrace(text, structure.braceStart), ...valueContext, ...token };
    const from = Math.max(segmentStart, token.from);
    return { kind: "property", label: labelBeforeBrace(text, structure.braceStart), from, to: token.to, query: text.slice(from, position), quote: token.quote };
  }

  const colonPosition = (token.quote ? token.quoteStart : token.from) - 1;
  if (colonPosition >= 0 && text[colonPosition] === ":"
    && (colonPosition === 0 || /[\s(]/.test(text[colonPosition - 1]))) {
    return { kind: "label", from: token.from, to: token.to, query: token.query, quote: token.quote };
  }

  const valueBoundary = token.quote ? token.quoteStart : token.from;
  const valueContext = operatorAndPropertyBefore(text, valueBoundary, 0);
  if (valueContext) return { kind: "value", label: null, ...valueContext, ...token };
  if (!token.query) return null;
  return { kind: "bare-name", ...token };
}

function escapeQuotedValue(value, quote) {
  const escapedSlash = String(value).replace(/\\/g, "\\\\");
  return quote === "'" ? escapedSlash.replace(/'/g, "\\'") : escapedSlash.replace(/"/g, '\\"');
}

function isBareQueryValueSafe(value) {
  const text = cleanText(value);
  if (!text || QUERY_TOKEN_BOUNDARY_RE.test(text) || /[-.]/.test(text)) return false;
  if (RESERVED_QUERY_WORDS.has(text.toLocaleLowerCase())) return false;
  if (/^\d/.test(text)) return false;
  return true;
}

function formatGallerySearchCompletionValue(value, quote = null, valueType = "string") {
  if (quote) return escapeQuotedValue(String(value), quote);
  if (valueType === "number" || valueType === "boolean") return String(value);
  const text = cleanText(value);
  return isBareQueryValueSafe(text) ? text : `"${escapeQuotedValue(text, '"')}"`;
}

function nodesForLabel(catalog, label) {
  const nodes = catalog && Array.isArray(catalog.nodes) ? catalog.nodes : [];
  if (!label) return nodes;
  const wanted = String(label).toLocaleLowerCase();
  return nodes.filter((node) => node.matchLabels.some((candidate) => candidate.toLocaleLowerCase() === wanted));
}

function propertyValue(node, property) {
  const wanted = String(property || "").toLocaleLowerCase();
  const key = Object.keys(node.properties || {}).find((candidate) => candidate.toLocaleLowerCase() === wanted);
  return key == null ? [] : scalarPropertyValues(node.properties[key]);
}

function uniqueDescriptors(descriptors, keyFor) {
  const seen = new Set();
  return descriptors.filter((descriptor) => {
    const key = keyFor(descriptor).toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fallbackFuzzySearch(query) {
  const wanted = String(query || "").toLocaleLowerCase();
  return (candidate) => {
    const text = String(candidate || "").toLocaleLowerCase();
    const direct = text.indexOf(wanted);
    if (direct >= 0) return { score: 10000 - direct * 10 - text.length };
    let at = 0;
    let gap = 0;
    for (const char of wanted) {
      const found = text.indexOf(char, at);
      if (found < 0) return null;
      gap += found - at;
      at = found + 1;
    }
    return { score: 1000 - gap * 10 - text.length };
  };
}

function rankGallerySearchCompletionCandidates(candidates, query, fuzzySearchFactory = fallbackFuzzySearch) {
  const source = Array.isArray(candidates) ? candidates : [];
  if (!query) return source.slice().sort((left, right) => String(left.matchText || left.label).localeCompare(String(right.matchText || right.label)));
  const search = fuzzySearchFactory(String(query));
  return source.map((candidate) => ({ candidate, match: search(candidate.matchText || candidate.label) }))
    .filter((row) => !!row.match)
    .sort((left, right) => {
      const byScore = Number(right.match.score || 0) - Number(left.match.score || 0);
      return byScore || String(left.candidate.matchText || left.candidate.label).localeCompare(String(right.candidate.matchText || right.candidate.label));
    })
    .map((row) => row.candidate);
}

function gallerySearchCompletionDescriptors(catalog, context, fuzzySearchFactory = fallbackFuzzySearch) {
  if (!context) return [];
  const scopedNodes = nodesForLabel(catalog, context.label);
  let descriptors = [];

  if (context.kind === "label") {
    for (const node of catalog && catalog.nodes || []) {
      for (const label of node.matchLabels) {
        const formatted = formatGallerySearchCompletionValue(label);
        descriptors.push({ kind: "label", label: `:${label}`, matchText: label, detail: "Label", insert: `${formatted}{}`, cursorOffset: formatted.length + 1, chain: true });
      }
    }
    descriptors = uniqueDescriptors(descriptors, (item) => item.matchText);
  } else if (context.kind === "property") {
    for (const node of scopedNodes) {
      for (const key of Object.keys(node.properties || {})) {
        descriptors.push({ kind: "property", label: `${key}:`, matchText: key, detail: "Property", insert: `${formatGallerySearchCompletionValue(key)}:`, chain: true });
      }
    }
    descriptors = uniqueDescriptors(descriptors, (item) => item.matchText);
  } else if (context.kind === "value") {
    for (const node of scopedNodes) {
      for (const value of propertyValue(node, context.property)) {
        const display = String(value);
        descriptors.push({ kind: "value", label: display, matchText: display, detail: node.labels.join(" · "), insert: formatGallerySearchCompletionValue(value, context.quote, typeof value), chain: false });
      }
    }
    const keepLabelIdentity = String(context.property || "").toLocaleLowerCase() === "name";
    descriptors = uniqueDescriptors(descriptors, (item) => keepLabelIdentity
      ? `${item.matchText}\u0001${item.detail}`
      : item.matchText);
  } else if (context.kind === "bare-name") {
    for (const node of scopedNodes) {
      const formattedLabel = formatGallerySearchCompletionValue(node.primaryLabel);
      const formattedName = formatGallerySearchCompletionValue(node.name);
      descriptors.push({ kind: "bare-name", label: node.name, matchText: node.name, detail: node.labels.join(" · "), insert: `:${formattedLabel}{name:${formattedName}}`, chain: false });
    }
    descriptors = uniqueDescriptors(descriptors, (item) => `${item.matchText}\u0001${item.detail}`);
  }

  return rankGallerySearchCompletionCandidates(descriptors, context.query, fuzzySearchFactory);
}

function applyGallerySearchCompletion(documentText, context, descriptor) {
  const text = String(documentText == null ? "" : documentText);
  let insert = String(descriptor && descriptor.insert || "");
  let from = context.from;
  let to = context.to;
  let cursorOffset = descriptor.cursorOffset;
  // Identifiers and whole expressions replace their quote delimiters as well.
  // Value completion instead preserves the surrounding string.
  if (context.quote && descriptor.kind !== "value") {
    from--;
    if (text[to] === context.quote) to++;
  }
  const suffix = text.slice(to);
  if (descriptor.kind === "label" && /^\s*\{/.test(suffix)) {
    insert = insert.slice(0, -2);
    cursorOffset = insert.length + suffix.indexOf("{") + 1;
  } else if (descriptor.kind === "property" && /^\s*[:=<>]/.test(suffix)) {
    insert = insert.slice(0, -1);
    const operator = suffix.match(/^\s*(?:<=|>=|[:=<>])\s*/)[0];
    cursorOffset = insert.length + operator.length;
  } else if (descriptor.kind === "value" && context.quote && text[to] !== context.quote) {
    insert += context.quote;
  }
  // A manually typed opening brace needs the same closing scaffold that label
  // completion supplies. Keep the cursor inside it for the next value.
  if (["property", "value"].includes(descriptor.kind) && to === text.length
    && scanStructure(text, from).braceStart >= 0
    && scanStructure(text, text.length).braceStart >= 0) {
    if (!Number.isFinite(cursorOffset)) cursorOffset = insert.length;
    insert += "}";
  }
  const nextText = text.slice(0, from) + insert + text.slice(to);
  const cursor = from + (Number.isFinite(cursorOffset) ? cursorOffset : insert.length);
  return { from, to, insert, cursor, text: nextText };
}

function galleryCompletionShortcut(index) {
  if (index < 0 || index > 9) return "";
  return `⌘${index === 9 ? "0" : String(index + 1)}`;
}

function galleryCompletionShortcutIndex(event) {
  if (!event || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return -1;
  const code = String(event.code || "");
  if (code === "Digit0") return 9;
  const match = code.match(/^Digit([1-9])$/);
  return match ? Number(match[1]) - 1 : -1;
}

module.exports = {
  gallerySearchCompletionCatalog,
  gallerySearchCompletionToken,
  analyzeGallerySearchCompletionContext,
  gallerySearchCompletionDescriptors,
  applyGallerySearchCompletion,
  formatGallerySearchCompletionValue,
  rankGallerySearchCompletionCandidates,
  galleryCompletionShortcut,
  galleryCompletionShortcutIndex,
  isBareQueryValueSafe
};
