const { newNodeProperties, preserveNodeCreatedAt } = require("../node-created-at.js");
const { reconcileInstanceGeneralLinks, publishInstanceLinkChanges } = require("../services/instance-general-link-service.js");
const import_path = require("path");
const import_fs = require("fs");
let import_obsidian;
try {
  import_obsidian = require("obsidian");
} catch (_) {
  import_obsidian = { Notice: class {}, TFolder: class {} };
}
const { DB_VERSION, TAGSTUDIO_VAULT_FILE_SENTINEL, TAGSTUDIO_DEFAULT_REL_TYPE, TAGSTUDIO_DEFAULT_ISA_LABEL } = require("../constants.js");
const { tagStudioNormalizeRelType, tagStudioNormalizeTagEntryLabel, tagStudioSameEntryId } = require("../utils/relation-utils.js");
const { tagStudioNewGraphId } = require("../utils/graph-id.js");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties, CANVAS_DEFAULT_AVATAR_KEY } = require("../utils/entry-avatar.js");
const { isPathInGalleryFolder } = require("../../gallery/gallery-path.js");
const { isGraphNodeImagePath } = require("../utils/graph-node-image.js");
const { ENTRY_NAME_OVERRIDE_KEY, canonicalizeCompatEntryNames, canvasEntriesToClearNames, canvasEntryNameForBackup, entryHasNameOverride, isCanvasEntry, synchronizedEntryName } = require("../utils/entry-name.js");
const { CANVAS_MANUAL_NAMES_RESET_KEY, markLegacyCanvasFileEntries } = require("../utils/entry-name.js");
const { entryVaultFilePath, findCanvasEntry, migrateStandaloneHouseImageEntry, renamedVaultPath, renameEntryManagedFilePaths } = require("../utils/entry-vault-path.js");
const { consolidateHouseImageEntriesData } = require("../services/house/house-image-entry-sync-service.js");
const { applyHouseMigrationCleanupData, applyApprovedMissingEntryDeletionsData, applyReviewedMissingEntryActionsData } = require("../services/house/house-migration-cleanup-service.js");
const { applyHouseFilesystemProjectionData } = require("../services/house/house-filesystem-migration-service.js");
const { applyHouseIconRecoveryData } = require("../services/house/house-icon-recovery-service.js");
const { mergeDuplicatePresetTagsData } = require("../services/preset-tag-duplicate-service.js");
const { renameNamedNodesData } = require("../services/named-node-rename-service.js");
const { renameGlobalRelationsData, deleteGlobalRelationsData, relationName, getGlobalRelations, stripLegacyRelationRegistry } = require("../services/global-relation-rename-service.js");
const { pruneUnusedRelationsData, publishUnusedRelationChanges } = require("../services/unused-relation-cleanup-service.js");

