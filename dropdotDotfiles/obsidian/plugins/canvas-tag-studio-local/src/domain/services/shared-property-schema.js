"use strict";

const {
  normalizePropertyType,
  supportsListPropertyType,
  coercePropertyValue,
  coerceListPropertyValues,
  typedPropertyRows,
  normalizeTemplateLabel
} = require("../../typed-properties.js");

function orderedTemplateFields(fields, order) {
  const ordered = {};
  for (const key of [...(Array.isArray(order) ? order : []), ...Object.keys(fields || {})]) {
    if (fields && fields[key] && !ordered[key]) ordered[key] = fields[key];
  }
  return ordered;
}

function coerceSharedPropertyValue(value, schema) {
  if (!schema.list) return coercePropertyValue(value, schema.type);
  // A property may predate its shared-list schema. Treat a scalar as its
  // one-item list equivalent so promoting the field preserves that value.
  return coerceListPropertyValues(Array.isArray(value) ? value : [value], schema.type);
}

/** Shared label-schema editing used by both Tag and Entry inspectors. */
function createSharedPropertySchemaController(options) {
  const config = options || {};
  const notify = typeof config.notify === "function" ? config.notify : function() {};
  const label = normalizeTemplateLabel(config.label);
  const reservedKeys = new Set(config.reservedKeys || []);
  const templates = config.templates || {};
  const rawOrder = config.rawOrder || {};
  const peers = typeof config.listPeers === "function" ? config.listPeers() : [];
  const peerLabel = typeof config.peerLabel === "function" ? config.peerLabel : function() { return label; };
  const peerProperties = typeof config.peerProperties === "function" ? config.peerProperties : function(peer) { return peer && peer.properties || {}; };
  const savePeerProperties = typeof config.savePeerProperties === "function" ? config.savePeerProperties : function() { return false; };
  const persistTemplates = typeof config.persistTemplates === "function" ? config.persistTemplates : function() { return false; };

  // A field may have been saved before it became reserved (for example Entry
  // system metadata). Do not let that legacy template recreate an empty row
  // in the normal custom-properties editor.
  const templateFields = Object.fromEntries(
    Object.entries(templates[label] || {}).filter(([key]) => !reservedKeys.has(key) && key !== config.metadataKey)
  );
  if (config.discoverPeerFields !== false) {
    for (const peer of peers) {
      if (normalizeTemplateLabel(peerLabel(peer)) !== label) continue;
      for (const candidate of typedPropertyRows(peerProperties(peer), Array.from(reservedKeys), config.metadataKey, {})) {
        if (!templateFields[candidate.key]) templateFields[candidate.key] = { type: candidate.propertyType, list: !!candidate.isList };
      }
    }
  }
  const fields = orderedTemplateFields(templateFields, rawOrder[label]);

  function persist(nextFields) {
    const nextTemplates = Object.assign({}, templates);
    const nextOrder = Object.assign({}, rawOrder, { [label]: Object.keys(nextFields) });
    if (Object.keys(nextFields).length) nextTemplates[label] = nextFields;
    else delete nextTemplates[label];
    return persistTemplates(nextTemplates, nextOrder);
  }

  if (JSON.stringify(templates[label] || {}) !== JSON.stringify(fields)
    || JSON.stringify(rawOrder[label] || []) !== JSON.stringify(Object.keys(fields))) {
    persist(fields);
  }

  function update(row, previous) {
    const prior = previous || {};
    const key = String(row && row.key || "").trim();
    if (!prior.remove) {
      if (!key) {
        notify("Enter a property name before adding it to this label.");
        return false;
      }
      if (reservedKeys.has(key) || key === config.metadataKey) {
        notify(`${key} is reserved and cannot be shared.`);
        return false;
      }
      if (row.isList && !supportsListPropertyType(row.propertyType)) {
        notify("Only String, Integer, Float, and Boolean properties can be shared as lists.");
        return false;
      }
    }
    if (prior.order) {
      const reordered = orderedTemplateFields(fields, prior.order);
      if (!persist(reordered)) return false;
      Object.keys(fields).forEach((name) => delete fields[name]);
      Object.assign(fields, reordered);
      return true;
    }

    const next = Object.assign({}, fields);
    if (prior.remove) delete next[key];
    else {
      if (prior.previousKey && prior.previousKey !== key) delete next[prior.previousKey];
      next[key] = { type: normalizePropertyType(row.propertyType), list: !!row.isList };
    }

    // Value blur also calls update. An unchanged schema must not migrate all
    // label peers (e.g. rewriting every null String value as an empty string).
    const renamed = prior.previousKey && prior.previousKey !== key;
    if (!prior.remove && !renamed && fields[key]
      && normalizePropertyType(fields[key].type) === next[key].type
      && !!fields[key].list === next[key].list) return true;

    if (!prior.remove) {
      for (const peer of peers) {
        const properties = peerProperties(peer);
        if (normalizeTemplateLabel(peerLabel(peer)) !== label || !properties || !Object.prototype.hasOwnProperty.call(properties, key)) continue;
        const value = properties[key];
        const coerced = coerceSharedPropertyValue(value, next[key]);
        if (coerced.error) {
          notify(`Cannot change shared property '${key}': ${coerced.error}`);
          return false;
        }
      }
    }
    if (!persist(next)) {
      notify("Could not update shared properties for this label.");
      return false;
    }

    for (const peer of peers) {
      if (normalizeTemplateLabel(peerLabel(peer)) !== label) continue;
      const properties = Object.assign({}, peerProperties(peer) || {});
      if (prior.previousKey && prior.previousKey !== key && Object.prototype.hasOwnProperty.call(properties, prior.previousKey)) {
        properties[key] = properties[prior.previousKey];
        delete properties[prior.previousKey];
        savePeerProperties(peer, properties);
      }
      if (!prior.remove && next[key] && Object.prototype.hasOwnProperty.call(properties, key)) {
        const value = properties[key];
        const coerced = coerceSharedPropertyValue(value, next[key]);
        if (!coerced.error && JSON.stringify(value) !== JSON.stringify(coerced.value)) {
          savePeerProperties(peer, Object.assign({}, properties, { [key]: coerced.value }));
        }
      }
      if (prior.remove && prior.deleteValues && Object.prototype.hasOwnProperty.call(properties, key)) {
        delete properties[key];
        savePeerProperties(peer, properties);
      }
    }
    Object.keys(fields).forEach((name) => delete fields[name]);
    Object.assign(fields, next);
    return true;
  }

  return { fields, update };
}

module.exports = { createSharedPropertySchemaController, orderedTemplateFields };
