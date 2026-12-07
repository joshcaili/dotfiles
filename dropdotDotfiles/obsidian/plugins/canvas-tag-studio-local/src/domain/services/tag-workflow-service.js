/** In-memory tag aggregate operations used by the compatibility repository. */
const { presetTagKey, mergeDuplicatePresetTagsData } = require("./preset-tag-duplicate-service.js");
function createTagWorkflowService({ newGraphId: tagStudioNewGraphId, normalizeRelType: tagStudioNormalizeRelType }) {
  class TagWorkflowService {
  _normalizeName(value) {
    return String(value || "").trim();
  }
  _findTagByNameOrAlias(name) {
    const normalized = this._normalizeName(name);
    if (!normalized) {
      return null;
    }
    const lower = normalized.toLowerCase();
    const byName = this.data.tags.find((x) => String(x.name || "").toLowerCase() === lower);
    if (byName) {
      return byName;
    }
    const alias = this.data.tag_aliases.find((x) => String(x.name || "").toLowerCase() === lower);
    if (!alias) {
      return null;
    }
    return this.data.tags.find((x) => x.id === alias.tag_id) || null;
  }
  _findTagById(tagId) {
    if (tagId === null || tagId === void 0) {
      return null;
    }
    return this.data.tags.find((x) => x.id === tagId) || null;
  }
  _ensureTagByName(name) {
    const normalized = this._normalizeName(name);
    if (!normalized) {
      return null;
    }
    let tag = this._findTagByNameOrAlias(normalized);
    if (!tag) {
      tag = {
        id: tagStudioNewGraphId(),
        name: normalized,
        shorthand: null
      };
      this.data.tags.push(tag);
    }
    if (tag.shorthand === void 0) {
      tag.shorthand = null;
    }
    return tag;
  }
  _aliasesForTag(tagId) {
    return this.data.tag_aliases.filter((x) => x.tag_id === tagId).map((x) => x.name);
  }
  _parentIdsForTag(tagId) {
    return this.data.full_graph.edges.filter((x) => x.target_id === tagId && x.relation_type === "is_a").map((x) => x.source_id);
  }
  _childIdsForTag(tagId) {
    return this.data.full_graph.edges.filter((x) => x.source_id === tagId && x.relation_type === "is_a").map((x) => x.target_id);
  }
  _metaTagIdsForTag(tagId) {
    if (!Array.isArray(this.data.tag_meta_tags)) {
      return [];
    }
    return this.data.tag_meta_tags.filter((x) => x.tag_id === tagId).map((x) => x.meta_tag_id);
  }
  _tagsWithMetaTagId(metaId) {
    if (!Array.isArray(this.data.tag_meta_tags)) {
      return [];
    }
    return this.data.tag_meta_tags.filter((x) => x.meta_tag_id === metaId).map((x) => x.tag_id);
  }
  _collectTagAndDescendantIds(tagId) {
    if (tagId === null || tagId === void 0) {
      return /* @__PURE__ */ new Set();
    }
    const visited = /* @__PURE__ */ new Set();
    const queue = [tagId];
    while (queue.length > 0) {
      const currentId = queue.shift();
      if (currentId === null || currentId === void 0 || visited.has(currentId)) {
        continue;
      }
      visited.add(currentId);
      const childIds = this._childIdsForTag(currentId);
      for (const childId of childIds) {
        if (!visited.has(childId)) {
          queue.push(childId);
        }
      }
    }
    return visited;
  }
  _collectCategoryNames(tagId) {
    if (tagId === null || tagId === void 0) return [];
    const categories = /* @__PURE__ */ new Set();
    const visited = /* @__PURE__ */ new Set();
    const tagSelf = this._findTagById(tagId);
    if (false) {categories.add(tagSelf.name);
    }
    const queue = [...this._parentIdsForTag(tagId)];
    while (queue.length > 0) {
      const currentId = queue.shift();
      if (currentId === null || currentId === void 0 || visited.has(currentId)) continue;
      visited.add(currentId);
      const tag = this._findTagById(currentId);
      if (tag) {
        if (false) {
          categories.add(tag.name);
        }
        const parents = this._parentIdsForTag(currentId);
        for (const pId of parents) {
          if (!visited.has(pId)) queue.push(pId);
        }
      }
    }
    return Array.from(categories);
  }
  _resolveTagIdsForSearchTerm(rawTerm) {
    let term = String(rawTerm || "").trim();
    let isDirect = false;
    
    if (term.toLowerCase().startsWith("tags:")) {
      term = term.slice(5).trim();
    }
    if (term.toLowerCase().startsWith("direct:")) {
      isDirect = true;
      term = term.slice(7).trim();
      if (term.toLowerCase().startsWith("tags:")) {
        term = term.slice(5).trim();
      }
    } else if (term.toLowerCase().startsWith("tags:direct:")) {
      isDirect = true;
      term = term.slice(12).trim();
    }

    // Strip quotes
    if (term.length >= 2 && ((term.startsWith('"') && term.endsWith('"')) || (term.startsWith("'") && term.endsWith("'")))) {
      term = term.slice(1, -1).trim();
    }
    
    term = this._normalizeName(term);
    if (!term) {
      return /* @__PURE__ */ new Set();
    }
    const termLower = term.toLowerCase();
    const matchedTag = this._findTagByNameOrAlias(term);
    const directShorthandMatch = this.data.tags.find(
      (x) => String(x.shorthand || "").toLowerCase() === termLower
    ) || null;
    const seedTag = matchedTag || directShorthandMatch;
    if (seedTag) {
      if (isDirect) {
        return new Set([seedTag.id]);
      }
      return this._collectTagAndDescendantIds(seedTag.id);
    }
    const matched = /* @__PURE__ */ new Set();
    for (const tag of this.data.tags) {
      const nameMatch = String(tag.name || "").toLowerCase().includes(termLower);
      const shorthandMatch = String(tag.shorthand || "").toLowerCase().includes(termLower);
      const aliasMatch = this._aliasesForTag(tag.id).some((alias) => String(alias).toLowerCase().includes(termLower));
      if (nameMatch || shorthandMatch || aliasMatch) {
        matched.add(tag.id);
      }
    }
    return matched;
  }
  _tokenizeTagExpression(query) {
    const source = String(query || "");
    const tokens = [];
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "(") {
        tokens.push({ type: "LPAREN", value: ch });
        i++;
        continue;
      }
      if (ch === ")") {
        tokens.push({ type: "RPAREN", value: ch });
        i++;
        continue;
      }
      if (ch === "\"" || ch === "'") {
        const quote = ch;
        i++;
        let value = "";
        while (i < source.length && source[i] !== quote) {
          value += source[i];
          i++;
        }
        if (i < source.length && source[i] === quote) {
          i++;
        }
        tokens.push({ type: "TERM", value });
        continue;
      }
      let word = "";
      while (i < source.length && !/\s|\(|\)/.test(source[i])) {
        word += source[i];
        i++;
      }
      const upper = word.toUpperCase();
      if (upper === "AND" || upper === "OR" || upper === "NOT" || word === "&&" || word === "||") {
        const mapped = word === "&&" ? "AND" : word === "||" ? "OR" : upper;
        tokens.push({ type: mapped, value: mapped });
      } else if ((word.startsWith("!") || word.startsWith("-")) && word.length > 1) {
        tokens.push({ type: "NOT", value: "NOT" });
        tokens.push({ type: "TERM", value: word.slice(1) });
      } else if (word === "!") {
        tokens.push({ type: "NOT", value: "NOT" });
      } else if (word) {
        tokens.push({ type: "TERM", value: word });
      }
    }
    return tokens;
  }
  _toRpn(tokens) {
    const output = [];
    const operators = [];
    const precedence = { OR: 1, AND: 2, NOT: 3 };
    const rightAssociative = { NOT: true };
    for (const token of tokens) {
      if (token.type === "TERM") {
        output.push(token);
        continue;
      }
      if (token.type === "AND" || token.type === "OR" || token.type === "NOT") {
        while (operators.length > 0) {
          const top = operators[operators.length - 1];
          if (!(top.type === "AND" || top.type === "OR" || top.type === "NOT")) {
            break;
          }
          const shouldPop = rightAssociative[token.type]
            ? precedence[token.type] < precedence[top.type]
            : precedence[token.type] <= precedence[top.type];
          if (!shouldPop) {
            break;
          }
          output.push(operators.pop());
        }
        operators.push(token);
        continue;
      }
      if (token.type === "LPAREN") {
        operators.push(token);
        continue;
      }
      if (token.type === "RPAREN") {
        while (operators.length > 0 && operators[operators.length - 1].type !== "LPAREN") {
          output.push(operators.pop());
        }
        if (operators.length > 0 && operators[operators.length - 1].type === "LPAREN") {
          operators.pop();
        }
      }
    }
    while (operators.length > 0) {
      const op = operators.pop();
      if (op.type !== "LPAREN" && op.type !== "RPAREN") {
        output.push(op);
      }
    }
    return output;
  }
  getEntryFileProps(canvasNode) {
    let filename = "";
    let extension = "";
    let isFolder = false;
    
    if (canvasNode.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      filename = (canvasNode.node_id || "").split("/").pop();
      const file = this.app.vault.getAbstractFileByPath(canvasNode.node_id);
      isFolder = file instanceof import_obsidian.TFolder;
      if (!isFolder) {
        const extMatch = /\.([a-z0-9]+)$/i.exec(filename);
        extension = extMatch ? extMatch[1].toLowerCase() : "";
      }
    } else {
      if (canvasNode.node_type === "file") {
        filename = (canvasNode.node_id || "").split("/").pop();
        const extMatch = /\.([a-z0-9]+)$/i.exec(filename);
        extension = extMatch ? extMatch[1].toLowerCase() : "";
        isFolder = false;
      } else if (canvasNode.node_type === "folder") {
        filename = canvasNode.name || canvasNode.node_id || "";
        isFolder = true;
      } else {
        filename = canvasNode.name || canvasNode.node_id || "";
        isFolder = false;
      }
    }
    return { filename, extension, isFolder };
  }
  _evaluateRpnAgainstEntry(rpn, entryTagIds, canvasNode, termSetCache) {
    const stack = [];
    for (const token of rpn) {
      if (token.type === "TERM") {
        const key = token.value.toLowerCase();
        
        // --- Special terms ---
        if (key === "untagged") {
          stack.push(entryTagIds.length === 0);
          continue;
        }
        if (key === "tagged") {
          stack.push(entryTagIds.length > 0);
          continue;
        }
        if (key === "is:folder") {
          const { isFolder } = this.getEntryFileProps(canvasNode);
          stack.push(isFolder);
          continue;
        }
        if (key === "is:file") {
          const { isFolder } = this.getEntryFileProps(canvasNode);
          stack.push(!isFolder);
          continue;
        }
        if (key.startsWith("directpath:")) {
          const pattern = key.slice(11).replace(/^["']|["']$/g, "").trim();
          const itemPath = canvasNode.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL ? canvasNode.node_id : (canvasNode.node_id || "");
          const normalizedItem = String(itemPath || "").trim().replace(/\\/g, "/");
          const normalizedTarget = String(pattern || "").trim().replace(/\\/g, "/");
          let matched = false;
          if (normalizedItem && normalizedTarget && normalizedItem !== normalizedTarget) {
            const idx = normalizedItem.lastIndexOf("/");
            const parent = idx >= 0 ? normalizedItem.slice(0, idx) : "";
            matched = (parent === normalizedTarget);
          }
          stack.push(matched);
          continue;
        }
        if (key.startsWith("path:") || key.startsWith("folder:")) {
          const pattern = (key.startsWith("path:") ? key.slice(5) : key.slice(7)).replace(/^["']|["']$/g, "").trim();
          const itemPath = canvasNode.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL ? canvasNode.node_id : (canvasNode.node_id || "");
          const normalizedItem = String(itemPath || "").trim().replace(/\\/g, "/").toLowerCase();
          const normalizedTarget = String(pattern || "").trim().replace(/\\/g, "/").toLowerCase();
          const matched = normalizedItem.startsWith(normalizedTarget + "/") || normalizedItem === normalizedTarget;
          stack.push(matched);
          continue;
        }
        if (key.startsWith("file:") || key.startsWith("filename:") || key.startsWith("name:")) {
          let pattern = "";
          if (key.startsWith("filename:")) pattern = key.slice(9);
          else if (key.startsWith("name:")) pattern = key.slice(5);
          else pattern = key.slice(5);
          
          // Strip quotes if present
          if (pattern.length >= 2 && ((pattern.startsWith('"') && pattern.endsWith('"')) || (pattern.startsWith("'") && pattern.endsWith("'")))) {
            pattern = pattern.slice(1, -1);
          }
          
          // Get filename from canvasNode (DB format)
          const filename = (canvasNode.name || canvasNode.node_id || "").split("/").pop().toLowerCase();
          stack.push(filename.includes(pattern.toLowerCase()));
          continue;
        }
        if (key.startsWith("filetype:") || key.startsWith("type:")) {
          let pattern = key.startsWith("filetype:") ? key.slice(9) : key.slice(5);
          if (pattern.length >= 2 && ((pattern.startsWith('"') && pattern.endsWith('"')) || (pattern.startsWith("'") && pattern.endsWith("'")))) {
            pattern = pattern.slice(1, -1);
          }
          
          const nodeFile = canvasNode.node_id || "";
          const extMatch = /\.([a-z0-9]+)$/i.exec(nodeFile);
          const extension = extMatch ? extMatch[1].toLowerCase() : "";
          stack.push(extension === pattern.toLowerCase());
          continue;
        }

        if (!termSetCache.has(key)) {
          termSetCache.set(key, this._resolveTagIdsForSearchTerm(token.value));
        }
        const tagSet = termSetCache.get(key);
        let matched = false;
        for (const tagId of entryTagIds) {
          if (tagSet.has(tagId)) {
            matched = true;
            break;
          }
        }
        stack.push(matched);
        continue;
      }
      if (token.type === "NOT") {
        const value = stack.length > 0 ? stack.pop() : false;
        stack.push(!value);
        continue;
      }
      const right = stack.length > 0 ? stack.pop() : false;
      const left = stack.length > 0 ? stack.pop() : false;
      if (token.type === "AND") {
        stack.push(left && right);
      } else if (token.type === "OR") {
        stack.push(left || right);
      }
    }
    return stack.length > 0 ? !!stack[stack.length - 1] : false;
  }
  _searchTagExpression(query, entryFilterFn) {
    const trimmed = String(query || "").trim();
    if (!trimmed) {
      return [];
    }
    const onlyMatch = /^only\s+(.+)$/i.exec(trimmed);
    const hits = [];
    if (onlyMatch) {
      const onlyTerm = onlyMatch[1].trim();
      if (!onlyTerm) {
        return [];
      }
      const allowedTagIds = this._resolveTagIdsForSearchTerm(onlyTerm);
      if (allowedTagIds.size === 0) {
        return [];
      }
      for (const entry of this.data.entries) {
        if (!entryFilterFn(entry)) {
          continue;
        }
        const entryTagIds = this.data.full_graph.edges
          .filter((x) => x.source_id === entry.id && x.relation_type === "()")
          .map((x) => x.target_id);
        if (entryTagIds.length === 0) {
          continue;
        }
        const hasRequired = entryTagIds.some((id) => allowedTagIds.has(id));
        const hasForbidden = entryTagIds.some((id) => !allowedTagIds.has(id));
        if (hasRequired && !hasForbidden) {
          hits.push({
            node_id: entry.node_id,
            canvas_path: entry.canvas_path,
            entry_id: entry.id,
            tag_name: `ONLY ${onlyTerm}`
          });
        }
      }
      return hits;
    }
    if (/^untagged$/i.test(trimmed)) {
      for (const entry of this.data.entries) {
        if (!entryFilterFn(entry)) {
          continue;
        }
        const hasAnyTags = this.data.full_graph.edges.some((x) => x.source_id === entry.id && x.relation_type === "()");
        if (!hasAnyTags) {
          hits.push({
            node_id: entry.node_id,
            canvas_path: entry.canvas_path,
            entry_id: entry.id,
            tag_name: "UNTAGGED"
          });
        }
      }
      return hits;
    }
    const tokens = this._tokenizeTagExpression(trimmed);
    const hasOperators = tokens.some(
      (t) => t.type === "AND" || t.type === "OR" || t.type === "NOT" || t.type === "LPAREN" || t.type === "RPAREN" || 
             (t.type === "TERM" && (
               String(t.value || "").includes(":") ||
               ["untagged", "tagged", "is:file", "is:folder"].includes(String(t.value || "").toLowerCase())
             ))
    );
    if (!hasOperators) {
      return null;
    }
    const rpn = this._toRpn(tokens);
    const termSetCache = /* @__PURE__ */ new Map();
    for (const entry of this.data.entries) {
      if (!entryFilterFn(entry)) {
        continue;
      }
      const entryTagIds = this.data.full_graph.edges
        .filter((x) => x.source_id === entry.id && x.relation_type === "()")
        .map((x) => x.target_id);
      if (this._evaluateRpnAgainstEntry(rpn, entryTagIds, entry, termSetCache)) {
        hits.push({
          node_id: entry.node_id,
          canvas_path: entry.canvas_path,
          entry_id: entry.id,
          tag_name: trimmed
        });
      }
    }
    return hits;
  }
  _decorateTag(tag) {
    if (!tag) {
      return null;
    }
    const parentIds = this._parentIdsForTag(tag.id);
    const childIds = this._childIdsForTag(tag.id);
    const metaTagIds = this._metaTagIdsForTag(tag.id);
    return {
      id: tag.id,
      name: tag.name,
      label: tag.label || null,
      properties: tag.properties ? Object.assign({}, tag.properties) : {},
      shorthand: tag.shorthand || null,
            color: tag.color || null,
      aliases: this._aliasesForTag(tag.id),
      parent_ids: parentIds,
      parent_names: parentIds.map((id) => {
        const parent = this.data.tags.find((x) => x.id === id);
        return parent ? parent.name : String(id);
      }),
      child_ids: childIds,
      child_names: childIds.map((id) => {
        const child = this.data.tags.find((x) => x.id === id);
        return child ? child.name : String(id);
      }),
      meta_tag_ids: metaTagIds,
      meta_tag_names: metaTagIds.map((id) => {
        const meta = this.data.tags.find((x) => x.id === id);
        return meta ? meta.name : String(id);
      }),
      category_names: this._collectCategoryNames(tag.id)
    };
  }
  upsertTagDefinition(tagName, options = {}) {
    let tag;
    const normalizedName = this._normalizeName(tagName);
    const requestedPreset = String(options.preset == null ? "" : options.preset).trim();
    if (requestedPreset) {
      const requestedKey = presetTagKey({ name: normalizedName, preset: requestedPreset });
      tag = this.data.tags.find((candidate) => presetTagKey(candidate) === requestedKey);
      if (!tag) {
        tag = { id: tagStudioNewGraphId(), name: normalizedName, shorthand: null, preset: requestedPreset };
        this.data.tags.push(tag);
      }
    } else if (options.forceNewInstance) {
      tag = {
        id: tagStudioNewGraphId(),
        name: normalizedName,
        shorthand: null,
        preset: null
      };
      this.data.tags.push(tag);
    } else {
      tag = this._ensureTagByName(tagName);
    }

    if (!tag) {
      return null;
    }

    if (Object.prototype.hasOwnProperty.call(options, "shorthand")) {
      const shorthand = this._normalizeName(options.shorthand);
      tag.shorthand = shorthand || null;
    }
    if (Object.prototype.hasOwnProperty.call(options, "aliases")) {
      const aliases = Array.isArray(options.aliases) ? options.aliases : [];
      const normalizedAliases = aliases
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name).toLowerCase());
      this.data.tag_aliases = this.data.tag_aliases.filter((x) => x.tag_id !== tag.id);
      for (const alias of normalizedAliases) {
        if (!this.data.tag_aliases.some((x) => x.tag_id === tag.id && String(x.name).toLowerCase() === alias.toLowerCase())) {
          this.data.tag_aliases.push({ tag_id: tag.id, name: alias });
        }
      }
    }

    if (Object.prototype.hasOwnProperty.call(options, "parent_name") || Object.prototype.hasOwnProperty.call(options, "parent_names")) {
      const parentNamesRaw = [];
      if (Object.prototype.hasOwnProperty.call(options, "parent_name")) {
        parentNamesRaw.push(...String(options.parent_name || "").split(","));
      }
      if (Object.prototype.hasOwnProperty.call(options, "parent_names")) {
        const multi = Array.isArray(options.parent_names) ? options.parent_names : [options.parent_names];
        for (const value of multi) {
          parentNamesRaw.push(...String(value || "").split(","));
        }
      }
      const parentNames = parentNamesRaw
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      for (const parentName of parentNames) {
        const parent = this._ensureTagByName(parentName);
        if (!parent || parent.id === tag.id) {
          continue;
        }
        const alreadyLinked = this.data.full_graph.edges.some(
          (x) => x.source_id === parent.id && x.target_id === tag.id && x.relation_type === "is_a"
        );
        if (!alreadyLinked) {
          this.data.full_graph.edges.push({
            id: 'e_' + Math.random().toString(36).substr(2, 9),
            source_id: parent.id,
            target_id: tag.id,
            relation_type: "is_a",
            properties: {}
          });
        }
      }
    }

    if (Object.prototype.hasOwnProperty.call(options, "child_names") || Object.prototype.hasOwnProperty.call(options, "child_name")) {
      const childNamesRaw = [];
      if (Object.prototype.hasOwnProperty.call(options, "child_name")) {
        childNamesRaw.push(...String(options.child_name || "").split(","));
      }
      if (Object.prototype.hasOwnProperty.call(options, "child_names")) {
        const multi = Array.isArray(options.child_names) ? options.child_names : [options.child_names];
        for (const value of multi) {
          childNamesRaw.push(...String(value || "").split(","));
        }
      }
      const childNames = childNamesRaw
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      for (const childName of childNames) {
        const child = this._ensureTagByName(childName);
        if (!child || child.id === tag.id) {
          continue;
        }
        const alreadyLinked = this.data.full_graph.edges.some(
          (x) => x.source_id === tag.id && x.target_id === child.id && x.relation_type === "is_a"
        );
        if (!alreadyLinked) {
          this.data.full_graph.edges.push({
            id: 'e_' + Math.random().toString(36).substr(2, 9),
            source_id: tag.id,
            target_id: child.id,
            relation_type: "is_a",
            properties: {}
          });
        }
      }
    }

    this._save();
    return this._decorateTag(tag);
  }
  mergeDuplicatePresetTags() {
    const result = mergeDuplicatePresetTagsData(this.data);
    if (result.merged) this._save();
    return result;
  }
  getTagDefinitionById(tagId) {
    const tag = this._findTagById(tagId);
    return this._decorateTag(tag);
  }
  updateTagDefinitionById(tagId, options = {}) {
    const tag = this._findTagById(tagId);
    if (!tag) {
      return null;
    }
    if (Object.prototype.hasOwnProperty.call(options, "name")) {
      const newName = this._normalizeName(options.name);
      if (!newName) {
        return null;
      }
      const duplicate = this.data.tags.find(
        (x) => x.id !== tag.id && String(x.name || "").toLowerCase() === newName.toLowerCase()
      );
      if (duplicate) {
        return null;
      }
      tag.name = newName;
    }
    if (Object.prototype.hasOwnProperty.call(options, "shorthand")) {
      const shorthand = this._normalizeName(options.shorthand);
      tag.shorthand = shorthand || null;
    }
    if (Object.prototype.hasOwnProperty.call(options, "color")) {
      tag.color = options.color || null;
    }
    if (Object.prototype.hasOwnProperty.call(options, "label")) {
      tag.label = options.label || null;
    }
    if (Object.prototype.hasOwnProperty.call(options, "properties")) {
      tag.properties = Object.assign({}, options.properties || {});
    }
    if (Object.prototype.hasOwnProperty.call(options, "aliases")) {
      const aliases = Array.isArray(options.aliases) ? options.aliases : [];
      const normalizedAliases = aliases
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      this.data.tag_aliases = this.data.tag_aliases.filter((x) => x.tag_id !== tag.id);
      for (const alias of normalizedAliases) {
        if (!this.data.tag_aliases.some((x) => x.tag_id === tag.id && String(x.name || "").toLowerCase() === alias.toLowerCase())) {
          this.data.tag_aliases.push({ tag_id: tag.id, name: alias });
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, "parent_names") || Object.prototype.hasOwnProperty.call(options, "parent_name")) {
      const parentNamesRaw = [];
      if (Object.prototype.hasOwnProperty.call(options, "parent_name")) {
        parentNamesRaw.push(...String(options.parent_name || "").split(","));
      }
      if (Object.prototype.hasOwnProperty.call(options, "parent_names")) {
        const multi = Array.isArray(options.parent_names) ? options.parent_names : [options.parent_names];
        for (const value of multi) {
          parentNamesRaw.push(...String(value || "").split(","));
        }
      }
      const parentNames = parentNamesRaw
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      const parentIds = [];
      for (const parentName of parentNames) {
        const parent = this._ensureTagByName(parentName);
        if (!parent || parent.id === tag.id || parentIds.includes(parent.id)) {
          continue;
        }
        parentIds.push(parent.id);
      }
      if (options.parent_mode === "replace") {
        this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.target_id === tag.id && x.relation_type === "is_a"));
      }
      for (const parentId of parentIds) {
        if (!this.data.full_graph.edges.some((x) => x.source_id === parentId && x.target_id === tag.id && x.relation_type === "is_a")) {
          this.data.full_graph.edges.push({
            id: 'e_' + Math.random().toString(36).substr(2, 9),
            source_id: parentId,
            target_id: tag.id,
            relation_type: "is_a",
            properties: {}
          });
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, "child_names") || Object.prototype.hasOwnProperty.call(options, "child_name")) {
      const childNamesRaw = [];
      if (Object.prototype.hasOwnProperty.call(options, "child_name")) {
        childNamesRaw.push(...String(options.child_name || "").split(","));
      }
      if (Object.prototype.hasOwnProperty.call(options, "child_names")) {
        const multi = Array.isArray(options.child_names) ? options.child_names : [options.child_names];
        for (const value of multi) {
          childNamesRaw.push(...String(value || "").split(","));
        }
      }
      const childNames = childNamesRaw
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      const childIds = [];
      for (const childName of childNames) {
        const child = this._ensureTagByName(childName);
        if (!child || child.id === tag.id || childIds.includes(child.id)) {
          continue;
        }
        childIds.push(child.id);
      }
      if (options.child_mode === "replace") {
        this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.source_id === tag.id && x.relation_type === "is_a"));
      }
      for (const childId of childIds) {
        if (!this.data.full_graph.edges.some((x) => x.source_id === tag.id && x.target_id === childId && x.relation_type === "is_a")) {
          this.data.full_graph.edges.push({
            id: 'e_' + Math.random().toString(36).substr(2, 9),
            source_id: tag.id,
            target_id: childId,
            relation_type: "is_a",
            properties: {}
          });
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, "meta_tag_names") || Object.prototype.hasOwnProperty.call(options, "meta_tag_name")) {
      if (!Array.isArray(this.data.tag_meta_tags)) {
        this.data.tag_meta_tags = [];
      }
      const metaNamesRaw = [];
      if (Object.prototype.hasOwnProperty.call(options, "meta_tag_name")) {
        metaNamesRaw.push(...String(options.meta_tag_name || "").split(","));
      }
      if (Object.prototype.hasOwnProperty.call(options, "meta_tag_names")) {
        const multi = Array.isArray(options.meta_tag_names) ? options.meta_tag_names : [options.meta_tag_names];
        for (const value of multi) {
          metaNamesRaw.push(...String(value || "").split(","));
        }
      }
      const metaNames = metaNamesRaw
        .map((x) => this._normalizeName(x))
        .filter((x) => !!x && x.toLowerCase() !== String(tag.name || "").toLowerCase());
      const metaIds = [];
      for (const metaName of metaNames) {
        const meta = this._ensureTagByName(metaName);
        if (!meta || meta.id === tag.id || metaIds.includes(meta.id)) {
          continue;
        }
        metaIds.push(meta.id);
      }
      if (options.meta_mode === "replace") {
        this.data.tag_meta_tags = this.data.tag_meta_tags.filter((x) => x.tag_id !== tag.id);
      }
      for (const metaId of metaIds) {
        if (!this.data.tag_meta_tags.some((x) => x.tag_id === tag.id && x.meta_tag_id === metaId)) {
          this.data.tag_meta_tags.push({ tag_id: tag.id, meta_tag_id: metaId });
        }
      }
    }
    this._save();
    return this._decorateTag(tag);
  }
  deleteTagDefinitionById(tagId) {
    const tag = this._findTagById(tagId);
    if (!tag) {
      return null;
    }
    if (Array.isArray(this.data.tag_entries)) {
      this.data.tag_entries = this.data.tag_entries.filter((row) => String(row && row.tag_id) !== String(tag.id));
    }
    if (Array.isArray(this.data.tag_parents)) {
      this.data.tag_parents = this.data.tag_parents.filter((row) =>
        String(row && row.parent_id) !== String(tag.id) && String(row && row.child_id) !== String(tag.id)
      );
    }
    if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
      this.data.full_graph.edges = this.data.full_graph.edges.filter((row) =>
        String(row && row.source_id) !== String(tag.id) && String(row && row.target_id) !== String(tag.id)
      );
    }
    this.data.tag_aliases = this.data.tag_aliases.filter((x) => x.tag_id !== tag.id);
    if (Array.isArray(this.data.tag_meta_tags)) {
      this.data.tag_meta_tags = this.data.tag_meta_tags.filter((x) => x.tag_id !== tag.id && x.meta_tag_id !== tag.id);
    }
    if (Array.isArray(this.data.tag_compositions)) {
      this.data.tag_compositions = this.data.tag_compositions.filter((x) => x.subject_id !== tag.id && x.attribute_id !== tag.id);
    }
    if (Array.isArray(this.data.tag_permanent_attributes)) {
      this.data.tag_permanent_attributes = this.data.tag_permanent_attributes.filter((x) => x.subject_id !== tag.id && x.attribute_id !== tag.id);
    }
    if (Array.isArray(this.data.tag_entry_attribute_flags)) {
      this.data.tag_entry_attribute_flags = this.data.tag_entry_attribute_flags.filter((x) => x.tag_id !== tag.id);
    }
    this.data.tags = this.data.tags.filter((x) => x.id !== tag.id);
    for (const existingTag of this.data.tags) {
      if (existingTag && existingTag.disambiguation_id === tag.id) {
        existingTag.disambiguation_id = null;
      }
    }
    this._save();
    return { id: tag.id, name: tag.name };
  }
  getTagDefinition(tagName) {
    const tag = this._findTagByNameOrAlias(tagName);
    return this._decorateTag(tag);
  }
  removeTagFromEntry(entryId, tagId) {
    this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.source_id === entryId && x.target_id === tagId && x.relation_type === "()"));
    if (this.data.tag_compositions) {
      this.data.tag_compositions = this.data.tag_compositions.filter(
        (x) => !(x.entry_id === entryId && (x.subject_id === tagId || x.attribute_id === tagId))
      );
    }
    if (Array.isArray(this.data.tag_entry_attribute_flags)) {
      this.data.tag_entry_attribute_flags = this.data.tag_entry_attribute_flags.filter(
        (x) => !(x.entry_id === entryId && x.tag_id === tagId)
      );
    }
    this._save();
  }
  upsertField(entryId, fieldKey, value, fieldType = "TEXT_LINE") {
    if (!entryId || !fieldKey) {
      return false;
    }
    const key = fieldKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (!key) {
      return false;
    }
    this.data.fields = this.data.fields.filter((x) => !(x.entry_id === entryId && x.key === key));
    this.data.fields.push({
      entry_id: entryId,
      key,
      name: fieldKey.trim(),
      type: fieldType,
      value: fieldType === "BOOLEAN" ? (value === true || String(value).toLowerCase() === "true" ? "true" : "false") : String(value || "")
    });
    this._save();
    return true;
  }
  }
  return TagWorkflowService.prototype;
}

module.exports = { createTagWorkflowService };
