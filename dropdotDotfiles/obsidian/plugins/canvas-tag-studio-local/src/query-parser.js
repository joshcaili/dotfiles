// src/query-parser.js

/**
 * ARCHITECTURAL CONSTRAINTS - TAGSTUDIO QUERY PARSER
 *
 * 1. Strict Return Type: 
 *    The plugin gallery ONLY accepts `Entry` nodes to show in the card gallery. 
 *    Cypher queries must ALWAYS be wrapped in `MATCH (e:Entry) ... RETURN e`. 
 *    Queries that only return a Tag or Field will crash the gallery because 
 *    it requires properties like `node_id` and `canvas_path` to render.
 *
 * 2. Implied Wrapping:
 *    When writing a node query like `Book{author: "Herbert"}`, it is interpreted 
 *    as searching for an Entry that contains or relates to that specific Book node.
 *    The final return statement must target the Entry, not the Book node itself.
 *
 * 3. Dot Notation (Anki-style):
 *    `Person.weight:150`     -> Person{weight:150}       (exact match)
 *    `Person.weight:*`       -> Person{weight:*}         (exists)
 *    `Person.weight:_*`      -> Person{weight:_*}        (non-empty)
 *    `Person.weight > 150`   -> Person{weight > 150}     (numeric comparison)
 *    `3 <= Person.age <= 10` -> Person{3 <= age <= 10}   (range)
 *    Bare dot notation (no label) — `name:"Alice"` — searches ANY node for
 *    the given property value (equivalent to typing `Alice`).
 *
 * 4. Chained Paths:
 *    `React -CONTAINS-> Array -CONTAINS-> Boolean` correctly produces two
 *    2-hop EXISTS checks ANDed together: (React -CONTAINS-> Array) AND
 *    (Array -CONTAINS-> Boolean). Chains of any length are supported.
 *
 * 5. Whitespace:
 *    Spaces AND newlines both act as implicit AND separators between terms.
 *    Explicit `AND` / `OR` keywords are also accepted.
 *    NOT keyword and `-` prefix both negate a term.
 *
 * Examples of Implied Wrapping for Tags:
 *  - `Tag{}` translates to finding an Entry with a Tag label (where Tag is the graph node label).
 *  - `Tag{preset:*}` translates to finding an Entry that has at least one relation 
 *    to a node with a Tag label that has a preset.
 *  - `Tag{preset:_*}` translates to finding an Entry that has at least one relation 
 *    to a node with a Tag label that has a non-empty preset property.
 *  - `-Tag{preset:*}` translates to finding an Entry that DOES NOT have a relation 
 *    to a node with a Tag label that has a preset value. (The `-` negates existence).
 *  - `-person{preset:*, name:test}` translates to finding an Entry that DOES NOT have 
 *    a relation to a node with a person label that has a preset value AND has a tag name of test.
 */

/**
 * Tokenizes the input string into a stream of tokens.
 */
