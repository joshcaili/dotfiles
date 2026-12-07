"use strict";

const { buildSharedFullGraphData } = require("../full-graph-data.js");
const { isFolderTagParentEdge } = require("../focused-relation-filter.js");

const RAW_CYPHER_RE = /^(?:MATCH|WITH|RETURN|CALL)\b/i;
const TECHNICAL_FLAT_KEYS = new Set(["node_file", "avatar"]);

function isRawCypherQuery(query) {
  return RAW_CYPHER_RE.test(String(query == null ? "" : query).trim());
}

// These shortcuts predate the graph-pattern parser and have database-specific
// semantics (descendant tags, direct tags, field substring matching, etc.).
// Gallery must keep routing them through the database before projecting the
// resulting Entry IDs to their current icon cards.
function isLegacyGallerySearchQuery(query) {
  const source = String(query == null ? "" : query).trim();
  if (!source || isRawCypherQuery(source)) return false;
  // Property keys inside graph patterns are not legacy shortcuts, even when
  // preceded by whitespace. Ignore quoted content as well as brace contents.
  let depth = 0;
  let quote = null;
  let escaped = false;
  const outer = Array.from(source, (char) => {
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      return "_";
    }
    if (char === '"' || char === "'") { quote = char; return "_"; }
    if (char === "{") { depth++; return "_"; }
    if (char === "}") { depth = Math.max(0, depth - 1); return "_"; }
    return depth ? "_" : char;
  }).join("");
  return /^(?:only\s+|field:[^=]+=)/i.test(outer)
    || /(?:^|[\s(])[-!]*(?:tags:|direct:|tags:direct:|is:(?:tagged|untagged|file|folder)\b|tagged\b|untagged\b|name:|file:|filename:|filetype:|type:|path:|folder:|directpath:|rel:)/i.test(outer);
}

function scanQueryLanguage(input) {
  const source = String(input == null ? "" : input);
  const tokens = [];
  let index = 0;
  let spaced = true;
  const push = (type, value, start) => {
    tokens.push({ type, value, start, end: index, spacedBefore: spaced });
    spaced = false;
  };

  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      spaced = true;
      index++;
      continue;
    }
    const start = index;
    const pairs = [
      ["->", "ARROW"], ["<-", "LEFT_ARROW"], ["--", "UNDIRECTED"],
      ["<=", "LTE"], [">=", "GTE"]
    ];
    const pair = pairs.find(([text]) => source.startsWith(text, index));
    if (pair) {
      index += pair[0].length;
      push(pair[1], pair[0], start);
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      index++;
      let value = "";
      let closed = false;
      while (index < source.length) {
        if (source[index] === "\\") {
          index++;
          if (index < source.length) value += source[index++];
          continue;
        }
        if (source[index] === quote) {
          index++;
          closed = true;
          break;
        }
        value += source[index++];
      }
      if (!closed) throw new Error(`Unterminated quoted value at position ${start + 1}.`);
      push("STRING", value, start);
      continue;
    }
    if (/[0-9]/.test(char) || (char === "-" && /[0-9]/.test(source[index + 1] || ""))) {
      let value = "";
      if (source[index] === "-") value += source[index++];
      while (/[0-9]/.test(source[index] || "")) value += source[index++];
      if (source[index] === "." && /[0-9]/.test(source[index + 1] || "")) {
        value += source[index++];
        while (/[0-9]/.test(source[index] || "")) value += source[index++];
      }
      push("NUMBER", Number(value), start);
      continue;
    }
    const single = {
      "-": "DASH", "<": "LT", ">": "GT", "=": "EQ", ":": "COLON", ".": "DOT",
      "{": "LBRACE", "}": "RBRACE", ",": "COMMA", "(": "LPAREN", ")": "RPAREN"
    }[char];
    if (single) {
      index++;
      push(single, char, start);
      continue;
    }
    let value = "";
    while (index < source.length && !/[\s"'=<>:\-{},.()]/.test(source[index])) value += source[index++];
    if (!value) throw new Error(`Unexpected character '${source[index]}' at position ${index + 1}.`);
    const upper = value.toUpperCase();
    push(upper === "AND" || upper === "OR" || upper === "NOT" ? upper : "WORD", value, start);
  }
  tokens.push({ type: "EOF", value: "", start: source.length, end: source.length, spacedBefore: spaced });
  return tokens;
}

