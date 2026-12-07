/**
 * Saved-preset domain workflow. The host supplies persistence and database
 * adapters through `this`; this module deliberately has no Obsidian/UI ties.
 */
function createPresetWorkflowService({
  TAGSTUDIO_PRESET_ENTRY_ID,
  newGraphId: tagStudioNewGraphId,
  normalizeRelType: tagStudioNormalizeRelType,
  normalizeEntryLabel: tagStudioNormalizeTagEntryLabel,
  cloneProperties: tagStudioClonePresetProperties,
  draftTagProperties: tagStudioDraftTagProperties,
  sameEntryId: tagStudioSameEntryId
}) {
  class PresetWorkflowService {
  _normalizeTagPresetPayload(payload) {
    const source = payload && typeof payload === "object" ? payload : {};
    const sourceTags = Array.isArray(source.tags) ? source.tags : [];
    const tags = [];
    const usedKeys = new Set();
    const keyForRef = new Map();
    const findKey = (ref) => {
      if (ref == null) return null;
      const value = String(ref);
      return keyForRef.get(value) || null;
    };
    const addTag = (raw, index) => {
      const name = String((raw && raw.name) || "").trim();
      if (!name) return null;
      const id = raw && raw.id != null ? String(raw.id) : null;
      let key = String(raw && raw.key != null ? raw.key : (id || `tag_${index}`));
      if (usedKeys.has(key)) key = `${key}_${index}`;
      usedKeys.add(key);
      const preset = raw && raw.preset != null
        ? String(raw.preset).trim() || null
        : raw && raw.properties && (raw.properties.preset != null || raw.properties.__preset != null)
          ? String(raw.properties.preset != null ? raw.properties.preset : raw.properties.__preset).trim() || null
          : null;
      const hasProperties = !!(raw && (Object.prototype.hasOwnProperty.call(raw, "propertiesDefined")
        ? raw.propertiesDefined
        : Object.prototype.hasOwnProperty.call(raw, "properties")));
      const tag = {
        key,
        id,
        name,
        preset,
        forceNewInstance: !!(raw && raw.forceNewInstance),
        label: raw && raw.label != null ? String(raw.label) : null,
        properties: tagStudioDraftTagProperties(raw && raw.properties),
        propertiesDefined: hasProperties
      };
      tags.push(tag);
      keyForRef.set(key, key);
      if (id != null && !keyForRef.has(id)) keyForRef.set(id, key);
      if (!keyForRef.has(name)) keyForRef.set(name, key);
      return tag;
    };
    sourceTags.forEach(addTag);

    const ensureTag = (id, name) => {
      const found = findKey(id) || findKey(name);
      if (found) return found;
      const normalizedName = String(name || id || "").trim();
      if (!normalizedName) return null;
      return addTag({ id: id == null ? null : id, name: normalizedName }, tags.length)?.key || null;
    };
    const edges = [];
    const edgeKeys = new Set();
    const addEdge = (kind, sourceKey, targetKey, relationType, properties, propertiesDefined = false) => {
      if (!sourceKey || !targetKey || sourceKey === targetKey) return;
      const edgeKind = ["entry", "instance", "global", "permanent"].includes(kind) ? kind : "instance";
      if (edgeKind === "entry" && sourceKey !== TAGSTUDIO_PRESET_ENTRY_ID) return;
      if (edgeKind !== "entry" && sourceKey === TAGSTUDIO_PRESET_ENTRY_ID) return;
      const normalizedRelationType = edgeKind === "entry"
        ? tagStudioNormalizeTagEntryLabel(relationType)
        : tagStudioNormalizeRelType(relationType, { allowEmpty: true });
      const edgeKey = `${edgeKind}\u0000${sourceKey}\u0000${targetKey}`;
      if (edgeKeys.has(edgeKey)) {
        const existing = edges.find((edge) => `${edge.kind}\u0000${edge.sourceKey}\u0000${edge.targetKey}` === edgeKey);
        if (existing) {
          existing.relationType = normalizedRelationType;
          if (propertiesDefined) {
            existing.properties = tagStudioClonePresetProperties(properties);
            existing.propertiesDefined = true;
          }
        }
        return;
      }
      edgeKeys.add(edgeKey);
      edges.push({
        id: `edge_${tagStudioNewGraphId()}`,
        kind: edgeKind,
        sourceKey,
        targetKey,
        relationType: normalizedRelationType,
        properties: tagStudioClonePresetProperties(properties),
        propertiesDefined: !!propertiesDefined
      });
    };

    if (Array.isArray(source.edges)) {
      for (const edge of source.edges) {
        if (!edge || typeof edge !== "object") continue;
        const kind = edge.kind || edge.scope;
        const sourceKey = String(edge.sourceKey || edge.source || "").trim();
        const targetKey = String(edge.targetKey || edge.target || "").trim();
        addEdge(
          kind,
          sourceKey,
          targetKey,
          edge.relationType != null ? edge.relationType : (edge.label != null ? edge.label : edge.relType),
          edge.properties,
          Object.prototype.hasOwnProperty.call(edge, "propertiesDefined")
            ? edge.propertiesDefined
            : Object.prototype.hasOwnProperty.call(edge, "properties")
        );
      }
    } else {
      const entryLabels = new Map();
      for (const relation of Array.isArray(source.entryRelations) ? source.entryRelations : []) {
        const key = ensureTag(relation && relation.tagId, relation && relation.tagName);
        if (key) entryLabels.set(key, relation && (relation.relationType != null ? relation.relationType : relation.label));
      }
      // Legacy presets implied an Entry membership for every saved tag.
      for (const tag of tags) addEdge("entry", TAGSTUDIO_PRESET_ENTRY_ID, tag.key, entryLabels.get(tag.key));
      for (const relation of Array.isArray(source.relations) ? source.relations : []) {
        const sourceKey = ensureTag(relation && relation.subjectId, relation && relation.subject);
        const targetKey = ensureTag(relation && relation.attributeId, relation && relation.attribute);
        addEdge("instance", sourceKey, targetKey, relation && relation.relType);
      }
      for (const relation of Array.isArray(source.globalRelations) ? source.globalRelations : []) {
        const sourceKey = ensureTag(relation && (relation.subjectId || relation.parentId), relation && (relation.subject || relation.parent));
        const targetKey = ensureTag(relation && (relation.attributeId || relation.childId), relation && (relation.attribute || relation.child));
        addEdge("global", sourceKey, targetKey, relation && relation.relType);
      }
      for (const relation of Array.isArray(source.permanentRelations) ? source.permanentRelations : []) {
        const sourceKey = ensureTag(relation && relation.subjectId, relation && relation.subject);
        const targetKey = ensureTag(relation && relation.attributeId, relation && relation.attribute);
        addEdge("permanent", sourceKey, targetKey, relation && relation.relType);
      }
    }
    const byKey = new Map(tags.map((tag) => [tag.key, tag]));
    const toLegacy = (kind) => edges.filter((edge) => edge.kind === kind).map((edge) => ({
      subject: byKey.get(edge.sourceKey)?.name || "",
      attribute: byKey.get(edge.targetKey)?.name || "",
      subjectId: byKey.get(edge.sourceKey)?.id || null,
      attributeId: byKey.get(edge.targetKey)?.id || null,
      relType: edge.relationType,
      scope: kind
    })).filter((edge) => edge.subject && edge.attribute);
    return {
      version: 2,
      tags,
      edges,
      // Retain these projections for older call sites and third-party saved data.
      relations: toLegacy("instance"),
      entryRelations: edges.filter((edge) => edge.kind === "entry").map((edge) => ({
        tagId: byKey.get(edge.targetKey)?.id || null,
        tagName: byKey.get(edge.targetKey)?.name || "",
        relationType: edge.relationType
      })),
      globalRelations: toLegacy("global"),
      permanentRelations: toLegacy("permanent")
    };
  }

  async saveTagPresetFromPayload(name, payload) {
    const normalizedName = String(name || "").trim();
    if (!normalizedName) return null;
    const { retainEntryConnectedComponent } = require("./preset-service.js");
    const connectedPayload = retainEntryConnectedComponent(payload);
    const body = this._normalizeTagPresetPayload(connectedPayload);
    if (!Array.isArray(this.tagPresets)) this.tagPresets = [];
    const existing = this.tagPresets.find((p) => String(p.name || "").toLowerCase() === normalizedName.toLowerCase());
    if (existing) {
      Object.assign(existing, body, { name: normalizedName });
      await this.saveSettings();
      return existing;
    }
    const preset = {
      id: "preset_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1e6).toString(36),
      name: normalizedName,
      ...body
    };
    this.tagPresets.push(preset);
    await this.saveSettings();
    return preset;
  }

  async renameTagPreset(presetId, name) {
    if (!Array.isArray(this.tagPresets)) return false;
    const preset = this.tagPresets.find((p) => p.id === presetId);
    if (!preset) return false;
    const next = String(name || "").trim();
    if (!next) return false;
    if (this.tagPresets.some((item) => item !== preset
      && String(item && item.name || "").toLowerCase() === next.toLowerCase())) {
      return false;
    }
    preset.name = next;
    await this.saveSettings();
    return true;
  }

  async deleteTagPreset(presetId) {
    if (!Array.isArray(this.tagPresets)) return false;
    const before = this.tagPresets.length;
    this.tagPresets = this.tagPresets.filter((p) => p.id !== presetId);
    if (this.tagPresets.length === before) return false;
    await this.saveSettings();
    return true;
  }

  getTagPresetPickerItems(currentPresetId = null) {
    return sortPresetPickerItems(this.tagPresets, currentPresetId);
  }

  _resolvePresetTagRef(ref) {
    if (!this.db) return null;
    if (ref && ref.id != null) {
      const byId = typeof this.getTagDefinitionById === "function"
        ? this.getTagDefinitionById(ref.id)
        : (this.db.data.tags || []).find((t) => t.id === ref.id);
      if (byId) return byId;
    }
    const name = String((ref && ref.name) || ref || "").trim();
    if (!name) return null;
    const desiredPreset = ref && ref.preset != null ? String(ref.preset).trim() || null : null;
    if (desiredPreset && this.db.data && Array.isArray(this.db.data.tags)) {
      const matching = this.db.data.tags.find((tag) => {
        if (!tag || String(tag.name || "").toLowerCase() !== name.toLowerCase()) return false;
        const preset = tag.preset != null ? tag.preset : tag.properties && (tag.properties.preset || tag.properties.__preset);
        return String(preset || "").trim() === desiredPreset;
      });
      if (matching) return matching;
    }
    return typeof this.getTagDefinition === "function" ? this.getTagDefinition(name) : null;
  }

  buildTagPresetFromEntry(entryId) {
    const data = this.db && this.db.data;
    if (!data || entryId == null) return this._normalizeTagPresetPayload({ tags: [], edges: [] });
    const tagById = new Map((data.tags || []).map((tag) => [String(tag.id), tag]));
    const included = new Set();
    const include = (id) => { if (id != null && tagById.has(String(id))) included.add(String(id)); };
    const entryRows = ((data.full_graph && data.full_graph.edges) || []).filter((row) => tagStudioSameEntryId(row.source_id, entryId) && row.relation_type === "()");
    entryRows.forEach((row) => include(row.tag_id));
    // Presets contain entry membership and tag hierarchy only.  Legacy typed
    // attribute relations remain stored for compatibility but are not copied.
    const globalRows = ((data.full_graph && data.full_graph.edges) || []).filter((row) => row.relation_type === "is_a");
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const row of globalRows) {
        const left = String(row.parent_id != null ? row.parent_id : row.subject_id);
        const right = String(row.child_id != null ? row.child_id : row.attribute_id);
        if (included.has(left) || included.has(right)) {
          if (!included.has(left)) { included.add(left); expanded = true; }
          if (!included.has(right)) { included.add(right); expanded = true; }
        }
      }
    }
    const tags = Array.from(included).map((id) => {
      const tag = tagById.get(id) || {};
      const preset = tag.preset != null ? tag.preset : tag.properties && (tag.properties.preset || tag.properties.__preset);
      return {
        key: id,
        id,
        name: tag.name || id,
        preset: preset == null ? null : String(preset),
        forceNewInstance: false,
        label: tag.label != null ? String(tag.label) : null,
        properties: tagStudioDraftTagProperties(tag.properties),
        propertiesDefined: !!(tag.properties && typeof tag.properties === "object")
      };
    });
    const edges = [];
    for (const row of entryRows) {
      edges.push({
        kind: "entry",
        sourceKey: TAGSTUDIO_PRESET_ENTRY_ID,
        targetKey: String(row.target_id),
        label: row.label,
        properties: tagStudioClonePresetProperties(row.properties),
        propertiesDefined: !!(row.properties && typeof row.properties === "object")
      });
    }
    for (const row of ((data.full_graph && data.full_graph.edges) || []).filter((row) => row.relation_type === "is_a")) {
      if (included.has(String(row.source_id)) && included.has(String(row.target_id))) {
        edges.push({
          kind: "global",
          sourceKey: String(row.source_id),
          targetKey: String(row.target_id),
          label: row.label,
          properties: tagStudioClonePresetProperties(row.properties),
          propertiesDefined: !!(row.properties && typeof row.properties === "object")
        });
      }
    }
    return this._normalizeTagPresetPayload({ tags, edges });
  }

  clearEntryTagsAndInstanceCompositions(entryId) {
    if (!this.db || entryId == null) return false;
    if (typeof this.db.clearEntryTagsAndInstanceCompositions === "function") {
      return this.db.clearEntryTagsAndInstanceCompositions(entryId);
    }
    const data = this.db.data;
    const tagIds = ((data.full_graph && data.full_graph.edges) || [])
      .filter((row) => tagStudioSameEntryId(row.source_id, entryId) && row.relation_type === "()")
      .map((row) => String(row.target_id));
    for (const tagId of tagIds) {
      this.removeTagFromEntry(entryId, tagId);
    }
    return true;
  }

  async applyTagPresetToEntry(presetId, entryId, canvasPath, nodeId, mode = "merge") {
    if (!this.db || entryId == null) return false;
    const originalEntryId = entryId;
    const preset = (this.tagPresets || []).find((p) => p.id === presetId);
    if (!preset) return false;
    const applyMode = mode === "overwrite" ? "overwrite" : "merge";

    const normalized = this._normalizeTagPresetPayload(preset);
    if (applyMode === "overwrite") {
      // The embedded implementation clears this as one direct Ladybug
      // transaction. The old JSON fallback retains its legacy behavior.
      this.clearEntryTagsAndInstanceCompositions(entryId);
    }

    const idsByKey = new Map();
    for (const tagRef of normalized.tags) {
      let tag = tagRef.forceNewInstance ? null : this._resolvePresetTagRef(tagRef);
      if (!tag) {
        tag = this.upsertTagDefinition(tagRef.name, {
          preset: tagRef.preset || null,
          forceNewInstance: !!tagRef.forceNewInstance
        });
      }
      if (tag) idsByKey.set(tagRef.key, tag.id);
    }
    const ensureEntryTag = (tagId, tagName, relationType, properties, propertiesDefined) => {
      if (tagId == null) return null;
      let existing = ((this.db.data.full_graph && this.db.data.full_graph.edges) || []).find((row) => tagStudioSameEntryId(row.source_id, entryId) && String(row.target_id) === String(tagId) && row.relation_type === "()");
      if (!existing && !tagStudioSameEntryId(entryId, originalEntryId)) {
        // Just in case it was tagged under the original ID
        existing = ((this.db.data.full_graph && this.db.data.full_graph.edges) || []).find((row) => tagStudioSameEntryId(row.source_id, originalEntryId) && String(row.target_id) === String(tagId) && row.relation_type === "()");
      }
      if (!existing) {
        const attached = typeof this.db.addTagToEntryById === "function"
          ? this.db.addTagToEntryById(entryId, tagId)
          : typeof this.db.addTagToEntry === "function"
            ? this.db.addTagToEntry(entryId, tagName)
            : false;
        if (!attached) return null;
        existing = ((this.db.data.full_graph && this.db.data.full_graph.edges) || []).find((row) => tagStudioSameEntryId(row.source_id, entryId) && String(row.target_id) === String(tagId) && row.relation_type === "()") || { source_id: entryId, target_id: tagId, relation_type: "()" };
      }
      if (existing && typeof this.db.updateEntryTagRecord === "function") {
        const updates = { relationType: tagStudioNormalizeTagEntryLabel(relationType) };
        if (propertiesDefined) updates.properties = tagStudioClonePresetProperties(properties);
        this.db.updateEntryTagRecord(entryId, tagId, updates);
      }
      return existing;
    };
    for (const edge of normalized.edges) {
      const sourceId = edge.kind === "entry" ? null : idsByKey.get(edge.sourceKey);
      const targetId = idsByKey.get(edge.targetKey);
      if (targetId == null) continue;
      if (edge.kind === "entry") {
        ensureEntryTag(
          targetId,
          normalized.tags.find((tag) => tag.key === edge.targetKey)?.name || String(targetId),
          edge.relationType,
          edge.properties,
          edge.propertiesDefined
        );
      } else if (edge.kind === "global" && sourceId != null) {
        const existing = ((this.db.data.full_graph && this.db.data.full_graph.edges) || []).find((row) => String(row.source_id) === String(sourceId) && String(row.target_id) === String(targetId) && row.relation_type === "is_a");
        const updates = { relationType: edge.relationType || "()" };
        if (edge.propertiesDefined) updates.properties = tagStudioClonePresetProperties(edge.properties);
        if (existing) this.db.updateTagParentRecord(sourceId, targetId, updates);
        else this.db.addTagParent(sourceId, targetId, {
          relationType: edge.relationType || "()",
          properties: edge.propertiesDefined ? tagStudioClonePresetProperties(edge.properties) : {}
        });
      } else if (edge.kind === "instance" && sourceId != null) {
        if (typeof this.addInstanceAttribute === "function") {
          this.addInstanceAttribute(entryId, sourceId, targetId, edge.relationType || "()");
        }
      } else if (edge.kind === "permanent" && sourceId != null) {
        if (typeof this.addPermanentAttribute === "function") {
          this.addPermanentAttribute(sourceId, targetId, edge.relationType || "()");
        }
      }
    }
    return true;
  }
  }
  return PresetWorkflowService.prototype;
}

module.exports = { createPresetWorkflowService };