function tokenize(input) {
  let pos = 0;
  const tokens = [];
  
  while (pos < input.length) {
    const char = input[pos];
    
    // Whitespace (spaces AND newlines) — both are implicit AND separators
    if (/\s/.test(char)) {
      pos++;
      tokens.push({ type: 'SPACE', value: char });
      continue;
    }
    
    // Strings (Quotes)
    if (char === '"' || char === "'") {
      const quote = char;
      let str = '';
      pos++;
      while (pos < input.length && input[pos] !== quote) {
        if (input[pos] === '\\') {
          str += input[pos + 1] || '';
          pos += 2;
        } else {
          str += input[pos];
          pos++;
        }
      }
      pos++; // skip closing quote
      tokens.push({ type: 'STRING', value: str });
      continue;
    }
    
    // Numbers, including negative numbers used in comparisons.
    if (/[0-9]/.test(char) || (char === '-' && pos + 1 < input.length && /[0-9]/.test(input[pos + 1])) || (char === '.' && pos + 1 < input.length && /[0-9]/.test(input[pos + 1]))) {
      let numStr = '';
      if (input[pos] === '-') {
        numStr += input[pos];
        pos++;
      }
      while (pos < input.length && /[0-9.]/.test(input[pos])) {
        numStr += input[pos];
        pos++;
      }
      tokens.push({ type: 'NUMBER', value: Number(numStr) });
      continue;
    }
    
    // Multi-char operators (must be checked before single-char)
    if (input.startsWith('->', pos)) {
      tokens.push({ type: 'OPERATOR', value: '->' });
      pos += 2;
      continue;
    }
    if (input.startsWith('<-', pos)) {
      tokens.push({ type: 'OPERATOR', value: '<-' });
      pos += 2;
      continue;
    }
    if (input.startsWith('--', pos)) {
      tokens.push({ type: 'OPERATOR', value: '--' });
      pos += 2;
      continue;
    }
    if (input.startsWith('<=', pos)) {
      tokens.push({ type: 'OPERATOR', value: '<=' });
      pos += 2;
      continue;
    }
    if (input.startsWith('>=', pos)) {
      tokens.push({ type: 'OPERATOR', value: '>=' });
      pos += 2;
      continue;
    }
    
    // Single char operators
    if (/[=<>:{},.\[\]]/.test(char)) {
      tokens.push({ type: 'OPERATOR', value: char });
      pos++;
      continue;
    }
    
    if (char === '-') {
      tokens.push({ type: 'DASH', value: '-' });
      pos++;
      continue;
    }
    
    // Identifiers and wildcards
    let ident = '';
    while (pos < input.length && !/[\s"'=<>:\-{},.\[\]]/.test(input[pos])) {
      ident += input[pos];
      pos++;
    }
    
    if (ident) {
      const upper = ident.toUpperCase();
      if (upper === 'AND') {
         tokens.push({ type: 'AND', value: 'AND' });
      } else if (upper === 'OR') {
         tokens.push({ type: 'OR', value: 'OR' });
      } else if (upper === 'NOT') {
         tokens.push({ type: 'NOT', value: 'NOT' });
      } else {
         tokens.push({ type: 'IDENTIFIER', value: ident });
      }
    } else {
      // Unknown char, consume it to prevent infinite loops
      if (pos < input.length) {
         tokens.push({ type: 'UNKNOWN', value: input[pos] });
         pos++;
      }
    }
  }
  
  // Post-process tokens to collapse redundant whitespace into a single SPACE
  const cleanTokens = [];
  let lastWasSpace = true; // pretend start is space to drop leading spaces
  for (const t of tokens) {
    if (t.type === 'SPACE') {
      if (!lastWasSpace) {
        cleanTokens.push(t);
        lastWasSpace = true;
      }
    } else {
      cleanTokens.push(t);
      lastWasSpace = false;
    }
  }
  // drop trailing space
  if (cleanTokens.length > 0 && cleanTokens[cleanTokens.length - 1].type === 'SPACE') {
    cleanTokens.pop();
  }
  return cleanTokens;
}

/**
 * Parser translates tokens into AST
 *
 * AST node types:
 *   Query              { queryNode }
 *   NodeMatch          { label, filters, exactLabel }
 *   Negation           { clause }
 *   PathMatch          { left, edge, right }
 *   LogicalExpression  { op, left, right }
 *   PropertyFilter     { key, op, value }
 *   RangeFilter        { key, leftValue, leftOp, rightOp, rightValue }
 *   LogicalPropertyFilter { key, op, logicalOp, values }
 *   ListPropertyFilter { key, op, values }
 */
function parse(tokens) {
  let pos = 0;
  
  function peek(offset = 0) {
    if (pos + offset >= tokens.length) return null;
    return tokens[pos + offset];
  }
  function consume() {
    return tokens[pos++];
  }
  function isEnd() {
    return pos >= tokens.length;
  }
  function skipSpaces() {
    while (peek() && peek().type === 'SPACE') consume();
  }
  const comparisonOps = new Set(['=', ':', '<', '>', '<=', '>=']);
  const inequalityOps = new Set(['<', '>', '<=', '>=']);

  function readPropertyKey(context) {
    const token = peek();
    if (!token || (token.type !== 'IDENTIFIER' && token.type !== 'STRING')) {
      throw new Error(`Expected property key${context ? ` ${context}` : ''}`);
    }
    const key = consume().value.toString();
    if (key.toLowerCase() === 'display_name') {
      throw new Error("'display_name' has been removed; use 'name' instead.");
    }
    return key;
  }

  function readComparisonOperator(context) {
    skipSpaces();
    const token = peek();
    if (!token || token.type !== 'OPERATOR' || !comparisonOps.has(token.value)) {
      throw new Error(`Expected comparison operator${context ? ` ${context}` : ''}`);
    }
    const op = consume().value;
    return op === ':' ? '=' : op;
  }

  function readComparisonValue(key) {
    skipSpaces();
    const token = peek();
    if (!token || (token.type !== 'IDENTIFIER' && token.type !== 'STRING' && token.type !== 'NUMBER')) {
      throw new Error(`Expected value for property '${key}'`);
    }
    return consume().value;
  }

  function parseFilter() {
    skipSpaces();
    // Double inequality: 3 <= Person.age <= 10  OR  10 >= age >= 3
    // The number starts the expression.
    if (peek() && peek().type === 'NUMBER') {
      const leftValue = consume().value;
      const leftOp = readComparisonOperator('after range bound');
      if (!inequalityOps.has(leftOp)) throw new Error('Double inequalities must use <, <=, >, or >=.');
      skipSpaces();

      // Read property key — may be dotted: Person.age
      const identToken = peek();
      if (!identToken || (identToken.type !== 'IDENTIFIER' && identToken.type !== 'STRING')) {
        throw new Error('Expected property key in double inequality');
      }
      const firstIdent = consume().value.toString();
      // Check for dot: Person.age
      let key = firstIdent;
      skipSpaces();
      if (peek() && peek().type === 'OPERATOR' && peek().value === '.') {
        consume(); // consume '.'
        skipSpaces();
        const propToken = peek();
        if (propToken && (propToken.type === 'IDENTIFIER' || propToken.type === 'STRING')) {
          key = `${firstIdent}.${consume().value.toString()}`;
        }
      }

      const rightOp = readComparisonOperator(`after property '${key}'`);
      if (!inequalityOps.has(rightOp)) throw new Error('Double inequalities must use <, <=, >, or >=.');
      const rightValue = readComparisonValue(key);
      if (typeof rightValue !== 'number') throw new Error('Double-inequality bounds must be numeric.');
      return { type: 'RangeFilter', key, leftValue, leftOp, rightOp, rightValue };
    }
    const key = readPropertyKey('inside {}');
    const op = readComparisonOperator(`after property key '${key}'`);

    skipSpaces();
    // List bracket syntax: [val1, val2, ...]
    if (peek() && peek().type === 'OPERATOR' && peek().value === '[') {
      consume(); // consume '['
      const values = [];
      while (!isEnd()) {
        skipSpaces();
        if (peek() && peek().type === 'OPERATOR' && peek().value === ']') {
          consume(); // consume ']'
          break;
        }
        values.push(readComparisonValue(key));
        skipSpaces();
        if (peek() && peek().type === 'OPERATOR' && peek().value === ',') {
          consume(); // consume ','
        } else if (!peek() || peek().type !== 'OPERATOR' || peek().value !== ']') {
          throw new Error(`Expected ',' or ']' in list for property '${key}'`);
        }
      }
      return { type: 'ListPropertyFilter', key, op, values };
    }

    const firstValue = readComparisonValue(key);

    // In-property logical operator chaining: val1 or val2 or val3 / val1 and val2 and val3
    skipSpaces();
    if (peek() && (peek().type === 'OR' || peek().type === 'AND')) {
      const logicalOp = peek().type;
      const values = [firstValue];
      while (peek() && peek().type === logicalOp) {
        consume(); // consume OR or AND
        skipSpaces();
        values.push(readComparisonValue(key));
        skipSpaces();
      }
      return { type: 'LogicalPropertyFilter', key, op, logicalOp, values };
    }

    if (inequalityOps.has(op) && typeof firstValue !== 'number') throw new Error(`Numeric comparison for '${key}' requires a numeric value.`);
    return { type: 'PropertyFilter', key, op, value: firstValue };
  }

  // Expression parsing
  function parseExpression() {
    // skip leading spaces
    skipSpaces();
    if (isEnd()) return null;
    
    let isNegated = false;
    if (peek().type === 'DASH') {
      // Is it a negation or start of edge? 
      const p1 = peek(1);
      const p2 = peek(2);
      if (p1 && p1.type === 'IDENTIFIER' && p2 && p2.type === 'OPERATOR' && (p2.value === '->' || p2.value === '--')) {
        // Edge start, not negation
      } else if (p1 && p1.type === 'OPERATOR' && p1.value === '--') {
        // Edge start
      } else {
        consume(); // consume DASH
        isNegated = true;
      }
    }

    // Support NOT keyword as negation
    if (!isNegated && peek() && peek().type === 'NOT') {
      consume();
      skipSpaces();
      isNegated = true;
    }
    
    let node = parsePrimary();
    
    if (isNegated) {
      node = { type: 'Negation', clause: node };
    }
    
    // After a primary, check for path edges.
    // Loop to handle chained paths: React -CONTAINS-> Array -CONTAINS-> Boolean
    // Each hop is AND-joined and the right-side node of the previous PathMatch
    // becomes the left-side node of the next hop.
    while (true) {
      skipSpaces();
      if (isEnd()) break;
      const next = peek();

      // Is the next token an edge starter?
      const isEdge = next && (
        (next.type === 'OPERATOR' && ['->', '<-', '--'].includes(next.value)) ||
        next.type === 'DASH'
      );
      if (!isEdge) break;

      // Determine which node to use as the left side of the next hop.
      // For a chain A -> B -> C: after A->B, node is PathMatch{left:A, right:B}.
      // The chain anchor is B (node.right).
      const chainLeft = (node.type === 'PathMatch')
        ? node.right
        : (node.type === 'LogicalExpression' && node.right && node.right.type === 'PathMatch')
          ? node.right.right
          : node;

      const nextHop = parsePathMatch(chainLeft);
      // AND-join: entry must satisfy both hops
      node = { type: 'LogicalExpression', op: 'AND', left: node, right: nextHop };
    }

    return node;
  }
  
  function parsePrimary() {
    skipSpaces();
    let token = peek();
    let label = '';
    let quotedLabel = false;

    // ── Top-level double inequality: 3 <= Person.age <= 10 ──
    // Detected when the next token is a NUMBER.
    if (token && token.type === 'NUMBER') {
      const savedPos = pos;
      try {
        const filter = parseFilter();
        // filter.key may be dotted: 'Person.age' — split to extract label
        let filterLabel = '';
        let filterKey = filter.key;
        if (typeof filter.key === 'string' && filter.key.includes('.')) {
          const dotIdx = filter.key.indexOf('.');
          filterLabel = filter.key.substring(0, dotIdx);
          filterKey = filter.key.substring(dotIdx + 1);
        }
        const cleanFilter = { ...filter, key: filterKey };
        return { type: 'NodeMatch', label: filterLabel, filters: [cleanFilter], exactLabel: !!filterLabel };
      } catch (e) {
        pos = savedPos;
        throw e;
      }
    }
    
    if (token && (token.type === 'IDENTIFIER' || token.type === 'STRING' || token.type === 'NUMBER')) {
      quotedLabel = token.type === 'STRING';
      label = consume().value.toString();
      skipSpaces();
      token = peek();
    }

    // ── Dot notation: Label.prop op value ──
    // Handles: Person.weight:150  Person.weight > 150  Person.name:"Alice"
    //          Person.weight:*    Person.weight:_*
    if (label && token && token.type === 'OPERATOR' && token.value === '.') {
      consume(); // consume '.'
      skipSpaces();
      const propToken = peek();
      if (!propToken || (propToken.type !== 'IDENTIFIER' && propToken.type !== 'STRING')) {
        throw new Error(`Expected property name after '${label}.'`);
      }
      const propKey = consume().value.toString();
      if (propKey.toLowerCase() === 'display_name') {
        throw new Error("'display_name' has been removed; use 'name' instead.");
      }
      skipSpaces();

      const opToken = peek();
      if (!opToken || opToken.type !== 'OPERATOR' || !comparisonOps.has(opToken.value)) {
        throw new Error(`Expected comparison operator (:, =, >, <, >=, <=) after '${label}.${propKey}'`);
      }
      const rawOp = consume().value;
      const op = rawOp === ':' ? '=' : rawOp;
      skipSpaces();

      const valToken = peek();
      if (!valToken || (valToken.type !== 'IDENTIFIER' && valToken.type !== 'STRING' && valToken.type !== 'NUMBER')) {
        throw new Error(`Expected value after '${label}.${propKey}${rawOp}'`);
      }
      const val = consume().value;

      if (inequalityOps.has(op) && typeof val !== 'number') {
        throw new Error(`Numeric comparison for '${label}.${propKey}' requires a numeric value.`);
      }

      return {
        type: 'NodeMatch',
        label,
        filters: [{ type: 'PropertyFilter', key: propKey, op, value: val }],
        exactLabel: !!label,
      };
    }
    
    if (token && token.type === 'OPERATOR' && token.value === '{') {
      consume(); // consume '{'
      const filters = [];
      let closed = false;
      
      while (!isEnd()) {
        skipSpaces();
        let next = peek();
        if (next && next.type === 'OPERATOR' && next.value === '}') {
          consume(); // consume '}'
          closed = true;
          break;
        }
        
        filters.push(parseFilter());
        
        skipSpaces();
        next = peek();
        if (next && next.type === 'OPERATOR' && next.value === ',') {
          consume(); // consume ','
        } else if (!next || next.type !== 'OPERATOR' || next.value !== '}') {
          throw new Error("Expected ',' or '}' after property filter.");
        }
      }
      if (!closed) throw new Error("Expected '}' to close property filters.");
      return { type: 'NodeMatch', label, filters, exactLabel: true };
    }
    
    if (!label) {
      if (token) {
        return { type: 'Unknown', value: consume().value };
      }
      throw new Error("Unexpected end of input");
    }
    
    return { type: 'NodeMatch', label, filters: [], quotedLabel };
  }
  
  function parsePathMatch(leftNode) {
    let edge = { type: 'Edge', direction: 'none', label: null };
    
    skipSpaces();
    const t = consume();
    if (t.type === 'OPERATOR' && t.value === '->') {
      edge.direction = 'right';
    } else if (t.type === 'OPERATOR' && t.value === '<-') {
      edge.direction = 'left';
    } else if (t.type === 'OPERATOR' && t.value === '--') {
      edge.direction = 'none';
    } else if (t.type === 'DASH') {
      const rel = consume(); // IDENTIFIER (relationship label)
      if (rel.type !== 'IDENTIFIER') throw new Error("Expected relationship name after '-'");
      edge.label = rel.value;
      const end = consume();
      if (end.type === 'OPERATOR' && end.value === '->') {
        edge.direction = 'right';
      } else if (end.type === 'DASH') {
        edge.direction = 'none';
      } else {
        throw new Error("Invalid edge syntax: expected '->' or '-' after relationship name");
      }
    } else if (t.type === 'OPERATOR' && t.value === '<') {
       const dash1 = consume();
       if (dash1.type !== 'DASH') throw new Error("Expected '-' after '<'");
       const rel = consume();
       if (rel.type !== 'IDENTIFIER') throw new Error("Expected relationship name after '<-'");
       edge.label = rel.value;
       const dash2 = consume();
       if (dash2.type !== 'DASH') throw new Error("Expected '-' after relationship name");
       edge.direction = 'left';
    } else {
      throw new Error(`Unexpected token '${t.value}' when parsing edge`);
    }
    
    skipSpaces();
    const rightNode = parsePrimary();
    
    return { type: 'PathMatch', left: leftNode, edge, right: rightNode };
  }

  let rootNode = null;
  while (!isEnd()) {
    skipSpaces();
    if (isEnd()) break;
    
    let op = 'AND';
    const p = peek();
    if (p && (p.type === 'AND' || p.type === 'OR')) {
      op = consume().type;
      skipSpaces();
    }
    
    const expr = parseExpression();
    if (!expr) break;
    
    if (!rootNode) {
       rootNode = expr;
    } else {
       rootNode = { type: 'LogicalExpression', op, left: rootNode, right: expr };
    }
  }
  
  return { type: 'Query', queryNode: rootNode };
}

/**
 * Compiler translates AST into Cypher query
 */
function compile(ast, mode = 'entry') {
  let whereClauses = [];

  const standardColumns = new Set(['id', 'name', 'shorthand', 'color', 'label', 'disambiguation_id']);
  const propertyKeyMap = { preset: '__preset' };
  const inverseInequality = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };

  function numericPropertyExpression(alias, key, isStandardCol) {
    if (isStandardCol) return `CAST(${alias}.${key} AS DOUBLE)`;
    const escapedKey = key.replace(/'/g, "\\\\'");
    const numericPattern = `"${escapedKey}"\\\\s*:\\\\s*(?:\\\\\\\\[\\\\s*)?(-?[0-9]+\\\\.?[0-9]*)(?:\\\\s*\\\\\\\\])?`;
    const extracted = `regexp_extract(${alias}.properties, '${numericPattern}', 1)`;
    return `CAST(CASE WHEN regexp_matches(${alias}.properties, '${numericPattern}') THEN ${extracted} ELSE '0' END AS DOUBLE)`;
  }

  function buildSingleFilterCondition(filter, alias) {
    const key = filter.key;
    let val = filter.value;
    const op = filter.op;
    const isStandardCol = standardColumns.has(key.toLowerCase());
    const mappedKey = propertyKeyMap[key.toLowerCase()];
    const storageKeys = mappedKey ? [mappedKey, key] : [key];
    if (typeof val !== 'number' && typeof val !== 'string') return 'true';
    if (typeof val !== 'string') {
      if (isStandardCol) return `${numericPropertyExpression(alias, key, true)} ${op} ${val}`;
      return `(${storageKeys.map(storageKey => `${numericPropertyExpression(alias, storageKey, false)} ${op} ${val}`).join(' OR ')})`;
    }
    val = val.trim();
    if (op === '=' && val === '') return isStandardCol ? `(${alias}.${key} IS NULL OR ${alias}.${key} = '')` : `(${storageKeys.map(sk => `NOT (${alias}.properties CONTAINS '"${sk}":')`).join(' AND ')})`;
    if (op === '=' && val === '_*') return isStandardCol ? `(${alias}.${key} IS NOT NULL AND ${alias}.${key} <> '')` : `(${storageKeys.map(sk => `(${alias}.properties CONTAINS '"${sk}":' AND NOT (${alias}.properties CONTAINS '"${sk}":""'))`).join(' OR ')})`;
    if (op === '=' && val === '*') return isStandardCol ? `(${alias}.${key} IS NOT NULL AND ${alias}.${key} <> '')` : `(${storageKeys.map(sk => `${alias}.properties CONTAINS '"${sk}":'`).join(' OR ')})`;
    if (op === '=' && val.startsWith('*') && val.endsWith('*')) {
      const stripped = val.substring(1, val.length - 1);
      const cypherVal = stripped.replace(/'/g, "\\\\'");
      if (isStandardCol) {
        if (key.toLowerCase() === 'name') {
          const colCheck = alias === 'e'
            ? `(toLower(coalesce(${alias}.name, '')) CONTAINS toLower('${cypherVal}') OR toLower(coalesce(${alias}.node_id, '')) CONTAINS toLower('${cypherVal}'))`
            : `(toLower(coalesce(${alias}.name, '')) CONTAINS toLower('${cypherVal}') OR toLower(coalesce(${alias}.shorthand, '')) CONTAINS toLower('${cypherVal}'))`;
          return `(${colCheck} OR toLower(${alias}.properties) CONTAINS toLower('${cypherVal}'))`;
        }
        return `toLower(${alias}.${key}) CONTAINS toLower('${cypherVal}')`;
      }
      const escV = stripped.replace(/[.*+?^${}()|[\]\\]/g, '\\\\\\\\$1');
      return `(${storageKeys.map(sk => {
        const escK = sk.replace(/[.*+?^${}()|[\]\\]/g, '\\\\\\\\$1');
        const regex = `"${escK}"\\\\s*:\\\\s*(?:\\\\\\\\[[^]]*?\\"[^"]*?${escV}[^"]*?\\"[^]]*?\\\\\\\\]|"[^"]*?${escV}[^"]*?")`;
        return `regexp_matches(toLower(${alias}.properties), '${regex.toLowerCase()}')`;
      }).join(' OR ')})`;
    }
    const cypherVal = val.replace(/'/g, "\\\\'");
    if (isStandardCol) {
      if (key.toLowerCase() === 'name') {
        const colCheck = alias === 'e'
          ? `(toLower(coalesce(${alias}.name, '')) ${op} toLower('${cypherVal}') OR toLower(coalesce(${alias}.node_id, '')) ${op} toLower('${cypherVal}'))`
          : `(toLower(coalesce(${alias}.name, '')) ${op} toLower('${cypherVal}') OR toLower(coalesce(${alias}.shorthand, '')) ${op} toLower('${cypherVal}'))`;
        return colCheck;
      }
      return `toLower(${alias}.${key}) ${op} toLower('${cypherVal}')`;
    }
    
    // For exact match on properties JSON, avoid regexp_matches to prevent KùzuDB binder scope bugs.
    // Keep the key and value adjacent for scalars and for the first array item;
    // independent key/value checks allow unrelated properties to create false positives.
    const escVal = cypherVal.toLowerCase();
    return `(${storageKeys.map(sk => {
        const k = sk.replace(/'/g, "\\\\'").toLowerCase();
        return `(toLower(${alias}.properties) CONTAINS '"${k}":"${escVal}"' OR toLower(${alias}.properties) CONTAINS '"${k}": "${escVal}"' OR toLower(${alias}.properties) CONTAINS '"${k}":["${escVal}"' OR toLower(${alias}.properties) CONTAINS '"${k}": ["${escVal}"')`;
    }).join(' OR ')})`;
  }

  function buildFilterConditions(filter, alias) {
    if (filter.type === 'RangeFilter') {
      const leftOp = inverseInequality[filter.leftOp];
      if (!leftOp) throw new Error('Invalid left comparison in double inequality.');
      return [
        buildSingleFilterCondition({ key: filter.key, op: leftOp, value: filter.leftValue }, alias),
        buildSingleFilterCondition({ key: filter.key, op: filter.rightOp, value: filter.rightValue }, alias)
      ];
    }
    if (filter.type === 'LogicalPropertyFilter') {
      const glue = filter.logicalOp === 'OR' ? ' OR ' : ' AND ';
      const subConds = filter.values.map(val => buildSingleFilterCondition({ key: filter.key, op: filter.op, value: val }, alias));
      return subConds.length === 1 ? subConds : [`(${subConds.join(glue)})`];
    }
    if (filter.type === 'ListPropertyFilter') {
      const key = filter.key;
      const isStandardCol = standardColumns.has(key.toLowerCase());
      const mappedKey = propertyKeyMap[key.toLowerCase()];
      const storageKeys = mappedKey ? [mappedKey, key] : [key];

      if (isStandardCol) {
        const subConds = filter.values.map(val => buildSingleFilterCondition({ key, op: filter.op, value: val }, alias));
        return subConds.length === 1 ? subConds : [`(${subConds.join(' AND ')})`];
      }

      const permute = (arr) => {
        if (arr.length <= 1) return [arr];
        const res = [];
        for (let i = 0; i < arr.length; i++) {
          const rest = permute([...arr.slice(0, i), ...arr.slice(i + 1)]);
          for (const sub of rest) res.push([arr[i], ...sub]);
        }
        return res;
      };

      const formatValPattern = (v) => {
        if (typeof v === 'number') return `"?${v}"?`;
        const escaped = String(v).replace(/[\\^$.*+?()[\]{}|]/g, '\\\\$&').replace(/'/g, "\\\\'");
        return `"${escaped}"`;
      };

      const permutations = permute(filter.values);
      const permPatterns = permutations.map(p => p.map(formatValPattern).join('\\\\s*,\\\\s*'));
      const listContentPattern = permPatterns.length === 1 ? permPatterns[0] : `(${permPatterns.join('|')})`;

      const conds = storageKeys.map(sk => {
        const escapedKey = String(sk).replace(/[\\^$.*+?()[\]{}|]/g, '\\\\$&').replace(/'/g, "\\\\'");
        const regex = `"${escapedKey}"\\\\s*:\\\\s*\\\\[\\\\s*${listContentPattern}\\\\s*\\\\]`;
        return `regexp_matches(toLower(${alias}.properties), '${regex.toLowerCase()}')`;
      });

      return conds.length === 1 ? conds : [`(${conds.join(' OR ')})`];
    }
    return [buildSingleFilterCondition(filter, alias)];
  }
  
  function buildWhereCondition(node) {
    if (node.type === 'Negation') {
      return `NOT (${buildWhereCondition(node.clause)})`;
    }    if (node.type === 'NodeMatch') {
      let label = node.label || '';
      if (node.quotedLabel && node.filters.length === 0) {
          return buildSingleFilterCondition({ key: 'name', op: '=', value: label }, 'e');
      }
      if (!label && node.filters.length > 0) {
          const directEntryConditions = node.filters.flatMap(filter => buildFilterConditions(filter, 'e'));
          return directEntryConditions.length ? `(${directEntryConditions.join(' AND ')})` : 'true';
      }
      if (node.filters.length === 0 && !node.exactLabel) {
          const val = label.replace(/'/g, "\\\\'").toLowerCase();
          // Use coalesce to handle NULL name columns (migrated tags may have NULL t.name).
          // Also check the properties JSON blob since some tags store name there rather than
          // as a direct column — this matches the same fallback logic as Tag{name:X} filter.
          return `EXISTS { MATCH (e)-[:TAGGED]->(t:Tag) WHERE toLower(coalesce(t.name,'')) = '${val}' OR toLower(coalesce(t.shorthand,'')) = '${val}' OR (toLower(t.properties) CONTAINS '"name":"${val}"' OR toLower(t.properties) CONTAINS '"name": "${val}"') }`;
      }
      
      let isField = label.toLowerCase() === 'field';
      
      if (!isField) {
          let conds = [];
          for (const filter of node.filters) {
             conds.push(...buildFilterConditions(filter, 't'));
          }
          
          let condsStr = conds.join(' AND ');
          let finalCond = '';
          const lowerNodeLabel = label.toLowerCase();
          if (label && lowerNodeLabel !== 'tag' && lowerNodeLabel !== 'any') {
             // Non-'Tag' label = filter by the t.label property (e.g. Person{}, Place{})
             const escapedLabel = label.replace(/'/g, "\\\\\\'").toLowerCase();
             finalCond = `toLower(t.label) = '${escapedLabel}'`;
             if (condsStr) finalCond += ` AND ${condsStr}`;
          } else {
             // 'Tag{}' or no label: 'Tag' is the Cypher node type, not a name filter.
             // All :TAGGED nodes are already :Tag nodes, so no label condition needed.
             finalCond = condsStr || 'true';
          }
          return `EXISTS { MATCH (e)-[:TAGGED]->(t:Tag) WHERE ${finalCond} }`;
      } else {
          const fieldFilters = node.filters.flatMap(filter => filter.type === 'RangeFilter'
            ? [
                { key: filter.key, op: inverseInequality[filter.leftOp], value: filter.leftValue },
                { key: filter.key, op: filter.rightOp, value: filter.rightValue }
              ]
            : [filter]);
          let fieldExists = fieldFilters.map(filter => {
             const key = filter.key;
             const op = filter.op;
             const buildSingleFieldCond = (val) => {
               let valExpr = typeof val === 'number' ? `CAST(f.value AS DOUBLE)` : `f.value`;
               if (typeof val === 'string') {
                   if (op === '=' && val === '') return `NOT EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' AND f.value <> '' }`;
                   if (op === '=' && val === '_*') return `EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' AND f.value <> '' }`;
                   if (op === '=' && val === '*') return `EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' }`;
                   if (op === '=' && val.startsWith('*') && val.endsWith('*')) {
                       val = val.substring(1, val.length - 1).replace(/'/g, "\\\\'");
                       return `EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' AND toLower(f.value) CONTAINS toLower('${val}') }`;
                   }
                   val = val.replace(/'/g, "\\\\'");
                   return `EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' AND toLower(f.value) ${op} toLower('${val}') }`;
               } else {
                   return `EXISTS { MATCH (e)-[:HAS_FIELD]->(f:Field) WHERE f.key = '${key}' AND ${valExpr} ${op} ${val} }`;
               }
             };

             if (filter.type === 'LogicalPropertyFilter') {
               const glue = filter.logicalOp === 'OR' ? ' OR ' : ' AND ';
               const subConds = filter.values.map(val => buildSingleFieldCond(val));
               return subConds.length === 1 ? subConds[0] : `(${subConds.join(glue)})`;
             }
             if (filter.type === 'ListPropertyFilter') {
               const subConds = filter.values.map(val => buildSingleFieldCond(val));
               return subConds.length === 1 ? subConds[0] : `(${subConds.join(' AND ')})`;
             }
             return buildSingleFieldCond(filter.value);
          });
          if (fieldExists.length === 1) return fieldExists[0];
      }
    }

    if (node.type === 'LogicalExpression') {
        return `(${buildWhereCondition(node.left)} ${node.op} ${buildWhereCondition(node.right)})`;
    }
    
    if (node.type === 'PathMatch') {
       let relCond = '';
       if (node.edge.label) {
           if (node.edge.label === '()') {
               relCond = `(r.rel_type = '()' OR r.rel_type = '') AND (r.entry_id IS NULL OR r.entry_id = e.id)`;
           } else {
               relCond = `r.rel_type = '${node.edge.label}' AND (r.entry_id IS NULL OR r.entry_id = e.id)`;
           }
       } else {
           relCond = `(r.entry_id IS NULL OR r.entry_id = e.id)`;
       }
       
       let matchStr = '';
       
       const buildNodeCond = (nodeAST, alias) => {
           if (nodeAST.type === 'NodeMatch') {
               let label = nodeAST.label || '';
                 if (nodeAST.filters.length === 0 && !nodeAST.exactLabel) {
                     const subj = label.replace(/'/g, "\\\\'").toLowerCase();
                     // coalesce + properties fallback mirrors the entry-mode flat-tag search
                     return `(toLower(coalesce(${alias}.name,'')) = '${subj}' OR toLower(coalesce(${alias}.shorthand,'')) = '${subj}' OR (toLower(${alias}.properties) CONTAINS '"name":"${subj}"' OR toLower(${alias}.properties) CONTAINS '"name": "${subj}"'))`;
                 }
               
               let conds = [];
               for (const filter of nodeAST.filters) {
                  conds.push(...buildFilterConditions(filter, alias));
               }
               
               let condsStr = conds.join(' AND ');
               let finalCond = '';
               const lowerNodeLabelPath = label.toLowerCase();
               if (label && lowerNodeLabelPath !== 'tag') {
                  const escapedLabel = label.replace(/'/g, "\\\\'").toLowerCase();
                  finalCond = `toLower(${alias}.label) = '${escapedLabel}'`;
                  if (condsStr) finalCond += ` AND ${condsStr}`;
               } else {
                  finalCond = condsStr || 'true';
               }
               return `(${finalCond})`;
           } else {
               const subj = (nodeAST.value || '').toString().replace(/'/g, "\\\\'").toLowerCase();
               return `(toLower(coalesce(${alias}.name,'')) = '${subj}' OR toLower(coalesce(${alias}.shorthand,'')) = '${subj}' OR (toLower(${alias}.properties) CONTAINS '"name":"${subj}"' OR toLower(${alias}.properties) CONTAINS '"name": "${subj}"'))`;
           }
       };

       const buildRelCond = (subjNode, attrNode, relType) => {
           let baseCond = `${buildNodeCond(subjNode, 's')} AND ${buildNodeCond(attrNode, 'a')}`;
           if (relType === 'INSTANCE_ATTR') {
               return `WHERE ${baseCond} AND ${relCond}`;
           } else if (relType === 'PERMANENT_ATTR') {
               let permRelCond = 'true';
               if (node.edge.label) {
                   permRelCond = node.edge.label === '()' ? `(r.rel_type = '()' OR r.rel_type = '')` : `r.rel_type = '${node.edge.label}'`;
               }
               return `WHERE ${baseCond} AND ${permRelCond}`;
           } else if (relType === 'IS_A') {
               let isARelCond = 'true';
               if (node.edge.label) {
                   isARelCond = node.edge.label === '()' ? `(r.label = '()' OR r.label = '')` : `r.label = '${node.edge.label}'`;
               }
               return `WHERE ${baseCond} AND ${isARelCond}`;
           }
           return `WHERE ${baseCond}`;
       };
       
       const buildExists = (subjNode, attrNode) => `(EXISTS { MATCH (e)-[:TAGGED]->(s:Tag)-[r:INSTANCE_ATTR]->(a:Tag) ${buildRelCond(subjNode, attrNode, 'INSTANCE_ATTR')} } OR EXISTS { MATCH (e)-[:TAGGED]->(s:Tag)-[r:PERMANENT_ATTR]->(a:Tag) ${buildRelCond(subjNode, attrNode, 'PERMANENT_ATTR')} } OR EXISTS { MATCH (e)-[:TAGGED]->(s:Tag)-[r:IS_A]->(a:Tag) ${buildRelCond(subjNode, attrNode, 'IS_A')} })`;
       
       if (node.edge.direction === 'right') {
           matchStr = buildExists(node.left, node.right);
       } else if (node.edge.direction === 'left') {
           matchStr = buildExists(node.right, node.left);
       } else {
           matchStr = `(${buildExists(node.left, node.right)} OR ${buildExists(node.right, node.left)})`;
       }
       
       return matchStr;
    }
    return '1=1';
  }

  // ── Graph Tag Mode: Apply filters directly to Tag nodes ──────────────────
  if (mode === 'graph_tag') {
    const tagMatches = [];
    function collectTags(node) {
      if (!node) return;
      if (node.type === 'NodeMatch') {
        if (!node.quotedLabel) tagMatches.push(node);
      } else if (node.type === 'LogicalExpression') {
        collectTags(node.left);
        collectTags(node.right);
      } else if (node.type === 'Negation') {
        collectTags(node.clause);
      } else if (node.type === 'PathMatch') {
        collectTags(node.left);
        collectTags(node.right);
      }
    }
    if (ast.queryNode) collectTags(ast.queryNode);

    if (tagMatches.length === 0) return '';

    const conditions = tagMatches.map(node => {
      let conds = [];
      
      const lbl = (node.label || '').toLowerCase();
      
      if (node.filters.length === 0 && !node.exactLabel && lbl && lbl !== 'any' && lbl !== 'tag') {
          const val = lbl.replace(/'/g, "\\\\'").toLowerCase();
          // coalesce + properties fallback + label column for graph_tag mode
          return `(toLower(coalesce(t.name,'')) = '${val}' OR toLower(coalesce(t.shorthand,'')) = '${val}' OR toLower(coalesce(t.label,'')) = '${val}' OR (toLower(t.properties) CONTAINS '"name":"${val}"' OR toLower(t.properties) CONTAINS '"name": "${val}"'))`;
      }
      
      if (lbl === 'any' || lbl === 'tag' || !lbl) {
        // no label filter needed
      } else {
        const escapedLabel = lbl.replace(/'/g, "\\\\'").toLowerCase();
        conds.push(`(toLower(t.label) = '${escapedLabel}' OR toLower(t.name) = '${escapedLabel}' OR toLower(coalesce(t.shorthand,'')) = '${escapedLabel}')`);
      }

      for (const filter of node.filters) {
         conds.push(...buildFilterConditions(filter, 't'));
      }
      
      return conds.length === 0 ? 'true' : `(${conds.join(' AND ')})`;
    });

    const whereClause = conditions.join(' OR ');
    return `MATCH (t:Tag) WHERE ${whereClause} RETURN t.id AS node_id, 'tag' AS canvas_path`;
  }
  
  // ── Entry Modes: default and graph_entry ─────────────────────────────────
  let cypher = 'MATCH (e:Entry)';
  if (ast.queryNode) {
    cypher += ' WHERE ' + buildWhereCondition(ast.queryNode);
  }
  
  if (mode === 'graph_entry') {
    cypher += " RETURN e.id AS node_id, 'entry' AS canvas_path";
  } else {
    cypher += ' RETURN e';
  }
  
  return cypher;
}

module.exports = {
  tokenize,
  parse,
  compile,
  parseQueryLanguage: require("./domain/services/query-language.js").parseQueryLanguage,
  parseQuery: (query) => {
    if (typeof query !== 'string') return '';
    const trimmed = query.trim().toUpperCase();
    if (trimmed.startsWith('MATCH ') || trimmed.startsWith('WITH ') || trimmed.startsWith('RETURN ') || trimmed.startsWith('CALL ')) {
      return query;
    }
    return compile(parse(tokenize(query)), 'entry');
  },
  parseQueryGraphEntry: (query) => {
    if (typeof query !== 'string') return '';
    const trimmed = query.trim().toUpperCase();
    if (trimmed.startsWith('MATCH ') || trimmed.startsWith('WITH ') || trimmed.startsWith('RETURN ') || trimmed.startsWith('CALL ')) {
      return query; // pass raw Cypher through unchanged
    }
    return compile(parse(tokenize(query)), 'graph_entry');
  },
  parseQueryGraphTag: (query) => {
    if (typeof query !== 'string') return '';
    const trimmed = query.trim().toUpperCase();
    if (trimmed.startsWith('MATCH ') || trimmed.startsWith('WITH ') || trimmed.startsWith('RETURN ') || trimmed.startsWith('CALL ')) {
      return ''; // raw cypher already handled by graph_entry
    }
    return compile(parse(tokenize(query)), 'graph_tag');
  },
};