function parseQueryLanguage(input) {
  const source = String(input == null ? "" : input).trim();
  if (!source) return { type: "Query", expression: null, source };
  if (isRawCypherQuery(source)) return { type: "RawCypher", source };
  const tokens = scanQueryLanguage(source);
  let position = 0;
  const peek = (offset = 0) => tokens[Math.min(position + offset, tokens.length - 1)];
  const take = (type, message) => {
    const token = peek();
    if (type && token.type !== type) throw new Error(message || `Expected ${type} at position ${token.start + 1}.`);
    position++;
    return token;
  };
  const comparisons = new Set(["COLON", "EQ", "LT", "LTE", "GT", "GTE"]);
  const startsExpression = (token) => token && ["WORD", "STRING", "NUMBER", "LPAREN", "NOT", "DASH", "LBRACE", "COLON"].includes(token.type);

  function comparisonOperator() {
    const token = peek();
    if (!comparisons.has(token.type)) throw new Error(`Expected comparison operator at position ${token.start + 1}.`);
    take();
    return token.type === "COLON" ? "=" : token.value;
  }

  function predicateValue(key, allowEmpty) {
    const token = peek();
    if (["STRING", "WORD", "NUMBER"].includes(token.type)) {
      let value = take().value;
      while (peek().type === "DOT" && !peek().spacedBefore && ["WORD", "NUMBER"].includes(peek(1).type) && !peek(1).spacedBefore) {
        take();
        value = String(value) + "." + String(take().value);
      }
      return value;
    }
    if (allowEmpty) return "";
    throw new Error(`Expected a value for '${key}' at position ${token.start + 1}.`);
  }

  function propertyPredicate(key, allowEmpty = false) {
    const op = comparisonOperator();
    const value = predicateValue(key, allowEmpty && op === "=");
    if (["<", "<=", ">", ">="].includes(op) && typeof value !== "number") {
      throw new Error(`Numeric comparison for '${key}' requires a numeric value.`);
    }
    return { type: "PropertyPredicate", key, op, value };
  }

  function objectPattern(label) {
    take("LBRACE");
    const predicates = [];
    while (peek().type !== "RBRACE") {
      const keyToken = peek();
      if (!["WORD", "STRING"].includes(keyToken.type)) throw new Error(`Expected property key at position ${keyToken.start + 1}.`);
      const key = String(take().value);
      predicates.push(propertyPredicate(key, true));
      if (peek().type === "COMMA") take();
      else if (peek().type !== "RBRACE") throw new Error(`Expected ',' or '}' at position ${peek().start + 1}.`);
    }
    take("RBRACE");
    return { type: "NodePattern", label: String(label || ""), predicates };
  }

  function rangePattern() {
    const leftValue = take("NUMBER").value;
    const leftOp = comparisonOperator();
    if (!["<", "<=", ">", ">="].includes(leftOp)) throw new Error("Ranges require inequality operators.");
    const qualifierToken = peek();
    if (!["WORD", "STRING"].includes(qualifierToken.type)) throw new Error(`Expected qualified property at position ${qualifierToken.start + 1}.`);
    const qualifier = String(take().value);
    take("DOT", `Expected '.' after '${qualifier}'.`);
    const keyToken = peek();
    if (!["WORD", "STRING"].includes(keyToken.type)) throw new Error(`Expected property name at position ${keyToken.start + 1}.`);
    const key = String(take().value);
    const rightOp = comparisonOperator();
    if (!["<", "<=", ">", ">="].includes(rightOp)) throw new Error("Ranges require inequality operators.");
    const right = take("NUMBER", `Expected numeric upper bound for '${qualifier}.${key}'.`).value;
    return { type: "QualifiedProperty", qualifier, predicate: { type: "RangePredicate", key, leftValue, leftOp, rightOp, rightValue: right } };
  }

  function colonInsideQuoted(value) {
    const index = String(value).indexOf(":");
    if (index <= 0) return null;
    const key = String(value).slice(0, index).trim();
    const rawValue = String(value).slice(index + 1).trim();
    if (!key) return null;
    return { type: "AnyProperty", predicate: { type: "PropertyPredicate", key, op: "=", value: rawValue } };
  }

  function primary() {
    if (peek().type === "LPAREN") {
      take();
      const expression = parseOr();
      take("RPAREN", `Expected ')' at position ${peek().start + 1}.`);
      return expression;
    }
    if (peek().type === "NUMBER") return rangePattern();
    if (peek().type === "LBRACE") return objectPattern("");
    if (peek().type === "COLON") {
      const colon = take();
      const labelToken = peek();
      if (!["WORD", "STRING"].includes(labelToken.type)) {
        throw new Error(`Expected a node label after ':' at position ${colon.start + 1}.`);
      }
      const label = String(take().value);
      if (peek().type !== "LBRACE") {
        throw new Error(`Expected '{' after ':${label}' at position ${peek().start + 1}.`);
      }
      return objectPattern(label);
    }
    const token = peek();
    if (!["WORD", "STRING"].includes(token.type)) throw new Error(`Expected query term at position ${token.start + 1}.`);
    take();
    let value = String(token.value);
    if (token.type === "STRING" && peek().type !== "COLON" && peek().type !== "LBRACE") {
      const quotedField = colonInsideQuoted(value);
      if (quotedField) return quotedField;
    }
    if (peek().type === "LBRACE") return objectPattern(value);
    if (peek().type === "COLON") {
      const predicate = propertyPredicate(value, true);
      if (lower(value) === "under") {
        if (predicate.op !== "=") throw new Error("The under query requires an exact node ID.");
        if (!String(predicate.value || "").trim()) throw new Error("The under query requires a node ID.");
        return { type: "DescendantOf", nodeId: String(predicate.value) };
      }
      return { type: "AnyProperty", predicate };
    }
    if (peek().type === "DOT") {
      take();
      const propertyToken = peek();
      if (!["WORD", "STRING"].includes(propertyToken.type)) throw new Error(`Expected name after '.' at position ${propertyToken.start + 1}.`);
      const propertyName = String(take().value);
      if (comparisons.has(peek().type)) {
        return { type: "QualifiedProperty", qualifier: value, predicate: propertyPredicate(propertyName, true) };
      }
      value += "." + propertyName;
      while (peek().type === "DOT") {
        take();
        const next = take("WORD", `Expected name after '.' at position ${peek().start + 1}.`);
        value += "." + next.value;
      }
    }
    return { type: "FlatTerm", value, quoted: token.type === "STRING" };
  }

  function edgeStarts() {
    const token = peek();
    if (["ARROW", "UNDIRECTED"].includes(token.type)) return true;
    if (token.type === "LEFT_ARROW") return true;
    if (token.type !== "DASH" || !["WORD", "STRING"].includes(peek(1).type)) return false;
    const endingOffset = peek(2).type === "WORD" && peek(2).value === "*" ? 3 : 2;
    return ["ARROW", "DASH"].includes(peek(endingOffset).type);
  }

  function relationshipName() {
    const token = peek();
    if (!["WORD", "STRING"].includes(token.type)) throw new Error("Expected relationship name after '-'.");
    let relationship = String(take().value);
    let repeated = relationship.endsWith("*");
    if (repeated) relationship = relationship.slice(0, -1);
    if (!repeated && peek().type === "WORD" && peek().value === "*") {
      take();
      repeated = true;
    }
    if (!relationship) throw new Error("Relationship name cannot be empty.");
    return { relationship, repeated };
  }

  function edgePattern() {
    if (peek().type === "ARROW") {
      take();
      return { type: "EdgePattern", direction: "right", relationship: null, minHops: 1, maxHops: 1 };
    }
    if (peek().type === "UNDIRECTED") {
      take();
      return { type: "EdgePattern", direction: "none", relationship: null, minHops: 1, maxHops: 1 };
    }
    if (peek().type === "LEFT_ARROW") {
      take();
      const hasNamedRelationship = ["WORD", "STRING"].includes(peek().type)
        && ((peek(1).type === "DASH") || (peek(1).type === "WORD" && peek(1).value === "*" && peek(2).type === "DASH"));
      if (hasNamedRelationship) {
        const { relationship, repeated } = relationshipName();
        take("DASH");
        return { type: "EdgePattern", direction: "left", relationship, minHops: 1, maxHops: repeated ? Infinity : 1 };
      }
      return { type: "EdgePattern", direction: "left", relationship: null, minHops: 1, maxHops: 1 };
    }
    take("DASH");
    const { relationship, repeated } = relationshipName();
    const ending = take();
    if (!["ARROW", "DASH"].includes(ending.type)) throw new Error(`Expected '->' or '-' after relationship '${relationship}'.`);
    return { type: "EdgePattern", direction: ending.type === "ARROW" ? "right" : "none", relationship, minHops: 1, maxHops: repeated ? Infinity : 1 };
  }

  function path() {
    const nodes = [primary()];
    const edges = [];
    while (edgeStarts()) {
      edges.push(edgePattern());
      nodes.push(primary());
    }
    return edges.length ? { type: "PathPattern", nodes, edges } : nodes[0];
  }

  function unary() {
    if (peek().type === "NOT" || peek().type === "DASH") {
      take();
      return { type: "Not", expression: unary() };
    }
    return path();
  }

  function parseAnd() {
    let left = unary();
    while (true) {
      if (peek().type === "AND") {
        take();
        left = { type: "And", left, right: unary() };
        continue;
      }
      if (peek().type !== "OR" && peek().type !== "RPAREN" && peek().type !== "EOF" && startsExpression(peek())) {
        left = { type: "And", left, right: unary() };
        continue;
      }
      break;
    }
    return left;
  }

  function parseOr() {
    let left = parseAnd();
    while (peek().type === "OR") {
      take();
      left = { type: "Or", left, right: parseAnd() };
    }
    return left;
  }

  const expression = parseOr();
  if (peek().type !== "EOF") throw new Error(`Unexpected token '${peek().value}' at position ${peek().start + 1}.`);
  return { type: "Query", expression, source };
}

