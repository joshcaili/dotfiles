const { tagStudioNormalizeRelType } = require("../utils/relation-utils.js");

function createAttributeService() {
  return {
  _resolveAttributeTagRef(attributeNameOrId) {
    const existing = this._findTagById(attributeNameOrId);
    if (existing) return existing;
    return this._ensureTagByName(attributeNameOrId);
  },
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
  },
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
  },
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
  },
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
  },
  };
}
module.exports = { createAttributeService };
