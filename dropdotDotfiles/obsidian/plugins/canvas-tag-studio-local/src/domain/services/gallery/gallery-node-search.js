"use strict";

const { isRawCypherQuery } = require("../query-language.js");

function startsQuote(text, index, start) {
  return /["']/.test(text[index]) && (index === start || /\s/.test(text[index - 1]));
}

// Keep offsets in the original input, including while the user is still typing.
// Braced graph properties and quoted base-query values are never operators.
function scanNodeClauses(text, strict) {
  if (isRawCypherQuery(text) || /^\s*cypher:/i.test(text)) return [];
  const clauses = [];
  let quote = null, braces = 0, parentheses = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") { index++; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    const boundary = index === 0 || /[\s(]/.test(text[index - 1])
      || (/[-!]/.test(text[index - 1]) && (index === 1 || /[\s(]/.test(text[index - 2])));
    const operator = !braces && boundary && text.slice(index).match(/^(nodeExact|node)\s*:\s*/i);
    if (operator) {
      const open = index + operator[0].length;
      if (text[open] !== "(") {
        if (strict) throw new Error(`${operator[1]}: requires parentheses.`);
        continue;
      }
      let end = open + 1, depth = 1, payloadQuote = null;
      for (; end < text.length; end++) {
        if (text[end] === "\\") { end++; continue; }
        if (payloadQuote) { if (text[end] === payloadQuote) payloadQuote = null; continue; }
        if (startsQuote(text, end, open + 1)) payloadQuote = text[end];
        else if (text[end] === "(") depth++;
        else if (text[end] === ")" && --depth === 0) break;
      }
      if (strict && (depth || payloadQuote)) throw new Error(`Unclosed ${operator[1]}: clause or quoted text.`);
      if (strict && parentheses) throw new Error("Node filters must follow the existing query, outside Boolean groups.");
      clauses.push({ start: index, open, end, exact: operator[1].toLowerCase() === "nodeexact" });
      index = end;
      continue;
    }
    if (char === "{") braces++;
    else if (char === "}") braces = Math.max(0, braces - 1);
    else if (!braces && char === "(") parentheses++;
    else if (!braces && char === ")") parentheses = Math.max(0, parentheses - 1);
  }
  return clauses;
}

function readTerm(text, start) {
  const quote = /["']/.test(text[start]) ? text[start] : null;
  let index = start + (quote ? 1 : 0), value = "";
  for (; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") {
      if (++index === text.length) throw new Error("Incomplete escape in node filter.");
      value += text[index];
    } else if (quote && char === quote) return { value, end: index + 1 };
    else if (!quote && /\s/.test(char)) break;
    else {
      if (!quote && /[()]/.test(char)) throw new Error("Quote literal parentheses inside node filters; Boolean groups are not supported.");
      value += char;
    }
  }
  if (quote) throw new Error("Unclosed quoted text in node filter.");
  return { value, end: index };
}

function clauseTerms(payload, exact) {
  const text = payload.trim();
  if (!text) throw new Error("Node filters require non-empty text.");
  if (exact) {
    if (/["']/.test(text[0])) {
      const term = readTerm(text, 0);
      if (term.end !== text.length || !term.value.trim()) throw new Error("nodeExact: requires one non-empty phrase.");
      return [term.value.toLowerCase()];
    }
    // Decode escapes without collapsing whitespace in an unquoted phrase.
    let phrase = "";
    for (let index = 0; index < text.length; index++) {
      if (text[index] === "\\") {
        if (++index === text.length) throw new Error("Incomplete escape in node filter.");
      } else if (/[()]/.test(text[index])) {
        throw new Error("Quote literal parentheses inside node filters; Boolean groups are not supported.");
      }
      phrase += text[index];
    }
    return [phrase.toLowerCase()];
  }
  const terms = [];
  let index = 0;
  while (index < text.length) {
    const term = readTerm(text, index);
    if (!term.value) throw new Error("Node filters require non-empty text.");
    terms.push(term.value);
    index = term.end;
    if (index < text.length && !/\s/.test(text[index])) throw new Error("Separate node search terms with whitespace.");
    while (/\s/.test(text[index] || "") && index < text.length) index++;
  }
  return terms.map(term => term.toLowerCase());
}

function parseGalleryNodeSearch(input) {
  const text = String(input ?? "");
  const spans = scanNodeClauses(text, true);
  if (!spans.length) return { baseQuery: text, nodeClauses: [] };
  let baseQuery = text.slice(0, spans[0].start).trimEnd();
  if (/(?:^|\s)(?:OR|NOT)\s*$/i.test(baseQuery) || /[-!]$/.test(baseQuery)) {
    throw new Error("Node filters support only trailing AND conditions.");
  }
  baseQuery = baseQuery.replace(/(?:^|\s)AND\s*$/i, "").trimEnd();
  const nodeClauses = spans.map((span, index) => {
    const next = spans[index + 1];
    const gap = text.slice(span.end + 1, next ? next.start : text.length).trim();
    if (gap && !(next && /^AND$/i.test(gap))) throw new Error("Node filters must be trailing AND conditions.");
    return { terms: clauseTerms(text.slice(span.open + 1, span.end), span.exact), exact: span.exact };
  });
  return { baseQuery, nodeClauses };
}

function matchesGalleryNodeSearch(node, clauses, containedNodes = []) {
  if (!clauses?.length) return true;
  if (node?.type === "group") {
    // A single descendant must satisfy every clause; never join child text or
    // recurse through group objects (which may overlap or have equal bounds).
    return containedNodes.some(child => child.type === "text" && matchesGalleryNodeSearch(child, clauses));
  }
  if (node?.type !== "text" || typeof node.text !== "string") return false;
  const text = node.text.toLowerCase();
  return clauses.every(clause => clause.terms.every(term => text.includes(term)));
}

function isGalleryNodeSearchPayload(input, cursor) {
  const text = String(input ?? "");
  return scanNodeClauses(text, false).some(span => cursor > span.open && cursor <= span.end);
}

module.exports = { parseGalleryNodeSearch, matchesGalleryNodeSearch, isGalleryNodeSearchPayload };