function lower(value) {
  return String(value == null ? "" : value).toLocaleLowerCase();
}

function isEntryAnchoredPath(expression) {
  const first = expression && expression.type === "PathPattern" && expression.nodes[0];
  return !!first && first.type === "NodePattern" && lower(first.label) === "entry";
}

function containsEntryAnchoredPath(expression) {
  if (!expression) return false;
  if (isEntryAnchoredPath(expression)) return true;
  if (expression.type === "Not") return containsEntryAnchoredPath(expression.expression);
  if (["And", "Or"].includes(expression.type)) {
    return containsEntryAnchoredPath(expression.left) || containsEntryAnchoredPath(expression.right);
  }
  return false;
}

function scalarValues(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) scalarValues(item, output);
  } else if (value != null && typeof value === "object") {
    for (const item of Object.values(value)) scalarValues(item, output);
  } else if (value != null) output.push(value);
  return output;
}

function inverseComparison(op) {
  return ({ "<": ">", "<=": ">=", ">": "<", ">=": "<=" })[op];
}

function compareValue(candidate, op, wanted) {
  if (["<", "<=", ">", ">="].includes(op)) {
    const actualNumber = typeof candidate === "number" ? candidate : Number(String(candidate).trim());
    const wantedNumber = typeof wanted === "number" ? wanted : Number(wanted);
    if (!Number.isFinite(actualNumber) || !Number.isFinite(wantedNumber)) return false;
    if (op === "<") return actualNumber < wantedNumber;
    if (op === "<=") return actualNumber <= wantedNumber;
    if (op === ">") return actualNumber > wantedNumber;
    return actualNumber >= wantedNumber;
  }
  const actual = lower(candidate);
  const expected = lower(wanted);
  if (expected === "*") return true;
  if (expected === "_*") return candidate != null && actual !== "";
  if (expected.startsWith("*") || expected.endsWith("*")) {
    const begins = expected.startsWith("*");
    const ends = expected.endsWith("*");
    const content = expected.slice(begins ? 1 : 0, ends ? -1 : undefined);
    if (begins && ends) return actual.includes(content);
    if (begins) return actual.endsWith(content);
    return actual.startsWith(content);
  }
  return actual === expected;
}