class InlineTagStudioCompatDb {
  constructor(app, pluginId) {
    this.app = app;
    this.pluginId = pluginId;
    this.enabled = true;
    this.fallbackMode = "json";
    this.jsonPath = null;
    this.data = null;
    this._committedRelationUsage = null;
    this._committedDataJson = null;
  }
  initialize() {
    const adapter = this.app.vault.adapter;
    if (adapter && typeof adapter.getBasePath === "function") {
      const basePath = adapter.getBasePath();
      const configDir = this.app.vault.configDir || ".obsidian";
      this.jsonPath = import_path.join(basePath, configDir, "plugins", this.pluginId, "tagstudio_compat.json");
      import_fs.mkdirSync(import_path.dirname(this.jsonPath), { recursive: true });
    }
    this._load();
    this.migrateStandaloneHouseImageNodeIds();
    this._save();
    return true;
  }
  close() {
    this._save();
  }
  _defaultData() {
    return {
      version: DB_VERSION,
      entries: [],
      tags: [],
      fields: [],
      tag_aliases: [],
      tag_entries: [],
      tag_parents: [],
      tag_compositions: [],
      tag_meta_tags: [],
      permanent_attr: [],
      tag_permanent_attributes: [],
      tag_entry_attribute_flags: [],
      full_graph: { labels: ["Tag", "Entry"], nodes: [], edges: [], migrated_legacy_edges: false },
      _metaProperties: { [CANVAS_MANUAL_NAMES_RESET_KEY]: true }
    };
  }
  /** Merge legacy entries+canvas_nodes into one Entry; drop path/filename/suffix. */
  _normalizeData(raw) {
    // The JSON fallback follows the same breaking UUID migration as the
    // LadybugDB store. Legacy counter IDs are deliberately not retained.
    if (raw && Number(raw.version || 0) < 107) return this._defaultData();
    const data = { ...this._defaultData(), ...(raw || {}) };
    const canvasNodes = Array.isArray(raw && raw.canvas_nodes) ? raw.canvas_nodes : [];
    const legacyEntries = Array.isArray(raw && raw.entries) ? raw.entries : [];
    const merged = [];
    const legacyStandaloneName = (entry, canvasPath) => Number(raw && raw.version || 0) < 108 && !isCanvasEntry({ canvas_path: canvasPath })
      ? String(entry && entry.properties && entry.properties.name || "") : "";
    const seen = /* @__PURE__ */ new Set();
    const entryExtras = (entry) => {
      const properties = Object.assign({}, entry && entry.properties || {});
      delete properties.name;
      delete properties.display_name;
      const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(properties);
      delete properties.__tagstudio_avatar;
      if (avatar) properties.avatar = avatar.imagePath;
      return {
        ...(avatar ? { avatar } : {}),
        ...(Object.keys(properties).length ? { properties } : {})
      };
    };

    for (const cn of canvasNodes) {
      const id = String(cn.entry_id != null ? cn.entry_id : cn.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const canvas_path = String(cn.canvas_path || "");
      const node_id = String(cn.node_id || "");
      merged.push({
        id,
        canvas_path,
        node_id,
        node_type: String(cn.node_type || ""),
        name: String(cn.name || cn.display_name || ""),
        ...entryExtras(cn)
      });
    }

    for (const entry of legacyEntries) {
      const id = String(entry.id == null ? "" : entry.id).trim();
      if (!id || seen.has(id)) continue;
      if (entry.canvas_path != null || entry.node_id != null) {
        seen.add(id);
        const canvas_path = String(entry.canvas_path || "");
        const node_id = String(entry.node_id || "");
        merged.push({
          id,
          canvas_path,
          node_id,
          node_type: String(entry.node_type || ""),
          name: String(entry.name || legacyStandaloneName(entry, canvas_path) || entry.display_name || entry.filename || ""),
          ...entryExtras(entry)
        });
        continue;
      }
      const p = String(entry.path || "");
      let canvas_path = "";
      let node_id = "";
      if (p.startsWith("vault:")) {
        canvas_path = TAGSTUDIO_VAULT_FILE_SENTINEL;
        node_id = p.slice("vault:".length);
      } else {
        const hash = p.lastIndexOf("#");
        if (hash >= 0) {
          canvas_path = p.slice(0, hash);
          node_id = p.slice(hash + 1);
        } else {
          node_id = p;
        }
      }
      seen.add(id);
      merged.push({
        id,
        canvas_path,
        node_id,
        node_type: String(entry.suffix || "") === "folder" ? "folder" : String(entry.suffix || ""),
        name: String(entry.name || legacyStandaloneName(entry, canvas_path) || entry.filename || entry.display_name || ""),
        ...entryExtras(entry)
      });
    }

    data.entries = merged.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (!(raw && raw._metaProperties && raw._metaProperties[CANVAS_MANUAL_NAMES_RESET_KEY] === true)) {
      for (const entry of data.entries) if (isCanvasEntry(entry)) entry.name = "";
    }
    data._metaProperties = { ...data._metaProperties, [CANVAS_MANUAL_NAMES_RESET_KEY]: true };
    data.version = DB_VERSION;
    delete data.canvas_nodes;
    
    if (!data.tag_meta_tags) data.tag_meta_tags = [];
    data.full_graph.edges = data.full_graph.edges.map((row) => {
      if (!row || typeof row !== "object" || row.relation_type !== "()") return row;
      const properties = row.properties || {};
      return Object.assign({}, row, { properties: Object.assign({}, properties, { label: tagStudioNormalizeTagEntryLabel(properties.label) }) });
    });
    if (!data.tag_permanent_attributes) data.tag_permanent_attributes = [];
    if (!data.tag_entry_attribute_flags) data.tag_entry_attribute_flags = [];
    const graph = data.full_graph && typeof data.full_graph === "object" ? data.full_graph : {};
    data.full_graph = {
      labels: Array.from(new Set(["Tag", "Entry", ...(Array.isArray(graph.labels) ? graph.labels : [])].map((x) => String(x || "").trim()).filter(Boolean))),
      nodes: Array.isArray(graph.nodes) ? graph.nodes.filter((x) => x && x.id).map((x) => ({ id: String(x.id), labels: Array.from(new Set((Array.isArray(x.labels) ? x.labels : []).map(String).filter(Boolean))), properties: x.properties && typeof x.properties === "object" ? Object.assign({}, x.properties) : {} })) : [],
      edges: Array.isArray(graph.edges) ? graph.edges.filter((x) => x && x.id && x.source_id && x.target_id).map((x) => ({ id: String(x.id), source_id: String(x.source_id), target_id: String(x.target_id), relation_type: String(x.relation_type || ""), properties: x.properties && typeof x.properties === "object" ? Object.assign({}, x.properties) : {} })) : [],
      migrated_legacy_edges: !!graph.migrated_legacy_edges
    };
    for (const row of data.tag_compositions) {
      if (!row || typeof row !== "object") continue;
      row.rel_type = relationName(row.rel_type);
    }
    data.tag_entries = (data.tag_entries || []).map((row) => {
      const properties = Object.assign({}, row.properties || {});
      const direction = row.direction === "incoming" || properties.__direction === "incoming" ? "incoming" : "outgoing";
      delete properties.__direction;
      return { ...row, direction, properties };
    });
    for (const row of data.tag_permanent_attributes) {
      if (!row || typeof row !== "object") continue;
      row.rel_type = relationName(row.rel_type);
    }
    stripLegacyRelationRegistry(data);
    return canonicalizeCompatEntryNames(data);
  }
  /** Remove edges for tags that are composition attributes on that entry. */
  _dematerializeCompositionAttributeTags(data) {
    if (!data || !data.full_graph || !Array.isArray(data.full_graph.edges) || !Array.isArray(data.tag_compositions)) {
      return false;
    }
    if (data.tag_compositions.length === 0 || data.full_graph.edges.length === 0) {
      return false;
    }
    const attrKeys = new Set();
    for (const row of data.tag_compositions) {
      if (!row) continue;
      const entryId = String(row.entry_id == null ? "" : row.entry_id).trim();
      const attrId = String(row.attribute_id == null ? "" : row.attribute_id).trim();
      if (!entryId || !attrId) continue;
      attrKeys.add(`${entryId}:${attrId}`);
    }
    if (attrKeys.size === 0) return false;
    const before = data.full_graph.edges.length;
    data.full_graph.edges = data.full_graph.edges.filter((x) => {
      if (!x || x.relation_type !== "()") return true;
      const entryId = String(x.source_id).trim();
      const tagId = String(x.target_id).trim();
      if (!entryId || !tagId) return true;
      return !attrKeys.has(`${entryId}:${tagId}`);
    });
    return data.full_graph.edges.length !== before;
  }
  _findEntry(canvasPath, nodeId) {
    if (!this.data || !canvasPath || nodeId == null) return null;
    const nid = String(nodeId);
    const bound = findCanvasEntry(this.data.entries, canvasPath, nid);
    if (bound) return bound;

    if (canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
      const migrated = this.data.entries.find((entry) => entry.canvas_path === canvasPath
        && !String(entry.node_id || "")
        && entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL) === nid);
      if (migrated) return migrated;
    }

    return null;
  }
  _entryNodeIdForHit(entry) {
    return entry && entry.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL
      ? entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL)
      : entry && entry.node_id;
  }
  _load() {
    this.data = this._defaultData();
    this._committedRelationUsage = [];
    this._committedDataJson = JSON.stringify(this.data);
    if (!this.jsonPath || !import_fs.existsSync(this.jsonPath)) {
      return;
    }
    let parsed;
    try {
      const raw = import_fs.readFileSync(this.jsonPath, "utf8");
      parsed = JSON.parse(raw);
    } catch (error) {
      this.data = this._defaultData();
      return;
    }
    const sourceEntries = [
      ...(Array.isArray(parsed.entries) ? parsed.entries : []),
      ...(Array.isArray(parsed.canvas_nodes) ? parsed.canvas_nodes : [])
    ];
    const needsReset = !(parsed._metaProperties && parsed._metaProperties[CANVAS_MANUAL_NAMES_RESET_KEY] === true);
    if (needsReset) markLegacyCanvasFileEntries(sourceEntries, this);
    const namesToClear = needsReset ? sourceEntries.filter((entry) => isCanvasEntry(entry) && canvasEntryNameForBackup(entry)) : [];
    if (namesToClear.length) {
      const backupPath = this.jsonPath.replace(/\.json$/, `.canvas-entry-names-pre-v109-${tagStudioNewGraphId()}.json`);
      const snapshot = { version: parsed.version, entries: namesToClear.map((entry) => ({
        id: String(entry.entry_id != null ? entry.entry_id : entry.id),
        canvas_path: String(entry.canvas_path), node_id: String(entry.node_id), name: canvasEntryNameForBackup(entry)
      })) };
      import_fs.writeFileSync(backupPath, JSON.stringify(snapshot, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
      if (JSON.parse(import_fs.readFileSync(backupPath, "utf8")).entries.length !== namesToClear.length) {
        throw new Error("Canvas Entry name backup verification failed");
      }
    }
    this.data = this._normalizeData(parsed);
    this._committedRelationUsage = getGlobalRelations(this.data);
    this._committedDataJson = JSON.stringify(this.data);
  }
  _save(options = {}) {
    if (!this.data) return;
    try { require("../services/graph/graph-history-service.js").assertGraphMutationScope(this); }
    catch (error) { if (this._committedDataJson != null) this.data = JSON.parse(this._committedDataJson); throw error; }
    const committedBefore = this._committedDataJson != null ? JSON.parse(this._committedDataJson) : JSON.parse(JSON.stringify(this.data));
    let staged = JSON.parse(JSON.stringify(this.data));
    if (this.jsonPath) staged = this._normalizeData(staged);
    stripLegacyRelationRegistry(staged);
    const result = reconcileInstanceGeneralLinks(staged, {
      previousData: committedBefore,
      replay: !!options.historySteps || !!this.plugin?._graphHistoryReplaying
    });
    const protectedEntries = require("../services/graph/graph-history-service.js").canvasEntryCleanupScope(this);
    if (protectedEntries) {
      const emptyIds = require("../services/graph/canvas-entry-lifecycle.js").emptiedCanvasEntries(committedBefore, staged, protectedEntries);
      if (emptyIds.size) staged.entries = staged.entries.filter(entry => !emptyIds.has(String(entry.id)));
    }
    staged._metaProperties = { ...staged._metaProperties, __tagstudio_full_graph: staged.full_graph };
    const removed = options.skipUnusedRelationCleanup ? []
      : pruneUnusedRelationsData(this._committedRelationUsage || getGlobalRelations(staged), staged);
    const contents = JSON.stringify(staged, null, 2);
    try {
      if (this.jsonPath) {
        const temporaryPath = `${this.jsonPath}.tmp-${tagStudioNewGraphId()}`;
        try {
          import_fs.writeFileSync(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
          import_fs.renameSync(temporaryPath, this.jsonPath);
        } finally {
          if (import_fs.existsSync(temporaryPath)) import_fs.unlinkSync(temporaryPath);
        }
      }
    } catch (error) {
      if (this._committedDataJson != null) this.data = JSON.parse(this._committedDataJson);
      throw error;
    }
    this.data = staged;
    this._committedRelationUsage = getGlobalRelations(staged);
    this._committedDataJson = contents;
    require("../services/graph/graph-history-service.js").recordCommittedGraphChange(this, committedBefore, staged, "graph edit");
    publishInstanceLinkChanges(this, result);
    if (options.skipUnusedRelationNotification && !this.plugin?._graphHistoryReplaying) require("../services/graph/graph-history-service.js").collectRelationCleanup(this, removed);
    if (!options.skipUnusedRelationNotification) publishUnusedRelationChanges(this, removed);
  }
  exportBackup() {
    if (!this.jsonPath || !this.data) {
      throw new Error("No active database to backup.");
    }
    this.data = this._normalizeData(this.data);
    const date = new Date();
    const isoStr = date.toISOString().replace(/:/g, "-").split(".")[0];
    const backupPath = this.jsonPath.replace(".json", `.backup_${isoStr}.json`);
    import_fs.writeFileSync(backupPath, JSON.stringify(this.data, null, 2), "utf8");
    return import_path.basename(backupPath);
  }
  _basename(filePath) {
    const parts = (filePath || "").split("/");
    return parts[parts.length - 1] || filePath || "node";
  }
  _suffixFromPath(filePath) {
    const name = this._basename(filePath);
    const idx = name.lastIndexOf(".");
    return idx === -1 ? "" : name.slice(idx + 1).toLowerCase();
  }
  _normalizeName(value) {
    return String(value || "").trim();
  }
  _findTagByName(name) {
    const normalized = this._normalizeName(name);
    if (!normalized) {
      return null;
    }
    const lower = normalized.toLowerCase();
    return this.data.tags.find((x) => String(x.name || "").toLowerCase() === lower) || null;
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
    let tag = this._findTagByName(normalized);
    if (!tag) {
      tag = {
        id: tagStudioNewGraphId(),
        name: normalized,
        shorthand: null
      };
      tag.properties = newNodeProperties(tag.properties);
      this.data.tags.push(tag);
    }
    if (tag.shorthand === void 0) {
      tag.shorthand = null;
    }
    return tag;
  }

  _parentIdsForTag(tagId) {
    return (this.data.full_graph?.edges || []).filter(e => e.relation_type === "is_a" && String(e.target_id) === String(tagId)).map(x => String(x.source_id));
  }
  _childIdsForTag(tagId) {
    return (this.data.full_graph?.edges || []).filter(e => e.relation_type === "is_a" && String(e.source_id) === String(tagId)).map(x => String(x.target_id));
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
    const matchedTag = this._ensureTagByName(term);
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
      if (nameMatch || shorthandMatch) {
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
        const entryTagIds = (this.data.full_graph?.edges || [])
          .filter((x) => x.relation_type === "()" && String(x.source_id) === String(entry.id))
          .map((x) => String(x.target_id));
        if (entryTagIds.length === 0) {
          continue;
        }
        const hasRequired = entryTagIds.some((id) => allowedTagIds.has(id));
        const hasForbidden = entryTagIds.some((id) => !allowedTagIds.has(id));
        if (hasRequired && !hasForbidden) {
          hits.push({
            node_id: this._entryNodeIdForHit(entry),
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
        const hasAnyTags = (this.data.full_graph?.edges || []).some((x) => x.relation_type === "()" && String(x.source_id) === String(entry.id));
        if (!hasAnyTags) {
          hits.push({
            node_id: this._entryNodeIdForHit(entry),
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
      const entryTagIds = (this.data.full_graph?.edges || [])
        .filter((x) => x.relation_type === "()" && String(x.source_id) === String(entry.id))
        .map((x) => String(x.target_id));
      if (this._evaluateRpnAgainstEntry(rpn, entryTagIds, entry, termSetCache)) {
        hits.push({
          node_id: this._entryNodeIdForHit(entry),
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
    return {
      id: tag.id,
      name: tag.name,
      label: tag.label || null,
      properties: tag.properties ? Object.assign({}, tag.properties) : {},
      shorthand: tag.shorthand || null,
            color: tag.color || null,
      aliases: [],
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
      meta_tag_ids: [],
      meta_tag_names: [],
      category_names: this._collectCategoryNames(tag.id)
    };
  }
  ensureEntryForNode(canvasPath, node) {
    if (!canvasPath || !node || !node.id) {
      return null;
    }
    const existing = this._findEntry(canvasPath, node.id);
    if (existing) {
      const housePath = this.housePath || (this.plugin && this.plugin.housePath);
      const targetPath = node.type === "file" ? (node.file || node.id) : null;
      const isStandaloneHouseImage = canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL
        && housePath && targetPath && isPathInGalleryFolder(targetPath, housePath) && isGraphNodeImagePath(targetPath);
      const nextNodeId = isStandaloneHouseImage ? "" : String(node.id);
      const nextType = node.type || existing.node_type || "";
      const nextName = isCanvasEntry(existing) ? String(existing.name || "") : synchronizedEntryName(existing, node.displayName, node.id);
      if (existing.canvas_path === canvasPath && existing.node_id === nextNodeId && existing.node_type === nextType
        && existing.name === nextName && (!isStandaloneHouseImage || existing.properties?.node_file === String(targetPath))) return existing.id;
      existing.canvas_path = canvasPath;
      existing.node_id = isStandaloneHouseImage ? "" : String(node.id);
      existing.node_type = node.type || existing.node_type || "";
      if (isStandaloneHouseImage) existing.properties = Object.assign({}, existing.properties || {}, { node_file: String(targetPath) });
      existing.name = nextName;
      this._save();
      return existing.id;
    }
    const entryId = tagStudioNewGraphId();
    const housePath = this.housePath || (this.plugin && this.plugin.housePath);
    const targetPath = node.type === "file" ? (node.file || node.id) : (canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL ? node.id : null);
    const isHouseImage = housePath && targetPath
      && isPathInGalleryFolder(targetPath, housePath)
      && isGraphNodeImagePath(targetPath);
    const isStandaloneHouseImage = isHouseImage && canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL;

    const newEntry = {
      id: entryId,
      canvas_path: canvasPath,
      node_id: isStandaloneHouseImage ? "" : String(node.id),
      node_type: node.type || "",
      name: ""
    };

    if (isHouseImage) {
      const defaultAvatar = {
        imagePath: targetPath,
        crop: { x: 0, y: 0, width: 1, height: 1 },
        shape: "circle"
      };
      newEntry.avatar = defaultAvatar;
      newEntry.properties = writeEntryAvatarProperties({}, defaultAvatar);
      if (/\.canvas$/i.test(canvasPath)) newEntry.properties[CANVAS_DEFAULT_AVATAR_KEY] = targetPath;
      if (isStandaloneHouseImage) newEntry.properties.node_file = String(targetPath);
    }

    newEntry.properties = newNodeProperties(newEntry.properties);
    this.data.entries.push(newEntry);
    this._save();
    return entryId;
  }
  createGraphEntry(name) {
    const entryName = String(name || "").trim();
    const id = tagStudioNewGraphId();
    this.data.entries.push({ id, canvas_path: "", node_id: id, node_type: "graph", name: entryName, properties: newNodeProperties() });
    this._save();
    return { id, name: entryName };
  }
  ensureVaultFileEntry(vaultPath, suffix = null, options = {}) {
    const normalized = String(vaultPath || "").trim();
    if (!normalized) {
      return null;
    }
    const file = this.app.vault.getAbstractFileByPath(normalized);
    const isFolder = file instanceof import_obsidian.TFolder || !!(file && file.children);
    const nodeType = isFolder ? "folder" : "file";

    let existing = this._findEntry(TAGSTUDIO_VAULT_FILE_SENTINEL, normalized);
    const housePath = this.housePath || (this.plugin && this.plugin.housePath);
    const isHouseImage = housePath
      && isPathInGalleryFolder(normalized, housePath)
      && isGraphNodeImagePath(normalized);
    if (!existing && isHouseImage) {
      const avatarMatches = (this.data.entries || []).filter((entry) => {
        const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
        return avatar && String(avatar.imagePath) === normalized;
      });
      if (avatarMatches.length === 1) existing = avatarMatches[0];
    }
    if (existing) {
      const previous = JSON.stringify(existing);
      existing.node_type = nodeType || existing.node_type || "";
      existing.name = synchronizedEntryName(existing, this._basename(normalized), normalized);
      if (housePath && isPathInGalleryFolder(normalized, housePath) && isGraphNodeImagePath(normalized)) {
        const defaultAvatar = {
          imagePath: normalized,
          crop: { x: 0, y: 0, width: 1, height: 1 },
          shape: "circle"
        };
        const hasAvatar = normalizeEntryAvatar(existing.avatar) || entryAvatarFromProperties(existing.properties);
        existing.properties = Object.assign({}, existing.properties || {}, { node_file: normalized });
        if (!hasAvatar) {
          existing.avatar = defaultAvatar;
          existing.properties = writeEntryAvatarProperties(existing.properties, defaultAvatar);
        }
        existing.node_id = "";
        existing.canvas_path = TAGSTUDIO_VAULT_FILE_SENTINEL;
      }
      if (!options.skipSave && JSON.stringify(existing) !== previous) this._save();
      return existing.id;
    }
    const entryId = tagStudioNewGraphId();
    const newEntry = {
      id: entryId,
      canvas_path: TAGSTUDIO_VAULT_FILE_SENTINEL,
      node_id: isHouseImage ? "" : normalized,
      node_type: nodeType,
      name: ""
    };

    if (isHouseImage) {
      const defaultAvatar = {
        imagePath: normalized,
        crop: { x: 0, y: 0, width: 1, height: 1 },
        shape: "circle"
      };
      newEntry.avatar = defaultAvatar;
      newEntry.properties = writeEntryAvatarProperties({}, defaultAvatar);
      newEntry.properties.node_file = normalized;
    }

    newEntry.properties = newNodeProperties(newEntry.properties);
    this.data.entries.push(newEntry);
    if (!options.skipSave) this._save();
    return entryId;
  }
  ensureVaultFileEntries(vaultPaths) {
    const paths = Array.from(new Set((vaultPaths || []).map((path) => String(path || "").trim()).filter(Boolean)));
    if (!paths.length) return [];
    const ids = paths.map((path) => this.ensureVaultFileEntry(path, null, { skipSave: true }));
    this._save();
    return ids;
  }
  consolidateHouseImageEntries(vaultPaths) {
    const result = consolidateHouseImageEntriesData(this.data, this.housePath || (this.plugin && this.plugin.housePath), vaultPaths);
    if (result.canonicalized || result.removed) this._save();
    return result;
  }

  applyHouseMigrationCleanupPlan(plan) {
    if (!plan || !plan.canApply || !this.data) return false;
    applyHouseMigrationCleanupData(this.data, plan);
    this._save();
    return true;
  }

  applyApprovedMissingHouseEntryDeletions(report, approvedEntryIds) {
    if (!report || !Array.isArray(approvedEntryIds) || !this.data) return false;
    const result = applyApprovedMissingEntryDeletionsData(this.data, report, approvedEntryIds);
    this._save();
    return result;
  }

  applyReviewedMissingHouseEntryActions(report, actions) {
    if (!report || !Array.isArray(actions) || !this.data) return false;
    const result = applyReviewedMissingEntryActionsData(this.data, report, actions);
    this._save();
    return result;
  }

  applyHouseFilesystemProjection(plan) {
    if (!applyHouseFilesystemProjectionData(this.data, plan)) return false;
    this._save();
    return true;
  }
  applyHouseCliProjection(projectedData) {
    if (!projectedData || typeof projectedData !== "object" || !Array.isArray(projectedData.entries)) return false;
    const before = this.data;
    this.data = JSON.parse(JSON.stringify(projectedData));
    try {
      this._save();
      return true;
    } catch (error) {
      this.data = before;
      throw error;
    }
  }
  applyHouseIconRecovery(plan) {
    if (!plan || !plan.canApply) return false;
    const before = this.data;
    const after = JSON.parse(JSON.stringify(before));
    if (!applyHouseIconRecoveryData(after, plan)) return false;
    this.data = after;
    try {
      this._save();
      return true;
    } catch (error) {
      this.data = before;
      throw error;
    }
  }

  onRename(oldPath, newPath, options = {}) {
    if (!this.data) return false;
    let changed = false;
    const preserveEntryNameIds = new Set((options && options.preserveEntryNameIds || []).map(String));
    const oldPrefix = oldPath + "/";
    const newPrefix = newPath + "/";
    for (const entry of this.data.entries) {
      if (entry.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL) {
        const currentPath = entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL);
        const nextPath = renamedVaultPath(currentPath, oldPath, newPath);
        if (nextPath !== currentPath) {
          if (String(entry.node_id || "")) {
            entry.node_id = nextPath;
          } else {
            const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
            entry.properties = Object.assign({}, entry.properties || {}, { node_file: nextPath });
            if (avatar && avatar.imagePath === currentPath) {
              const nextAvatar = Object.assign({}, avatar, { imagePath: nextPath });
              entry.avatar = nextAvatar;
              entry.properties = writeEntryAvatarProperties(entry.properties, nextAvatar);
            }
          }
          if (entry.name && currentPath === oldPath && !preserveEntryNameIds.has(String(entry.id)) && !entryHasNameOverride(entry)) entry.name = this._basename(newPath);
          changed = true;
        }
      } else {
        if (entry.canvas_path === oldPath) {
          entry.canvas_path = newPath;
          changed = true;
        } else if (entry.canvas_path.startsWith(oldPrefix)) {
          entry.canvas_path = newPrefix + entry.canvas_path.slice(oldPrefix.length);
          changed = true;
        }
      }
      if (renameEntryManagedFilePaths(entry, oldPath, newPath)) changed = true;
      }
    if (changed) {
      this._save();
    }
    return changed;
  }

  getEntryDetails(canvasPath, nodeId) {
    const entry = this._findEntry(canvasPath, nodeId);
    if (!entry) {
      return null;
    }
    // Native tagged relationships live in tag_entries, separate from graph edges.
    // Joins imported from Ladybug can retain a different primitive ID
    // representation (for example, "7" vs 7). Treat them as the same Entry
    // so regular canvas cards keep showing their persisted tags.
    const tagIds = new Set(
      (this.data.tag_entries || [])
        .filter((row) => tagStudioSameEntryId(row.entry_id, entry.id))
        .map((row) => String(row.tag_id))
    );
    const tagIdSet = new Set((this.data.tags || []).map((tag) => String(tag.id)));
    const fullGraph = this.data.full_graph && typeof this.data.full_graph === "object" ? this.data.full_graph : {};
    for (const edge of fullGraph.edges || []) {
      const sourceId = String(edge && edge.source_id || "");
      const targetId = String(edge && edge.target_id || "");
      if (tagStudioSameEntryId(sourceId, entry.id) && tagIdSet.has(targetId)) tagIds.add(targetId);
      if (tagStudioSameEntryId(targetId, entry.id) && tagIdSet.has(sourceId)) tagIds.add(sourceId);
    }
    const rawTags = this.data.tags
      .filter((tag) => tagIds.has(String(tag.id)))
      .map((tag) => this._decorateTag(tag))
      .filter(Boolean);

    const tags = rawTags;

    const fields = this.data.fields.filter((x) => x.entry_id === entry.id).map((x) => ({ key: x.key, name: x.name, type: x.type, value: x.value }));
    const vaultFilePath = entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL);
    const derivedPath = entry.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL
      ? `vault:${vaultFilePath}`
      : `${entry.canvas_path}#${entry.node_id}`;
    const derivedFilename = entry.name || this._basename(vaultFilePath || entry.node_id);
    const derivedSuffix = entry.node_type === "folder"
      ? "folder"
      : this._suffixFromPath(vaultFilePath || entry.node_id) || entry.node_type || "";
    const entryAvatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
    return {
      entry: {
        id: entry.id,
        canvas_path: entry.canvas_path,
        node_id: entry.node_id,
        node_type: entry.node_type,
        name: entry.name,
        properties: Object.assign({}, entry.properties || {}),
        ...(entryAvatar ? { avatar: entryAvatar } : {}),
        path: derivedPath,
        filename: derivedFilename,
        suffix: derivedSuffix
      },
      tags,
      fields
    };
  }
  addTagToEntry(entryId, tagName) {
    if (!entryId || !tagName) {
      return null;
    }
    if (tagName.includes(":")) {
      new import_obsidian.Notice("Tags cannot contain colons (:).");
      return null;
    }
    let normalized = tagName.trim();
    if (!normalized) {
      return null;
    }

    const tag = this._ensureTagByName(normalized);
    if (!tag) {
      return null;
    }
    const hasJoin = (this.data.full_graph?.edges || []).some((x) => x.relation_type === "()" && String(x.source_id) === String(entryId) && String(x.target_id) === String(tag.id));
    if (!hasJoin) {
      if (!this.data.full_graph) this.data.full_graph = { edges: [] };
      if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
      this.data.full_graph.edges.push({ id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`, source_id: String(entryId), target_id: String(tag.id), relation_type: "()", properties: { label: "()" } });
    }

    this._save();
    return this._decorateTag(tag);
  }
  transferEntrySubgraph(sourceId, destinationId) {
    if (!this.data || !this.data.full_graph || !Array.isArray(this.data.full_graph.edges)) return false;
    let changed = false;
    const existingKeys = new Set(
      this.data.full_graph.edges
        .filter(row => row.relation_type === "()" && String(row.source_id) === String(destinationId))
        .map(row => `${row.target_id}|${row.properties?.relationType || row.properties?.label || "()"}`)
    );
    const nextEdges = [];
    for (const row of this.data.full_graph.edges) {
      if (row.relation_type === "()" && String(row.source_id) === String(sourceId)) {
        const key = `${row.target_id}|${row.properties?.relationType || row.properties?.label || "()"}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          row.source_id = String(destinationId);
          nextEdges.push(row);
        }
        changed = true;
      } else {
        nextEdges.push(row);
      }
    }
    this.data.full_graph.edges = nextEdges;
    if (changed) this._save();
    return changed;
  }

  addTagToEntryById(entryId, tagId) {
    if (!entryId || !tagId) {
      return null;
    }
    const hasJoin = (this.data.full_graph?.edges || []).some((x) => x.relation_type === "()" && String(x.source_id) === String(entryId) && String(x.target_id) === String(tagId));
    if (!hasJoin) {
      if (!this.data.full_graph) this.data.full_graph = { edges: [] };
      if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
      this.data.full_graph.edges.push({ id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`, source_id: String(entryId), target_id: String(tagId), relation_type: "()", properties: { label: "()", relationType: "()" } });
      this._save();
      return true;
    }
    return false;
  }
  _resolveAttributeTagRef(attributeNameOrId) {
    const existing = this._findTagById(attributeNameOrId);
    if (existing) return existing;
    return this._ensureTagByName(attributeNameOrId);
  }

  _cascadeDeletePermanentSubtree(tagId, visited) {
    if (visited.has(tagId)) {
      return;
    }
    visited.add(tagId);
    const childIds = (this.data.tag_permanent_attributes || [])
      .filter((x) => x.subject_id === tagId)
      .map((x) => x.attribute_id);
    if (this.data.tag_permanent_attributes) {
      this.data.tag_permanent_attributes = this.data.tag_permanent_attributes.filter((x) => x.subject_id !== tagId);
    }
    for (const childId of childIds) {
      this._cascadeDeletePermanentSubtree(childId, visited);
    }
  }





  getKnownRelTypes() {
    const set = new Set([
      TAGSTUDIO_DEFAULT_REL_TYPE,
      "has_state",
      "stores_array",
      "has_image",
      "stores",
      "uses"
    ]);
    for (const row of this.data.tag_compositions || []) {
      set.add(tagStudioNormalizeRelType(row.rel_type));
    }
    for (const row of this.data.tag_permanent_attributes || []) {
      set.add(tagStudioNormalizeRelType(row.rel_type));
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  _isAttributeDescendant(entryId, ancestorId, maybeDescendantId, visited = new Set()) {
    if (ancestorId === null || ancestorId === void 0 || maybeDescendantId === null || maybeDescendantId === void 0) {
      return false;
    }
    if (ancestorId === maybeDescendantId) {
      return true;
    }
    if (visited.has(ancestorId)) {
      return false;
    }
    visited.add(ancestorId);
    const childIds = [];
    if (entryId && Array.isArray(this.data.tag_compositions)) {
      for (const row of this.data.tag_compositions) {
        if (row.entry_id === entryId && row.subject_id === ancestorId) {
          childIds.push(row.attribute_id);
        }
      }
    }
    if (Array.isArray(this.data.tag_permanent_attributes)) {
      for (const row of this.data.tag_permanent_attributes) {
        if (row.subject_id === ancestorId) {
          childIds.push(row.attribute_id);
        }
      }
    }
    for (const childId of childIds) {
      if (childId === maybeDescendantId || this._isAttributeDescendant(entryId, childId, maybeDescendantId, visited)) {
        return true;
      }
    }
    return false;
  }
  _moveAttributeRowInList(rows, isMovedRow, newRow, toSubjectId, beforeAttributeId, sameGroupFn) {
    const withoutMoved = [];
    let found = false;
    for (const row of rows) {
      if (isMovedRow(row)) {
        found = true;
        continue;
      }
      withoutMoved.push(row);
    }
    if (!found) {
      return null;
    }
    let insertAt = withoutMoved.length;
    if (beforeAttributeId != null) {
      const beforeIdx = withoutMoved.findIndex(
        (row) => sameGroupFn(row, toSubjectId) && row.attribute_id === beforeAttributeId
      );
      if (beforeIdx >= 0) {
        insertAt = beforeIdx;
      } else {
        for (let i = withoutMoved.length - 1; i >= 0; i--) {
          if (sameGroupFn(withoutMoved[i], toSubjectId)) {
            insertAt = i + 1;
            break;
          }
        }
        if (insertAt === withoutMoved.length) {
          // no siblings yet — find first index after any prior unrelated content; append is fine
          insertAt = withoutMoved.length;
        }
      }
    } else {
      for (let i = withoutMoved.length - 1; i >= 0; i--) {
        if (sameGroupFn(withoutMoved[i], toSubjectId)) {
          insertAt = i + 1;
          break;
        }
      }
    }
    withoutMoved.splice(insertAt, 0, newRow);
    return withoutMoved;
  }
  moveInstanceAttribute(entryId, attributeId, fromSubjectId, toSubjectId, beforeAttributeId = null) {
    if (!entryId || attributeId === null || attributeId === void 0 || fromSubjectId === null || fromSubjectId === void 0 || toSubjectId === null || toSubjectId === void 0) {
      return false;
    }
    if (attributeId === toSubjectId) {
      return false;
    }
    if (this._isAttributeDescendant(entryId, attributeId, toSubjectId)) {
      return false;
    }
    
    const existing = this.data.tag_compositions.find(
      (x) => x.entry_id === entryId && x.subject_id === fromSubjectId && x.attribute_id === attributeId
    );
    if (!existing) {
      return false;
    }
    if (
      fromSubjectId !== toSubjectId &&
      this.data.tag_compositions.some(
        (x) => x.entry_id === entryId && x.subject_id === toSubjectId && x.attribute_id === attributeId
      )
    ) {
      return false;
    }
    const next = this._moveAttributeRowInList(
      this.data.tag_compositions,
      (row) => row.entry_id === entryId && row.subject_id === fromSubjectId && row.attribute_id === attributeId,
      {
        entry_id: entryId,
        subject_id: toSubjectId,
        attribute_id: attributeId,
        rel_type: tagStudioNormalizeRelType(existing.rel_type)
      },
      toSubjectId,
      beforeAttributeId,
      (row, subjectId) => row.entry_id === entryId && row.subject_id === subjectId
    );
    if (!next) {
      return false;
    }
    this.data.tag_compositions = next;
    this._save();
    return true;
  }
  movePermanentAttribute(attributeId, fromSubjectId, toSubjectId, beforeAttributeId = null, entryId = null) {
    if (attributeId === null || attributeId === void 0 || fromSubjectId === null || fromSubjectId === void 0 || toSubjectId === null || toSubjectId === void 0) {
      return false;
    }
    if (attributeId === toSubjectId) {
      return false;
    }
    if (this._isAttributeDescendant(entryId, attributeId, toSubjectId)) {
      return false;
    }
    if (!Array.isArray(this.data.tag_permanent_attributes)) {
      this.data.tag_permanent_attributes = [];
    }
    const existing = this.data.tag_permanent_attributes.find(
      (x) => x.subject_id === fromSubjectId && x.attribute_id === attributeId
    );
    if (!existing) {
      return false;
    }
    if (
      fromSubjectId !== toSubjectId &&
      this.data.tag_permanent_attributes.some(
        (x) => x.subject_id === toSubjectId && x.attribute_id === attributeId
      )
    ) {
      return false;
    }
    const next = this._moveAttributeRowInList(
      this.data.tag_permanent_attributes,
      (row) => row.subject_id === fromSubjectId && row.attribute_id === attributeId,
      {
        subject_id: toSubjectId,
        attribute_id: attributeId,
        rel_type: tagStudioNormalizeRelType(existing.rel_type)
      },
      toSubjectId,
      beforeAttributeId,
      (row, subjectId) => row.subject_id === subjectId
    );
    if (!next) {
      return false;
    }
    this.data.tag_permanent_attributes = next;
    this._save();
    return true;
  }
  getPermanentAttributesForTag(subjectTagId) {
    if (subjectTagId === null || subjectTagId === void 0 || !Array.isArray(this.data.tag_permanent_attributes)) {
      return [];
    }
    return this.data.tag_permanent_attributes
      .filter((x) => x.subject_id === subjectTagId)
      .map((x) => this._decorateTag(this._findTagById(x.attribute_id)))
      .filter(Boolean);
  }
  isTagShownInAttributes(entryId, tagId) {
    if (!entryId || tagId === null || tagId === void 0 || !Array.isArray(this.data.tag_entry_attribute_flags)) {
      return false;
    }
    return this.data.tag_entry_attribute_flags.some((x) => x.entry_id === entryId && x.tag_id === tagId);
  }
  setTagShownInAttributes(entryId, tagId, shown) {
    if (!entryId || tagId === null || tagId === void 0) {
      return;
    }
    if (!Array.isArray(this.data.tag_entry_attribute_flags)) {
      this.data.tag_entry_attribute_flags = [];
    }
    const has = this.data.tag_entry_attribute_flags.some((x) => x.entry_id === entryId && x.tag_id === tagId);
    if (shown && !has) {
      this.data.tag_entry_attribute_flags.push({ entry_id: entryId, tag_id: tagId });
    } else if (!shown && has) {
      this.data.tag_entry_attribute_flags = this.data.tag_entry_attribute_flags.filter(
        (x) => !(x.entry_id === entryId && x.tag_id === tagId)
      );
    }
    this._save();
  }
  /**
   * Promote an attribute to an Attributes top-level tag on this entry (swap with its parent).
   * Inverts A→B to B→A, then moves B's former children under A so A→B→C becomes B→A→C.
   */
  promoteAttributeToTopLevel(entryId, attributeId, fromSubjectId, scope = "instance") {
    if (!entryId || attributeId === null || attributeId === void 0 || fromSubjectId === null || fromSubjectId === void 0) {
      return false;
    }
    if (attributeId === fromSubjectId) {
      return false;
    }
    
    if (!Array.isArray(this.data.tag_permanent_attributes)) {
      this.data.tag_permanent_attributes = [];
    }

    let removed = false;
    let promotedRelType = TAGSTUDIO_DEFAULT_REL_TYPE;
    if (scope === "permanent") {
      const prior = this.data.tag_permanent_attributes.find(
        (x) => x.subject_id === fromSubjectId && x.attribute_id === attributeId
      );
      if (prior) {
        promotedRelType = tagStudioNormalizeRelType(prior.rel_type);
      }
      const before = this.data.tag_permanent_attributes.length;
      this.data.tag_permanent_attributes = this.data.tag_permanent_attributes.filter(
        (x) => !(x.subject_id === fromSubjectId && x.attribute_id === attributeId)
      );
      removed = this.data.tag_permanent_attributes.length !== before;
    } else {
      const prior = this.data.tag_compositions.find(
        (x) => x.entry_id === entryId && x.subject_id === fromSubjectId && x.attribute_id === attributeId
      );
      if (prior) {
        promotedRelType = tagStudioNormalizeRelType(prior.rel_type);
      }
      const before = this.data.tag_compositions.length;
      this.data.tag_compositions = this.data.tag_compositions.filter(
        (x) => !(x.entry_id === entryId && x.subject_id === fromSubjectId && x.attribute_id === attributeId)
      );
      removed = this.data.tag_compositions.length !== before;
    }
    if (!removed) {
      return false;
    }

    // Promoted attribute becomes the applied root. Former parent becomes a
    // composition attribute — no Entry-[:TAGGED] for it.
    if (!(this.data.full_graph?.edges || []).some((x) => x.relation_type === "()" && String(x.source_id) === String(entryId) && String(x.target_id) === String(attributeId))) {
      if (!this.data.full_graph) this.data.full_graph = { edges: [] };
      if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
      this.data.full_graph.edges.push({ id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`, source_id: String(entryId), target_id: String(attributeId), relation_type: "()", properties: { label: "()" } });
    }
    this.data.full_graph.edges = this.data.full_graph.edges.filter(
      (x) => !(x.relation_type === "()" && String(x.source_id) === String(entryId) && String(x.target_id) === String(fromSubjectId))
    );

    if (!Array.isArray(this.data.tag_entry_attribute_flags)) {
      this.data.tag_entry_attribute_flags = [];
    }
    // Promoted attribute becomes an Attributes root; former parent leaves the root list if it was one.
    if (!this.data.tag_entry_attribute_flags.some((x) => x.entry_id === entryId && x.tag_id === attributeId)) {
      this.data.tag_entry_attribute_flags.push({ entry_id: entryId, tag_id: attributeId });
    }
    this.data.tag_entry_attribute_flags = this.data.tag_entry_attribute_flags.filter(
      (x) => !(x.entry_id === entryId && x.tag_id === fromSubjectId)
    );

    // Invert: old parent is now an instance attribute of the promoted tag.
    const hasInverted = this.data.tag_compositions.some(
      (x) => x.entry_id === entryId && x.subject_id === attributeId && x.attribute_id === fromSubjectId
    );
    if (!hasInverted) {
      this.data.tag_compositions.push({
        entry_id: entryId,
        subject_id: attributeId,
        attribute_id: fromSubjectId,
        rel_type: promotedRelType
      });
    }

    // Rotation: move B's former children under A so A→B→C becomes B→A→C (not B→A and B→C).
    const instanceChildren = (this.data.tag_compositions || [])
      .filter((x) => x.entry_id === entryId && x.subject_id === attributeId && x.attribute_id !== fromSubjectId);
    for (const childRow of instanceChildren) {
      const childId = childRow.attribute_id;
      if (childId === attributeId || childId === fromSubjectId) {
        continue;
      }
      // Avoid cycles: don't attach a descendant of A that would loop (child is ancestor of fromSubject via promoted path is fine;
      // skip if child === something that makes A→child where child is attributeId).
      if (this._isAttributeDescendant(entryId, childId, fromSubjectId)) {
        // child is an ancestor of A — attaching A→child would cycle
        continue;
      }
      this.data.tag_compositions = this.data.tag_compositions.filter(
        (x) => !(x.entry_id === entryId && x.subject_id === attributeId && x.attribute_id === childId)
      );
      const alreadyUnderA = this.data.tag_compositions.some(
        (x) => x.entry_id === entryId && x.subject_id === fromSubjectId && x.attribute_id === childId
      );
      if (!alreadyUnderA) {
        this.data.tag_compositions.push({
          entry_id: entryId,
          subject_id: fromSubjectId,
          attribute_id: childId,
          rel_type: tagStudioNormalizeRelType(childRow.rel_type)
        });
      }
    }

    const permanentChildren = (this.data.tag_permanent_attributes || [])
      .filter((x) => x.subject_id === attributeId && x.attribute_id !== fromSubjectId);
    for (const childRow of permanentChildren) {
      const childId = childRow.attribute_id;
      if (childId === attributeId || childId === fromSubjectId) {
        continue;
      }
      if (this._isAttributeDescendant(entryId, childId, fromSubjectId)) {
        continue;
      }
      this.data.tag_permanent_attributes = this.data.tag_permanent_attributes.filter(
        (x) => !(x.subject_id === attributeId && x.attribute_id === childId)
      );
      const alreadyUnderA = this.data.tag_permanent_attributes.some(
        (x) => x.subject_id === fromSubjectId && x.attribute_id === childId
      );
      if (!alreadyUnderA) {
        this.data.tag_permanent_attributes.push({
          subject_id: fromSubjectId,
          attribute_id: childId,
          rel_type: tagStudioNormalizeRelType(childRow.rel_type)
        });
      }
    }

    this._save();
    return true;
  }
  _buildAttributeNode(entryId, tagId, visited, depth) {
    const MAX_DEPTH = 25;
    if (depth >= MAX_DEPTH) {
      return [];
    }
    const children = [];
    if (entryId) {
      const instanceComps = (this.data.tag_compositions || []).filter(
        (x) => x.entry_id === entryId && x.subject_id === tagId
      );
      for (const comp of instanceComps) {
        if (visited.has(comp.attribute_id)) {
          continue;
        }
        const attrTag = this._decorateTag(this._findTagById(comp.attribute_id));
        if (!attrTag) {
          continue;
        }
        const nextVisited = new Set(visited);
        nextVisited.add(comp.attribute_id);
        children.push({
          tag: attrTag,
          scope: "instance",
          rel_type: tagStudioNormalizeRelType(comp.rel_type),
          children: this._buildAttributeNode(entryId, comp.attribute_id, nextVisited, depth + 1)
        });
      }
    }
    const permanentRows = (this.data.tag_permanent_attributes || []).filter((x) => x.subject_id === tagId);
    for (const row of permanentRows) {
      if (visited.has(row.attribute_id)) {
        continue;
      }
      const attrTag = this._decorateTag(this._findTagById(row.attribute_id));
      if (!attrTag) {
        continue;
      }
      const nextVisited = new Set(visited);
      nextVisited.add(row.attribute_id);
      children.push({
        tag: attrTag,
        scope: "permanent",
        rel_type: tagStudioNormalizeRelType(row.rel_type),
        children: this._buildAttributeNode(entryId, row.attribute_id, nextVisited, depth + 1)
      });
    }
    return children;
  }
  getEntityAttributeTree(canvasPath, nodeId) {
    const details = this.getEntryDetails(canvasPath, nodeId);
    if (!details) {
      return [];
    }
    const entry = this._findEntry(canvasPath, nodeId);
    const entryId = entry ? entry.id : null;
    const entityTags = details.tags.filter((t) => this.isTagShownInAttributes(entryId, t.id));
    return entityTags.map((subjectTag) => ({
      subjectTag,
      children: this._buildAttributeNode(entryId, subjectTag.id, /* @__PURE__ */ new Set([subjectTag.id]), 0)
    }));
  }
  upsertTagDefinition(tagName, options = {}) {
    const { resolveTagSelectionIdentity } = require("../services/tag-selection-identity.js");
    const identity = resolveTagSelectionIdentity(this.data.tags, tagName, options, tagStudioNewGraphId);
    if (!identity) return null;
    const normalizedName = identity.name;
    const requestedPreset = identity.preset;
    let tag = identity.existing;
    if (!tag) {
      tag = { id: identity.id, name: normalizedName, shorthand: null, preset: requestedPreset || null };
      tag.properties = newNodeProperties(tag.properties);
      this.data.tags.push(tag);
    }

    if (tag.shorthand === undefined) tag.shorthand = null;

    if (Object.prototype.hasOwnProperty.call(options, "shorthand")) {
      const shorthand = this._normalizeName(options.shorthand);
      tag.shorthand = shorthand || null;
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
        const alreadyLinked = (this.data.full_graph?.edges || []).some(
          (x) => x.relation_type === "is_a" && String(x.source_id) === String(parent.id) && String(x.target_id) === String(tag.id)
        );
        if (!alreadyLinked) {
          if (!this.data.full_graph) this.data.full_graph = { edges: [] };
          if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
          this.data.full_graph.edges.push({
            id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            source_id: String(parent.id),
            target_id: String(tag.id),
            relation_type: "is_a",
            properties: { label: TAGSTUDIO_DEFAULT_ISA_LABEL, relationType: TAGSTUDIO_DEFAULT_ISA_LABEL }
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
        const alreadyLinked = (this.data.full_graph?.edges || []).some(
          (x) => x.relation_type === "is_a" && String(x.source_id) === String(tag.id) && String(x.target_id) === String(child.id)
        );
        if (!alreadyLinked) {
          if (!this.data.full_graph) this.data.full_graph = { edges: [] };
          if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
          this.data.full_graph.edges.push({
            id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            source_id: String(tag.id),
            target_id: String(child.id),
            relation_type: "is_a",
            properties: { label: TAGSTUDIO_DEFAULT_ISA_LABEL, relationType: TAGSTUDIO_DEFAULT_ISA_LABEL }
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
  clearAllEntryNameValues() {
    const { backupEntryNameValues, clearEntryNameValues } = require("../services/entry-name-reset.js");
    const backup = backupEntryNameValues(this);
    const before = this.data;
    this.data = JSON.parse(JSON.stringify(before));
    clearEntryNameValues(this.data);
    try { this._save({ atomic: true }); }
    catch (error) { this.data = before; throw error; }
    return backup;
  }
  deleteGlobalRelation(name) {
    const before = this.data;
    const staged = JSON.parse(JSON.stringify(before));
    const result = deleteGlobalRelationsData(staged, name);
    if (!result.ok) return result;
    this.data = staged;
    try { this._save({ atomic: true, skipUnusedRelationCleanup: true }); }
    catch (error) { this.data = before; throw error; }
    return result;
  }
  renameGlobalRelation(oldName, name) {
    const before = this.data;
    const staged = JSON.parse(JSON.stringify(before));
    const result = renameGlobalRelationsData(staged, oldName, name);
    if (!result.ok) return result;
    this.data = staged;
    try { this._save({ atomic: true, skipUnusedRelationCleanup: true }); }
    catch (error) { this.data = before; throw error; }
    return result;
  }
  renameNamedNode(reference, name, updates = {}) {
    const before = this.data;
    const staged = JSON.parse(JSON.stringify(before));
    const result = renameNamedNodesData(staged, reference, name, updates);
    if (!result.ok) return result;
    this.data = staged;
    try {
      this._save({ atomic: true });
    } catch (error) {
      this.data = before;
      throw error;
    }
    return result;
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
      tag.properties = preserveNodeCreatedAt(tag.properties, options.properties);
    }
    if (Object.prototype.hasOwnProperty.call(options, "preset")) {
      tag.preset = String(options.preset ?? "").trim() || null;
      delete tag.__preset;
      tag.properties = Object.assign({}, tag.properties || {});
      delete tag.properties.__preset;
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
        if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
          this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.relation_type === "is_a" && String(x.target_id) === String(tag.id)));
        }
      }
      for (const parentId of parentIds) {
        const alreadyLinked = (this.data.full_graph?.edges || []).some((x) => x.relation_type === "is_a" && String(x.source_id) === String(parentId) && String(x.target_id) === String(tag.id));
        if (!alreadyLinked) {
          if (!this.data.full_graph) this.data.full_graph = { edges: [] };
          if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
          this.data.full_graph.edges.push({
            id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            source_id: String(parentId),
            target_id: String(tag.id),
            relation_type: "is_a",
            properties: { label: TAGSTUDIO_DEFAULT_ISA_LABEL, relationType: TAGSTUDIO_DEFAULT_ISA_LABEL }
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
        if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
          this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.relation_type === "is_a" && String(x.source_id) === String(tag.id)));
        }
      }
      for (const childId of childIds) {
        const alreadyLinked = (this.data.full_graph?.edges || []).some((x) => x.relation_type === "is_a" && String(x.source_id) === String(tag.id) && String(x.target_id) === String(childId));
        if (!alreadyLinked) {
          if (!this.data.full_graph) this.data.full_graph = { edges: [] };
          if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
          this.data.full_graph.edges.push({
            id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            source_id: String(tag.id),
            target_id: String(childId),
            relation_type: "is_a",
            properties: { label: TAGSTUDIO_DEFAULT_ISA_LABEL, relationType: TAGSTUDIO_DEFAULT_ISA_LABEL }
          });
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
    const tag = this._ensureTagByName(tagName);
    return this._decorateTag(tag);
  }
  removeTagFromEntry(entryId, tagId) {
    let changed = false;
    if (Array.isArray(this.data.tag_entries)) {
      const before = this.data.tag_entries.length;
      this.data.tag_entries = this.data.tag_entries.filter((row) =>
        !(String(row && row.entry_id) === String(entryId) && String(row && row.tag_id) === String(tagId))
      );
      changed = this.data.tag_entries.length !== before;
    }
    if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
      const before = this.data.full_graph.edges.length;
      this.data.full_graph.edges = this.data.full_graph.edges.filter((x) => !(x.relation_type === "()" && String(x.source_id) === String(entryId) && String(x.target_id) === String(tagId)));
      changed = changed || this.data.full_graph.edges.length !== before;
    }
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
    return changed;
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
  searchTags(nameQuery, limit = 50, canvasPath = null) {
    // Meta tags no longer exist; a stray "meta:" token is stripped rather than
    // used to filter results.
    const metaTokenPattern = /meta:(?:"([^"]*)"|(\S+))/gi;
    const rawQuery = String(nameQuery || "").replace(metaTokenPattern, " ");
    const query = rawQuery.trim().toLowerCase();
    let allowedTagIds = null;
    if (canvasPath) {
      const entryIds = new Set(this.data.entries.filter((x) => x.canvas_path === canvasPath).map((x) => x.id));
      allowedTagIds = new Set((this.data.full_graph?.edges || []).filter((x) => x.relation_type === "()" && entryIds.has(x.source_id)).map((x) => String(x.target_id)));
    }
    return this.data.tags.filter((tag) => {
      if (allowedTagIds && !allowedTagIds.has(tag.id)) {
        return false;
      }
      if (!query) {
        return true;
      }
      const nameMatch = String(tag.name || "").toLowerCase().includes(query);
      const shorthandMatch = String(tag.shorthand || "").toLowerCase().includes(query);
      return nameMatch || shorthandMatch;
    }).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))).slice(0, limit).map((tag) => this._decorateTag(tag));
  }
  // searchCanvasEntries and searchAllCanvasEntries are kept as synchronous in-memory
  // fallbacks used when the Neo4j driver is unavailable. The primary search path
  // goes through plugin.searchEntries → db.searchEntriesLive (Cypher, async).
  searchCanvasEntries(canvasPath, query) {
    if (!canvasPath) {
      return [];
    }
    const trimmed = (query || "").trim();
    if (!trimmed) {
      return [];
    }
    const fieldMatch = /^field:([^=]+)=(.*)$/i.exec(trimmed);
    if (fieldMatch) {
      const fieldKey = fieldMatch[1].trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      const valueLike = fieldMatch[2].trim().toLowerCase();
      const hits = [];
      for (const field of this.data.fields) {
        if (field.key !== fieldKey || !String(field.value || "").toLowerCase().includes(valueLike)) {
          continue;
        }
        const entry = this.data.entries.find((x) => x.id === field.entry_id && x.canvas_path === canvasPath);
        if (entry) {
          hits.push({
            node_id: this._entryNodeIdForHit(entry),
            canvas_path: entry.canvas_path,
            entry_id: field.entry_id,
            field_key: field.key,
            field_value: field.value
          });
        }
      }
      return hits;
    }
    const expressionHits = this._searchTagExpression(trimmed, (canvasNode) => canvasNode.canvas_path === canvasPath);
    if (expressionHits) {
      return expressionHits;
    }
    const queryLike = trimmed.toLowerCase();
    const matchedTag = this._ensureTagByName(trimmed);
    const directShorthandMatch = this.data.tags.find(
      (x) => String(x.shorthand || "").toLowerCase() === queryLike
    ) || null;
    const seedTag = matchedTag || directShorthandMatch;
    const descendantTagIds = seedTag ? this._collectTagAndDescendantIds(seedTag.id) : null;
    const hits = [];
    for (const join of (this.data.full_graph?.edges || []).filter(e => e.relation_type === "()")) {
      const tag = this.data.tags.find((x) => x.id === join.target_id);
      if (!tag) {
        continue;
      }
      if (descendantTagIds) {
        if (!descendantTagIds.has(tag.id)) {
          continue;
        }
      } else {
        const shorthandMatch = String(tag.shorthand || "").toLowerCase().includes(queryLike);
        if (!String(tag.name || "").toLowerCase().includes(queryLike) &&  !shorthandMatch) {
          continue;
        }
      }
      const entry = this.data.entries.find((x) => x.id === join.source_id && x.canvas_path === canvasPath);
      if (entry) {
        hits.push({
          node_id: this._entryNodeIdForHit(entry),
          canvas_path: entry.canvas_path,
          entry_id: join.source_id,
          tag_name: tag.name
        });
      }
    }
    return hits;
  }
  searchAllCanvasEntries(query) {
    const trimmed = (query || "").trim();
    if (!trimmed) {
      return [];
    }
    const fieldMatch = /^field:([^=]+)=(.*)$/i.exec(trimmed);
    if (fieldMatch) {
      const fieldKey = fieldMatch[1].trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      const valueLike = fieldMatch[2].trim().toLowerCase();
      const hits = [];
      for (const field of this.data.fields) {
        if (field.key !== fieldKey || !String(field.value || "").toLowerCase().includes(valueLike)) {
          continue;
        }
        const entry = this.data.entries.find((x) => x.id === field.entry_id);
        if (entry) {
          hits.push({
            node_id: this._entryNodeIdForHit(entry),
            canvas_path: entry.canvas_path,
            entry_id: field.entry_id,
            field_key: field.key,
            field_value: field.value
          });
        }
      }
      return hits;
    }
    const expressionHits = this._searchTagExpression(trimmed, () => true);
    if (expressionHits) {
      return expressionHits;
    }
    const queryLike = trimmed.toLowerCase();
    const matchedTag = this._ensureTagByName(trimmed);
    const directShorthandMatch = this.data.tags.find(
      (x) => String(x.shorthand || "").toLowerCase() === queryLike
    ) || null;
    const seedTag = matchedTag || directShorthandMatch;
    const descendantTagIds = seedTag ? this._collectTagAndDescendantIds(seedTag.id) : null;
    const hits = [];
    for (const join of (this.data.full_graph?.edges || []).filter(e => e.relation_type === "()")) {
      const tag = this.data.tags.find((x) => x.id === join.target_id);
      if (!tag) {
        continue;
      }
      if (descendantTagIds) {
        if (!descendantTagIds.has(tag.id)) {
          continue;
        }
      } else {
        const shorthandMatch = String(tag.shorthand || "").toLowerCase().includes(queryLike);
        if (!String(tag.name || "").toLowerCase().includes(queryLike) &&  !shorthandMatch) {
          continue;
        }
      }
      const entry = this.data.entries.find((x) => x.id === join.source_id);
      if (entry) {
        hits.push({
          node_id: this._entryNodeIdForHit(entry),
          canvas_path: entry.canvas_path,
          entry_id: join.source_id,
          tag_name: tag.name
        });
      }
    }
    return hits;
  }
  // ── Graph-editor extensions ───────────────────────────────────────────────
  updateTagLabel(tagId, label) {
    const tag = this._findTagById(tagId);
    if (!tag) return false;
    tag.label = label || "";
    this._save();
    return true;
  }
  deleteEntryById(entryId) {
    const id = String(entryId);
    if (!this.data.entries.some((entry) => String(entry.id) === id)) return false;
    this.data.entries = this.data.entries.filter((entry) => String(entry.id) !== id);
    if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
      this.data.full_graph.edges = this.data.full_graph.edges.filter((row) => !(row.relation_type === "()" && String(row.source_id) === id));
    }
    this.data.fields = this.data.fields.filter((row) => String(row.entry_id) !== id);
    this.data.tag_entries = (this.data.tag_entries || []).filter((row) => String(row.entry_id) !== id);
    this.data.tag_compositions = (this.data.tag_compositions || []).filter((row) => String(row.entry_id) !== id);
    this.data.tag_entry_attribute_flags = (this.data.tag_entry_attribute_flags || []).filter((row) => String(row.entry_id) !== id);
    const fullGraph = this.data.full_graph;
    if (fullGraph && typeof fullGraph === "object") {
      fullGraph.nodes = (fullGraph.nodes || []).filter((node) => String(node && node.id) !== id);
      fullGraph.edges = (fullGraph.edges || []).filter((edge) => String(edge && edge.source_id) !== id && String(edge && edge.target_id) !== id);
    }
    this._save();
    return true;
  }
  updateEntryById(entryId, updates = {}) {
    const entry = this.data.entries.find((item) => String(item.id) === String(entryId));
    if (!entry) return false;
    if (Object.prototype.hasOwnProperty.call(updates, "name")) {
      entry.name = String(updates.name || "");
    }
    if (Object.prototype.hasOwnProperty.call(updates, "properties")) {
      const preservedSystemProperties = Object.fromEntries(Object.entries(entry.properties || {})
        .filter(([key]) => key === "node_file" || key === "avatar" || key === ENTRY_NAME_OVERRIDE_KEY
          || key === CANVAS_DEFAULT_AVATAR_KEY || key.startsWith("__tagstudio_avatar_")));
      const properties = preserveNodeCreatedAt(entry.properties, Object.assign({}, preservedSystemProperties, updates.properties || {}));
      delete properties.name;
      delete properties.display_name;
      const migratedAvatar = entryAvatarFromProperties(properties);
      let resolvedAvatar = migratedAvatar || normalizeEntryAvatar(entry.avatar);
      // If both the supplied properties and the in-memory entry.avatar are null,
      // attempt to recover the avatar from the canonical House image path.
      // This handles the case where an earlier buggy save stripped the avatar;
      // without this guard, a custom-property save would permanently cement the loss.
      if (!resolvedAvatar) {
        const housePath = this.housePath || (this.plugin && this.plugin.housePath);
        const entryPath = entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL);
        if (housePath && entry.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL
            && isPathInGalleryFolder(entryPath, housePath)
            && isGraphNodeImagePath(entryPath)) {
          resolvedAvatar = { imagePath: entryPath, crop: { x: 0, y: 0, width: 1, height: 1 }, shape: "rect" };
        }
      }
      entry.properties = writeEntryAvatarProperties(properties, resolvedAvatar);
      if (resolvedAvatar && !normalizeEntryAvatar(entry.avatar)) entry.avatar = resolvedAvatar;
      else if (migratedAvatar) entry.avatar = migratedAvatar;
    }
    if (Object.prototype.hasOwnProperty.call(updates, "avatar")) {
      const avatar = normalizeEntryAvatar(updates.avatar);
      entry.properties = writeEntryAvatarProperties(entry.properties, avatar);
      delete entry.properties[CANVAS_DEFAULT_AVATAR_KEY];
      if (avatar) entry.avatar = avatar; else delete entry.avatar;
    }
    this._save();
    return true;
  }
  updateEntryProperties(entryId, properties) {
    return this.updateEntryById(entryId, { properties });
  }
  updateEntryAvatar(entryId, avatar) {
    return this.updateEntryById(entryId, { avatar });
  }
  repairMissingHouseEntryAvatars() {
    const housePath = this.housePath || (this.plugin && this.plugin.housePath);
    if (!housePath) return 0;
    let repaired = 0;
    for (const entry of this.data.entries || []) {
      const entryPath = entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL);
      if (!entry || entry.canvas_path !== TAGSTUDIO_VAULT_FILE_SENTINEL
        || !isPathInGalleryFolder(entryPath, housePath)
        || !isGraphNodeImagePath(entryPath)
        || normalizeEntryAvatar(entry.avatar)
        || entryAvatarFromProperties(entry.properties)) continue;
      const avatar = {
        imagePath: entryPath,
        crop: { x: 0, y: 0, width: 1, height: 1 },
        shape: "circle"
      };
      entry.avatar = avatar;
      entry.properties = writeEntryAvatarProperties(entry.properties, avatar);
      repaired++;
    }
    if (repaired) this._save();
    return repaired;
  }
  migrateStandaloneHouseImageNodeIds() {
    const housePath = this.housePath || (this.plugin && this.plugin.housePath);
    if (!housePath || !this.data || !Array.isArray(this.data.entries)) return 0;
    let migrated = 0;
    for (const entry of this.data.entries) {
      if (migrateStandaloneHouseImageEntry(entry, housePath, TAGSTUDIO_VAULT_FILE_SENTINEL)) migrated++;
    }
    if (migrated) this._save();
    return migrated;
  }
  insertTagBetweenEdge(options) {
    const { prepareEdgeInsertion } = require("../services/graph/graph-edge-insertion.js");
    const { createScopedPatch } = require("../services/graph/graph-clipboard-patch.js");
    const result = prepareEdgeInsertion(this.data, options);
    if (!result.ok) return result;
    this.applyGraphHistoryPatch(createScopedPatch(this.data, result.data));
    const { data, ...outcome } = result;
    return outcome;
  }

  applyGraphClipboardPatch(patch, reverse = false, options = {}) {
    return this.applyGraphHistoryPatch(patch, reverse, options);
  }
  runGraphEditBatch(label, callback) {
    return require("../services/graph/graph-edit-preparation.js").runPreparedGraphEdit(this, label, callback);
  }
  applyGraphHistoryPatch(patch, reverse = false, options = {}) {
    const { applyScopedPatch, applyScopedPatchSequence } = require("../services/graph/graph-clipboard-patch.js");
    const { validateClipboardPatch } = require("../services/graph/graph-clipboard-data.js");
    const before = this.data;
    const next = options.historySteps ? applyScopedPatchSequence(before, options.historySteps, reverse) : applyScopedPatch(before, patch, reverse);
    validateClipboardPatch(before, next);
    this.data = next;
    try { this._save({ skipUnusedRelationNotification: true, historySteps: options.historySteps }); }
    catch (error) { this.data = before; throw error; }
    return true;
  }
  getFullGraphState() { return this.data && this.data.full_graph ? this.data.full_graph : this._defaultData().full_graph; }
  setFullGraphState(state) {
    if (!this.data) return false;
    this.data.full_graph = state || this._defaultData().full_graph;
    this.data = this._normalizeData(this.data);
    this._save();
    return true;
  }
  moveGraphPathRelationships(options = {}) {
    const sourceId = String(options.sourceId || ""), destinationId = String(options.destinationId || "");
    const relationshipType = String(options.relationshipType || "").trim();
    if (!sourceId || (options.destinationId != null && (!destinationId || !relationshipType)) || !options.fullGraphState) return false;
    const previous = this.data;
    const next = this._normalizeData(JSON.parse(JSON.stringify({ ...previous, full_graph: options.fullGraphState })));
    const instanceLinks = reconcileInstanceGeneralLinks(next);
    next._metaProperties = { ...next._metaProperties, __tagstudio_full_graph: next.full_graph };
    // Write before publishing the new projection so a failed save is non-mutating.
    if (this.jsonPath) import_fs.writeFileSync(this.jsonPath, JSON.stringify(next, null, 2), "utf8");
    this.data = next;
    publishInstanceLinkChanges(this, instanceLinks);
    return true;
  }

  updateTagProperties(tagId, properties) {
    const tag = this._findTagById(tagId);
    if (!tag) return false;
    tag.properties = preserveNodeCreatedAt(tag.properties, properties);
    this._save();
    return true;
  }
  updateLabelPropertyTemplates(templates, order = {}) {
    const meta = Object.assign({}, this.data && this.data._metaProperties || {});
    if (templates && Object.keys(templates).length) meta.__tagstudio_label_property_templates = templates;
    else delete meta.__tagstudio_label_property_templates;
    if (order && Object.keys(order).length) meta.__tagstudio_label_property_template_order = order;
    else delete meta.__tagstudio_label_property_template_order;
    this.data._metaProperties = meta;
    this._save();
    return true;
  }
  updateEntryTagRecord(entryId, tagId, updates = {}) {
    const nativeRec = (this.data.tag_entries || []).find((row) =>
      String(row && row.entry_id) === String(entryId) && String(row && row.tag_id) === String(tagId)
    );
    const graphRec = (this.data.full_graph?.edges || []).find((row) =>
      row.relation_type === "()" && String(row.source_id) === String(entryId) && String(row.target_id) === String(tagId)
    );
    if (!nativeRec && !graphRec) return false;
    const label = Object.prototype.hasOwnProperty.call(updates, "relationType") ? updates.relationType : updates.label;
    const normalizedLabel = label === undefined ? undefined : tagStudioNormalizeTagEntryLabel(label);
    if (nativeRec) {
      if (normalizedLabel !== undefined) {
        nativeRec.label = normalizedLabel;
        nativeRec.relationType = normalizedLabel;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "properties")) nativeRec.properties = Object.assign({}, nativeRec.properties || {}, updates.properties || {});
      if (Object.prototype.hasOwnProperty.call(updates, "direction")) nativeRec.direction = updates.direction === "incoming" ? "incoming" : "outgoing";
    }
    if (graphRec) {
      if (!graphRec.properties) graphRec.properties = {};
      if (normalizedLabel !== undefined) {
        graphRec.properties.label = normalizedLabel;
        graphRec.properties.relationType = normalizedLabel;
      }
      if (Object.prototype.hasOwnProperty.call(updates, "properties")) graphRec.properties = Object.assign({}, graphRec.properties, updates.properties || {});
      if (Object.prototype.hasOwnProperty.call(updates, "direction")) graphRec.properties.direction = updates.direction === "incoming" ? "incoming" : "outgoing";
    }
    this._save();
    return true;
  }
  updateTagParentRecord(parentId, childId, updates = {}) {
    const rec = (this.data.full_graph?.edges || []).find(
      (x) => x.relation_type === "is_a" && String(x.source_id) === String(parentId) && String(x.target_id) === String(childId)
    );
    if (!rec) return false;
    const lbl = Object.prototype.hasOwnProperty.call(updates, "relationType") ? updates.relationType : updates.label;
    if (!rec.properties) rec.properties = {};
    if (lbl !== undefined) {
      rec.properties.label = lbl == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : lbl;
      rec.properties.relationType = rec.properties.label;
    }
    if (Object.prototype.hasOwnProperty.call(updates, "properties")) rec.properties = Object.assign({}, rec.properties, updates.properties || {});
    this._save();
    return true;
  }
  addTagParent(parentId, childId, opts = {}) {
    if ((this.data.full_graph?.edges || []).find(x => x.relation_type === "is_a" && String(x.source_id) === String(parentId) && String(x.target_id) === String(childId))) return false;
    const lbl = opts.relationType !== undefined ? opts.relationType : opts.label;
    const effectiveLabel = lbl == null ? TAGSTUDIO_DEFAULT_ISA_LABEL : lbl;
    if (!this.data.full_graph) this.data.full_graph = { edges: [] };
    if (!this.data.full_graph.edges) this.data.full_graph.edges = [];
    this.data.full_graph.edges.push({
      id: `edge-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      source_id: parentId,
      target_id: childId,
      relation_type: "is_a",
      properties: { label: effectiveLabel, relationType: effectiveLabel, ...(opts.properties ? opts.properties : {}) }
    });
    this._save();
    return true;
  }
  removeTagParent(parentId, childId) {
    let changed = false;
    if (Array.isArray(this.data.tag_parents)) {
      const before = this.data.tag_parents.length;
      this.data.tag_parents = this.data.tag_parents.filter((row) =>
        !(String(row && row.parent_id) === String(parentId) && String(row && row.child_id) === String(childId))
      );
      changed = this.data.tag_parents.length !== before;
    }
    if (this.data.full_graph && Array.isArray(this.data.full_graph.edges)) {
      const before = this.data.full_graph.edges.length;
      this.data.full_graph.edges = this.data.full_graph.edges.filter(
        (x) => !(x.relation_type === "is_a" && String(x.source_id) === String(parentId) && String(x.target_id) === String(childId))
      );
      changed = changed || this.data.full_graph.edges.length !== before;
    }
    if (!changed) return false;
    this._save();
    return true;
  }
  swapEntryTagDirection(entryId, tagId) {
    const rec = (this.data.full_graph?.edges || []).find((row) =>
      row.relation_type === "()" && String(row.source_id) === String(entryId) && String(row.target_id) === String(tagId)
    );
    if (!rec) return false;
    return this.updateEntryTagRecord(entryId, tagId, {
      direction: rec.properties?.direction === "incoming" ? "outgoing" : "incoming"
    });
  }
  swapTagParent(parentId, childId) {
    const rec = (this.data.full_graph?.edges || []).find(
      (x) => x.relation_type === "is_a" && String(x.source_id) === String(parentId) && String(x.target_id) === String(childId)
    );
    if (!rec) return false;
    // Check that reversed edge doesn't already exist
    const alreadyReversed = (this.data.full_graph?.edges || []).some(
      (x) => x.relation_type === "is_a" && String(x.source_id) === String(childId) && String(x.target_id) === String(parentId)
    );
    if (alreadyReversed) return false;
    rec.source_id = childId;
    rec.target_id = parentId;
    this._save();
    return true;
  }
}

module.exports = { InlineTagStudioCompatDb };