function buildEvaluationGraph(data) {
  const graph = buildSharedFullGraphData({ data, state: data && data.full_graph || {} });
  const nodes = graph.nodes.slice();
  const edges = graph.edges.slice();
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const entriesById = new Map((data.entries || []).filter(Boolean).map((entry) => [String(entry.id), entry]));
  const tagsById = new Map((data.tags || []).filter(Boolean).map((tag) => [String(tag.id), tag]));
  const aliasesByTag = new Map();
  for (const alias of data.tag_aliases || []) {
    const id = String(alias.tag_id);
    if (!aliasesByTag.has(id)) aliasesByTag.set(id, []);
    aliasesByTag.get(id).push(alias.name);
  }
  for (const node of nodes) {
    if (node.entityType === "entry") node.record = entriesById.get(String(node.rawId));
    if (node.entityType === "tag") {
      node.record = tagsById.get(String(node.rawId));
      node.aliases = (aliasesByTag.get(String(node.rawId)) || []).slice();
    }
  }
  let fieldIndex = 0;
  for (const field of data.fields || []) {
    const entryNode = nodesById.get(`entry:${field.entry_id}`);
    if (!entryNode) continue;
    const key = String(field.key || field.name || "");
    const fieldNode = {
      id: `field:${field.entry_id}:${fieldIndex++}`,
      rawId: `${field.entry_id}:${key}`,
      entityType: "field",
      labels: ["Field"],
      structuralLabel: "Field",
      name: field.name || key,
      properties: Object.assign({ key: field.key, name: field.name, type: field.type, value: field.value }, key ? { [key]: field.value } : {}),
      record: field
    };
    nodes.push(fieldNode);
    nodesById.set(fieldNode.id, fieldNode);
    edges.push({ id: `has-field:${fieldNode.id}`, source: entryNode, target: fieldNode, relationType: "HAS_FIELD", properties: {}, storageKind: "fields" });
  }
  return { nodes, edges, nodesById, entriesById };
}

function nodeLabels(node) {
  return [node.entityType, node.structuralLabel, ...(node.labels || [])].map(lower).filter(Boolean);
}

function nodeFlatValues(node) {
  const values = [node.name, node.rawId, ...(node.labels || []), ...(node.aliases || [])];
  if (node.record) values.push(node.record.name, node.record.shorthand, node.record.node_id);
  for (const [key, value] of Object.entries(node.properties || {})) {
    if (!TECHNICAL_FLAT_KEYS.has(lower(key))) values.push(...scalarValues(value));
  }
  return values;
}

function propertyValues(target, key) {
  const wantedKey = lower(key);
  const values = [];
  let present = false;
  const add = (value) => {
    present = true;
    if (Array.isArray(value)) values.push(...value);
    else values.push(value);
  };
  if (wantedKey === "name" && target.name != null) add(target.name);
  if (wantedKey === "id" && target.rawId != null) add(target.rawId);
  if (wantedKey === "label") for (const label of target.labels || []) add(label);
  if (target.record && typeof target.record === "object") {
    for (const [candidateKey, value] of Object.entries(target.record)) if (lower(candidateKey) === wantedKey) add(value);
  }
  for (const [candidateKey, value] of Object.entries(target.properties || {})) if (lower(candidateKey) === wantedKey) add(value);
  return { present, values: values.flatMap((value) => Array.isArray(value) ? value : [value]) };
}

function matchesPredicate(target, predicate) {
  if (predicate.type === "RangePredicate") {
    const found = propertyValues(target, predicate.key);
    const leftOp = inverseComparison(predicate.leftOp);
    return found.present && found.values.some((value) => compareValue(value, leftOp, predicate.leftValue) && compareValue(value, predicate.rightOp, predicate.rightValue));
  }
  const found = propertyValues(target, predicate.key);
  if (predicate.op === "=" && predicate.value === "*") return found.present;
  if (predicate.op === "=" && predicate.value === "_*") return found.present && found.values.some((value) => compareValue(value, "=", "_*"));
  if (!found.present) return false;
  if (predicate.op === "=" && predicate.value === "") return found.values.some((value) => value != null && String(value) === "");
  return found.values.some((value) => compareValue(value, predicate.op, predicate.value));
}

function* createEvaluator(data, ast, options = {}) {
  const checkpoint = options._checkpoint || (() => false);
  const graph = buildEvaluationGraph(data || {});
  const adjacency = new Map();
  const structuralAdjacency = new Map();
  const connect = (id, edge) => {
    if (!adjacency.has(id)) adjacency.set(id, []);
    adjacency.get(id).push(edge);
  };
  const connectStructural = (id, edge) => {
    if (!structuralAdjacency.has(id)) structuralAdjacency.set(id, []);
    structuralAdjacency.get(id).push(edge);
  };
  const isEntryTagEdge = (edge) => {
    const types = new Set([edge.source && edge.source.entityType, edge.target && edge.target.entityType]);
    return types.has("entry") && types.has("tag");
  };
  for (const edge of graph.edges) {
    if (checkpoint()) yield;
    connect(edge.source.id, edge);
    connect(edge.target.id, edge);
    // A shared tag is an attribute of each adjacent Entry, not a bridge that
    // merges all of those Entries into one searchable structural component.
    if (!isEntryTagEdge(edge)) {
      connectStructural(edge.source.id, edge);
      connectStructural(edge.target.id, edge);
    }
  }
  // Most gallery tag/property queries walk the graph directly. Build the
  // much larger context collections only if that expression actually uses them.
  let componentsCache;
  function* getComponents() {
    if (componentsCache) return componentsCache;
    const components = [];
    const componentByNode = new Map();
    for (const node of graph.nodes) {
      if (checkpoint()) yield;
      if (componentByNode.has(node.id)) continue;
      const component = { nodes: [], edges: [], nodeIds: new Set(), entryIds: new Set() };
      const queue = [node.id];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        if (checkpoint()) yield;
        const id = queue[cursor];
        if (component.nodeIds.has(id)) continue;
        component.nodeIds.add(id);
        componentByNode.set(id, component);
        const current = graph.nodesById.get(id);
        if (current) {
          component.nodes.push(current);
          if (current.entityType === "entry" && current.rawId != null) component.entryIds.add(String(current.rawId));
        }
        for (const edge of structuralAdjacency.get(id) || []) queue.push(edge.source.id === id ? edge.target.id : edge.source.id);
      }

      // Add each Entry's directly assigned tags to this component as boundary
      // nodes. Follow tag-to-tag hierarchy/graph edges, but never cross back
      // through a tag into a different Entry.
      const boundaryQueue = [];
      for (const id of Array.from(component.nodeIds)) {
        if (checkpoint()) yield;
        const current = graph.nodesById.get(id);
        if (!current || current.entityType !== "entry") continue;
        for (const edge of adjacency.get(id) || []) {
          if (checkpoint()) yield;
          const otherId = edge.source.id === id ? edge.target.id : edge.source.id;
          const other = graph.nodesById.get(otherId);
          if (other && other.entityType === "tag" && !component.nodeIds.has(otherId)) boundaryQueue.push(otherId);
        }
      }
      for (let cursor = 0; cursor < boundaryQueue.length; cursor++) {
        if (checkpoint()) yield;
        const id = boundaryQueue[cursor];
        if (component.nodeIds.has(id)) continue;
        const current = graph.nodesById.get(id);
        if (!current || current.entityType !== "tag") continue;
        component.nodeIds.add(id);
        component.nodes.push(current);
        for (const edge of structuralAdjacency.get(id) || []) {
          if (checkpoint()) yield;
          if (edge.source.id === id && isFolderTagParentEdge(edge.source, edge.target, edge.relationType)) continue;
          const otherId = edge.source.id === id ? edge.target.id : edge.source.id;
          const other = graph.nodesById.get(otherId);
          if (other && other.entityType === "tag" && !component.nodeIds.has(otherId)) boundaryQueue.push(otherId);
        }
      }
      const includedEdges = new Set();
      for (const id of component.nodeIds) for (const edge of adjacency.get(id) || []) {
        if (checkpoint()) yield;
        if (!includedEdges.has(edge) && component.nodeIds.has(edge.source.id) && component.nodeIds.has(edge.target.id)) {
          includedEdges.add(edge);
          component.edges.push(edge);
        }
      }
      components.push(component);
    }
    return componentsCache = components;
  }

  // Search results are evaluated from each Entry's own directed lineage. A
  // weakly-connected component is too broad for gallery search: if a parent
  // contains two children, a tag on one child must not make its sibling a
  // match. Each context therefore contains the candidate Entry, everything
  // on an incoming (ancestor) path, and the non-Entry graph attached to that
  // lineage. Other Entry branches are hard boundaries.
  let entryContextsCache;
  function* getEntryContexts() {
    if (entryContextsCache) return entryContextsCache;
    const entryContexts = [];
    for (const entryNode of graph.nodes.filter((node) => node.entityType === "entry")) {
      if (checkpoint()) yield;
      const lineageIds = new Set();
      const ancestorQueue = [entryNode.id];
      for (let cursor = 0; cursor < ancestorQueue.length; cursor++) {
        if (checkpoint()) yield;
        const id = ancestorQueue[cursor];
        if (lineageIds.has(id)) continue;
        lineageIds.add(id);
        for (const edge of structuralAdjacency.get(id) || []) {
          if (checkpoint()) yield;
          if (edge.target.id === id && !lineageIds.has(edge.source.id)) ancestorQueue.push(edge.source.id);
        }
      }

      // The candidate may also satisfy a flat query through its own descendant
      // subtree (for example a parent Entry whose child is named floor1). Start
      // this walk at the candidate—not at every ancestor—so an ancestor's other
      // child branches cannot leak into the candidate's context.
      const descendantQueue = [entryNode.id];
      const descendantIds = new Set();
      for (let cursor = 0; cursor < descendantQueue.length; cursor++) {
        if (checkpoint()) yield;
        const id = descendantQueue[cursor];
        if (descendantIds.has(id)) continue;
        descendantIds.add(id);
        lineageIds.add(id);
        for (const edge of structuralAdjacency.get(id) || []) {
          if (checkpoint()) yield;
          if (edge.source.id === id && !descendantIds.has(edge.target.id)) descendantQueue.push(edge.target.id);
        }
      }

      const lineageEntryIds = new Set(Array.from(lineageIds).filter((id) => {
        const node = graph.nodesById.get(id);
        return node && node.entityType === "entry";
      }));
      const context = { nodes: [], edges: [], nodeIds: new Set(), entryIds: new Set([String(entryNode.rawId)]) };
      const graphQueue = Array.from(lineageIds);
      for (let cursor = 0; cursor < graphQueue.length; cursor++) {
        if (checkpoint()) yield;
        const id = graphQueue[cursor];
        if (context.nodeIds.has(id)) continue;
        const current = graph.nodesById.get(id);
        if (!current) continue;
        if (current.entityType === "entry" && !lineageEntryIds.has(id)) continue;
        context.nodeIds.add(id);
        context.nodes.push(current);
        for (const edge of structuralAdjacency.get(id) || []) {
          if (checkpoint()) yield;
          const otherId = edge.source.id === id ? edge.target.id : edge.source.id;
          const other = graph.nodesById.get(otherId);
          if (!other || other.entityType === "tag") continue;
          if (other.entityType === "entry" && !lineageEntryIds.has(otherId)) continue;
          if (!context.nodeIds.has(otherId)) graphQueue.push(otherId);
        }
      }

      // Tags are attributes of the Entries in this lineage. Tag hierarchy may
      // expand those attributes, but tag assignments never cross into another
      // Entry branch.
      const tagQueue = [];
      for (const id of lineageEntryIds) {
        if (checkpoint()) yield;
        for (const edge of adjacency.get(id) || []) {
          if (checkpoint()) yield;
          const otherId = edge.source.id === id ? edge.target.id : edge.source.id;
          const other = graph.nodesById.get(otherId);
          if (other && other.entityType === "tag" && !context.nodeIds.has(otherId)) tagQueue.push(otherId);
        }
      }
      for (let cursor = 0; cursor < tagQueue.length; cursor++) {
        if (checkpoint()) yield;
        const id = tagQueue[cursor];
        if (context.nodeIds.has(id)) continue;
        const current = graph.nodesById.get(id);
        if (!current || current.entityType !== "tag") continue;
        context.nodeIds.add(id);
        context.nodes.push(current);
        for (const edge of structuralAdjacency.get(id) || []) {
          if (checkpoint()) yield;
          if (edge.source.id === id && isFolderTagParentEdge(edge.source, edge.target, edge.relationType)) continue;
          const otherId = edge.source.id === id ? edge.target.id : edge.source.id;
          const other = graph.nodesById.get(otherId);
          if (other && other.entityType === "tag" && !context.nodeIds.has(otherId)) tagQueue.push(otherId);
        }
      }
      const includedEdges = new Set();
      for (const id of context.nodeIds) for (const edge of adjacency.get(id) || []) {
        if (checkpoint()) yield;
        if (!includedEdges.has(edge) && context.nodeIds.has(edge.source.id) && context.nodeIds.has(edge.target.id)) {
          includedEdges.add(edge);
          context.edges.push(edge);
        }
      }
      entryContexts.push(context);
    }
    return entryContextsCache = entryContexts;
  }
  const relationshipTypes = new Set(graph.edges.map((edge) => lower(edge.relationType)));
  const underRelationTypes = new Set(
    (Array.isArray(options.underRelationTypes) ? options.underRelationTypes : ["contains"])
      .map(lower)
      .filter(Boolean)
  );

  function* descendantEntryIds(nodeId) {
    const rootId = String(nodeId == null ? "" : nodeId);
    if (!graph.nodesById.has(rootId) || !underRelationTypes.size) return new Set();
    const outgoing = new Map();
    for (const edge of graph.edges) {
      if (checkpoint()) yield;
      if (!underRelationTypes.has(lower(edge.relationType))) continue;
      const list = outgoing.get(edge.source.id) || [];
      list.push(edge.target.id);
      outgoing.set(edge.source.id, list);
    }
    const entries = new Set();
    const visited = new Set([rootId]);
    const queue = [...(outgoing.get(rootId) || [])];
    for (let cursor = 0; cursor < queue.length; cursor++) {
      if (checkpoint()) yield;
      const id = queue[cursor];
      if (visited.has(id)) continue;
      visited.add(id);
      const node = graph.nodesById.get(id);
      if (node && node.entityType === "entry" && node.rawId != null) entries.add(String(node.rawId));
      for (const childId of outgoing.get(id) || []) if (!visited.has(childId)) queue.push(childId);
    }
    return entries;
  }

  function matchesNode(node, pattern) {
    if (!node) return false;
    if (pattern.type === "FlatTerm") return nodeFlatValues(node).some((value) => compareValue(value, "=", pattern.value));
    if (pattern.type === "NodePattern") {
      const labelMatches = !pattern.label || nodeLabels(node).includes(lower(pattern.label));
      return labelMatches && pattern.predicates.every((predicate) => matchesPredicate(node, predicate));
    }
    if (pattern.type === "AnyProperty") return matchesPredicate(node, pattern.predicate);
    if (pattern.type === "QualifiedProperty" && !relationshipTypes.has(lower(pattern.qualifier))) {
      return nodeLabels(node).includes(lower(pattern.qualifier)) && matchesPredicate(node, pattern.predicate);
    }
    return false;
  }

  function* edgeNeighbors(nodeId, edgePattern) {
    const results = [];
    for (const edge of adjacency.get(nodeId) || []) {
      if (checkpoint()) yield;
      if (edgePattern.relationship && lower(edge.relationType) !== lower(edgePattern.relationship)) continue;
      if (edgePattern.direction === "right" && edge.source.id === nodeId) results.push(edge.target.id);
      else if (edgePattern.direction === "left" && edge.target.id === nodeId) results.push(edge.source.id);
      else if (edgePattern.direction === "none") results.push(edge.source.id === nodeId ? edge.target.id : edge.source.id);
    }
    return results;
  }

  function* reachable(nodeId, edgePattern, component) {
    if (edgePattern.maxHops === 1) return (yield* edgeNeighbors(nodeId, edgePattern)).filter((id) => component.nodeIds.has(id));
    const reached = [];
    const visited = new Set([nodeId]);
    const queue = (yield* edgeNeighbors(nodeId, edgePattern)).map((id) => ({ id, depth: 1 }));
    for (let cursor = 0; cursor < queue.length; cursor++) {
      if (checkpoint()) yield;
      const next = queue[cursor];
      if (visited.has(next.id) || !component.nodeIds.has(next.id)) continue;
      visited.add(next.id);
      reached.push(next.id);
      for (const neighbor of (yield* edgeNeighbors(next.id, edgePattern))) if (!visited.has(neighbor)) queue.push({ id: neighbor, depth: next.depth + 1 });
    }
    return reached;
  }

  function* matchesPath(component, pattern) {
    const walk = function* (nodeId, segmentIndex) {
      if (checkpoint()) yield;
      if (segmentIndex >= pattern.edges.length) return true;
      const edgePattern = pattern.edges[segmentIndex];
      const nextPattern = pattern.nodes[segmentIndex + 1];
      for (const candidateId of (yield* reachable(nodeId, edgePattern, component))) {
        const candidate = graph.nodesById.get(candidateId);
        if (matchesNode(candidate, nextPattern) && (yield* walk(candidateId, segmentIndex + 1))) return true;
      }
      return false;
    };
    // An explicit :Entry at the start binds to this result's Entry. Ancestors
    // and descendants remain available for traversal, but cannot substitute
    // their own starting paths for the candidate card's path.
    for (const node of component.nodes) {
      if (checkpoint()) yield;
      if ((!isEntryAnchoredPath(pattern) || (node.entityType === "entry" && component.entryIds.has(String(node.rawId))))
        && matchesNode(node, pattern.nodes[0]) && (yield* walk(node.id, 0))) return true;
    }
    return false;
  }

  function* evaluate(component, expression) {
    if (checkpoint()) yield;
    if (!expression) return true;
    if (expression.type === "And") return (yield* evaluate(component, expression.left)) && (yield* evaluate(component, expression.right));
    if (expression.type === "Or") return (yield* evaluate(component, expression.left)) || (yield* evaluate(component, expression.right));
    if (expression.type === "Not") return !(yield* evaluate(component, expression.expression));
    if (expression.type === "PathPattern") return yield* matchesPath(component, expression);
    if (expression.type === "QualifiedProperty" && relationshipTypes.has(lower(expression.qualifier))) {
      for (const edge of component.edges) {
        if (checkpoint()) yield;
        if (lower(edge.relationType) === lower(expression.qualifier) && matchesPredicate(edge, expression.predicate)) return true;
      }
      return false;
    }
    for (const node of component.nodes) {
      if (checkpoint()) yield;
      if (matchesNode(node, expression)) return true;
    }
    return false;
  }

  function isNodeLocalPropertyExpression(expression) {
    if (!expression) return false;
    if (["NodePattern", "AnyProperty"].includes(expression.type)) return true;
    if (expression.type === "QualifiedProperty") return !relationshipTypes.has(lower(expression.qualifier));
    if (expression.type === "Not") return isNodeLocalPropertyExpression(expression.expression);
    if (["And", "Or"].includes(expression.type)) {
      return isNodeLocalPropertyExpression(expression.left) && isNodeLocalPropertyExpression(expression.right);
    }
    return false;
  }

  function evaluateNode(node, expression) {
    if (!expression) return true;
    if (expression.type === "And") return evaluateNode(node, expression.left) && evaluateNode(node, expression.right);
    if (expression.type === "Or") return evaluateNode(node, expression.left) || evaluateNode(node, expression.right);
    if (expression.type === "Not") return !evaluateNode(node, expression.expression);
    return matchesNode(node, expression);
  }

  const nativeTagNodes = graph.nodes.filter((node) => node.entityType === "tag");
  const containsNativeTagTerm = (expression) => {
    if (!expression) return false;
    if (["And", "Or"].includes(expression.type)) return containsNativeTagTerm(expression.left) || containsNativeTagTerm(expression.right);
    if (expression.type === "Not") return containsNativeTagTerm(expression.expression);
    if (expression.type === "NodePattern" && lower(expression.label) === "tag") return true;
    if (expression.type !== "FlatTerm") return false;
    return nativeTagNodes.some((node) => nodeFlatValues(node).some((value) => compareValue(value, "=", expression.value)));
  };

  function* entryIdsFor(expression, entryOptions = {}) {
    const entryIds = new Set();
    if (options.projectLabeledNodes && expression.type === "NodePattern"
      && lower(expression.label) === "tag") {
      // Match both descendants and tags which lead to this value, e.g.
      // Entry -> drainClogSnakeAuger -> orange. Keep each walk directed so a
      // shared attribute cannot turn the walk into a sibling branch. Entries
      // are result boundaries, never bridges into containing folders.
      const queue = graph.nodes.filter((node) => matchesNode(node, expression))
        .flatMap((node) => [{ id: node.id, reverse: false }, { id: node.id, reverse: true }]);
      const visited = new Set();
      for (let index = 0; index < queue.length; index++) {
        if (checkpoint()) yield;
        const { id, reverse } = queue[index];
        const visitKey = `${reverse ? "in" : "out"}:${id}`;
        if (visited.has(visitKey)) continue;
        visited.add(visitKey);
        const node = graph.nodesById.get(id);
        if (!node) continue;
        if (node.entityType === "entry") {
          if (node.rawId != null) entryIds.add(String(node.rawId));
          continue;
        }
        for (const edge of adjacency.get(id) || []) {
          if (checkpoint()) yield;
          const other = edge.source.id === id ? edge.target : edge.source;
          // Folder queries include the matching folder's descendants. The
          // reverse walk is for ordinary tag attributes, not folder parents.
          if (reverse && isFolderTagParentEdge(edge.source, edge.target, edge.relationType)) continue;
          if (other.entityType === "entry" || (reverse ? edge.target.id === id : edge.source.id === id)) {
            queue.push({ id: other.id, reverse });
          }
        }
      }
      return entryIds;
    }
    // Gallery displays Entry cards, but property completions select graph nodes.
    // Resolve patterns (including unlabelled ones) in each card's bounded graph
    // context. Explicit :Entry filters and other consumers stay node-local.
    if (options.projectLabeledNodes && expression.type === "NodePattern"
      && lower(expression.label) !== "entry") {
      for (const context of (yield* getEntryContexts())) {
        if (checkpoint()) yield;
        if (yield* evaluate(context, expression)) for (const id of context.entryIds) entryIds.add(id);
      }
      return entryIds;
    }
    if (isNodeLocalPropertyExpression(expression)) {
      for (const node of graph.nodes) {
        if (checkpoint()) yield;
        if (node.entityType === "entry" && node.rawId != null && evaluateNode(node, expression)) entryIds.add(String(node.rawId));
      }
      return entryIds;
    }
    const searchContexts = entryOptions.forceEntryContexts || containsNativeTagTerm(expression)
      || containsEntryAnchoredPath(expression) ? yield* getEntryContexts() : yield* getComponents();
    for (const component of searchContexts) {
      if (checkpoint()) yield;
      if (!(yield* evaluate(component, expression))) continue;
      for (const id of component.entryIds) entryIds.add(id);
    }
    return entryIds;
  }

  return {
    graph,

    isNodeLocalPropertyQuery: isNodeLocalPropertyExpression(ast.expression),
    matchingPropertyNodes: () => graph.nodes.filter((node) => evaluateNode(node, ast.expression)),
    useEntryContexts: containsNativeTagTerm(ast.expression),
    entryIdsFor,
    descendantEntryIds
  };
}

function evaluateNodeQuery(data, astOrQuery) {
  const ast = typeof astOrQuery === "string" ? parseQueryLanguage(astOrQuery) : astOrQuery;
  if (!ast || ast.type === "RawCypher") throw new Error("Raw Cypher must be executed by the database query path.");
  if (!ast.expression) return [];
  const evaluator = runQuerySteps(createEvaluator(data || {}, ast));
  if (!evaluator.isNodeLocalPropertyQuery) {
    throw new Error("Exact node results are only available for node-property expressions.");
  }
  return evaluator.matchingPropertyNodes();
}

function* entryQuerySteps(data, astOrQuery, options = {}) {
  const checkpoint = options._checkpoint || (() => false);
  const ast = typeof astOrQuery === "string" ? parseQueryLanguage(astOrQuery) : astOrQuery;
  if (!ast || ast.type === "RawCypher") throw new Error("Raw Cypher must be executed by the database query path.");
  if (!ast.expression) return [];
  const evaluator = yield* createEvaluator(data || {}, ast, options);
  const containsDescendantQuery = (expression) => {
    if (!expression) return false;
    if (expression.type === "DescendantOf") return true;
    if (["And", "Or"].includes(expression.type)) return containsDescendantQuery(expression.left) || containsDescendantQuery(expression.right);
    if (expression.type === "Not") return containsDescendantQuery(expression.expression);
    return false;
  };
  const containsProjectedLabel = (expression) => {
    if (!expression) return false;
    if (expression.type === "NodePattern") return lower(expression.label) !== "entry";
    if (["And", "Or"].includes(expression.type)) return containsProjectedLabel(expression.left) || containsProjectedLabel(expression.right);
    if (expression.type === "Not") return containsProjectedLabel(expression.expression);
    return false;
  };
  const allEntryIds = new Set(evaluator.graph.entriesById.keys());
  // Multiple database Entries may represent one Gallery card. Expand atomic
  // matches to every alias before boolean operations, especially subtraction:
  // an untagged duplicate must not resurrect a card excluded by another alias.
  const aliasesByKey = new Map();
  const keyById = new Map();
  if (typeof options.entryResultKey === "function") {
    for (const [id, entry] of evaluator.graph.entriesById) {
      if (checkpoint()) yield;
      const key = options.entryResultKey(entry);
      if (key == null) continue;
      keyById.set(id, key);
      if (!aliasesByKey.has(key)) aliasesByKey.set(key, new Set());
      aliasesByKey.get(key).add(id);
    }
  }
  const expandAliases = (ids) => {
    if (!keyById.size) return ids;
    const expanded = new Set(ids);
    for (const id of ids) {
      for (const alias of aliasesByKey.get(keyById.get(id)) || []) expanded.add(alias);
    }
    return expanded;
  };
  const intersect = (left, right) => new Set(Array.from(left).filter((id) => right.has(id)));
  const union = (left, right) => new Set([...left, ...right]);
  const subtract = (left, right) => new Set(Array.from(left).filter((id) => !right.has(id)));
  const evaluateEntryIds = function* (expression) {
    if (checkpoint()) yield;
    if (expression.type === "DescendantOf") return expandAliases(yield* evaluator.descendantEntryIds(expression.nodeId));
    if (expression.type === "And") return intersect(yield* evaluateEntryIds(expression.left), yield* evaluateEntryIds(expression.right));
    if (expression.type === "Or") return union(yield* evaluateEntryIds(expression.left), yield* evaluateEntryIds(expression.right));
    if (expression.type === "Not") return subtract(allEntryIds, yield* evaluateEntryIds(expression.expression));
    return expandAliases(yield* evaluator.entryIdsFor(expression, { forceEntryContexts: true }));
  };
  const entryIds = (options.projectLabeledNodes && containsProjectedLabel(ast.expression))
    || containsDescendantQuery(ast.expression) || containsEntryAnchoredPath(ast.expression)
    ? yield* evaluateEntryIds(ast.expression)
    : yield* evaluator.entryIdsFor(ast.expression);
  return Array.from(entryIds, (id) => evaluator.graph.entriesById.get(id)).filter(Boolean);
}

// Both entrypoints consume exactly the same evaluator. The gallery yields back
// to Chromium between bounded chunks; existing synchronous consumers stay sync.
function runQuerySteps(steps) {
  let next;
  do { next = steps.next(); } while (!next.done);
  return next.value;
}

function evaluateEntryQuery(data, astOrQuery, options = {}) {
  return runQuerySteps(entryQuerySteps(data, astOrQuery, options));
}

async function evaluateEntryQueryAsync(data, astOrQuery, options = {}) {
  const current = () => !options.signal?.aborted && (!options.isCurrent || options.isCurrent());
  let checks = 0, started = 0;
  // The engine yields only when its time budget expires. Synchronous callers
  // take the same branches without producing millions of iterator results.
  const checkpoint = () => (++checks & 31) === 0 && (!current() || performance.now() - started >= 4);
  const steps = entryQuerySteps(data, astOrQuery, { ...options, _checkpoint: checkpoint });
  const pause = options.yieldTask || (() => typeof globalThis.scheduler?.yield === 'function'
    ? globalThis.scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0)));
  try {
    await pause();
    while (current()) {
      checks = 0;
      started = performance.now();
      const next = steps.next();
      if (next.done) return current() ? next.value : null;
      await pause();
    }
    return null;
  } finally { steps.return(); }
}

module.exports = {
  scanQueryLanguage,
  parseQueryLanguage,
  evaluateNodeQuery,
  evaluateEntryQuery,
  evaluateEntryQueryAsync,
  isRawCypherQuery,
  isLegacyGallerySearchQuery
};
