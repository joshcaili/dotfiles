const PROPERTY_TYPES = ["String", "Integer", "Float", "Boolean", "Date", "DateTime"];
const LIST_PROPERTY_TYPES = new Set(["String", "Integer", "Float", "Boolean"]);
const LABEL_PROPERTY_TEMPLATES_KEY = "__tagstudio_label_property_templates";
const LABEL_PROPERTY_TEMPLATE_ORDER_KEY = "__tagstudio_label_property_template_order";

function normalizePropertyType(value) {
  return PROPERTY_TYPES.includes(value) ? value : "String";
}

function supportsListPropertyType(value) {
  return LIST_PROPERTY_TYPES.has(normalizePropertyType(value));
}

function normalizePropertySchema(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const propertyType = normalizePropertyType(value.type);
    return {
      propertyType,
      isList: value.list === true && supportsListPropertyType(propertyType),
      explicit: true
    };
  }
  if (typeof value === "string") {
    return { propertyType: normalizePropertyType(value), isList: false, explicit: true };
  }
  return null;
}

function normalizeTemplateLabel(value) {
  const label = String(value == null ? "" : value).trim();
  return label || "Tag";
}

function normalizeLabelPropertyTemplateFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const templates = {};
  for (const [key, rawSchema] of Object.entries(value)) {
    const cleanKey = String(key || "").trim();
    const schema = normalizePropertySchema(rawSchema);
    if (!cleanKey || !schema) continue;
    templates[cleanKey] = {
      type: schema.propertyType,
      list: !!schema.isList
    };
  }
  return templates;
}

function normalizeLabelPropertyTemplates(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const templates = {};
  for (const [label, fields] of Object.entries(value)) {
    const cleanLabel = normalizeTemplateLabel(label);
    const cleanFields = normalizeLabelPropertyTemplateFields(fields);
    if (Object.keys(cleanFields).length) templates[cleanLabel] = cleanFields;
  }
  return templates;
}

function propertySchemaMap(properties, metadataKey) {
  const raw = properties && properties[metadataKey];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const schemas = {};
  for (const [key, value] of Object.entries(raw)) {
    const schema = normalizePropertySchema(value);
    if (schema) schemas[key] = schema;
  }
  return schemas;
}

function inferListElementType(values) {
  if (!Array.isArray(values)) return null;
  if (!values.length) return "String";
  let inferred = null;
  for (const value of values) {
    let next;
    if (typeof value === "string") next = "String";
    else if (typeof value === "boolean") next = "Boolean";
    else if (typeof value === "number" && Number.isFinite(value)) next = Number.isSafeInteger(value) ? "Integer" : "Float";
    else return null;
    if (!inferred) inferred = next;
    else if (inferred !== next) {
      if ((inferred === "Integer" || inferred === "Float") && (next === "Integer" || next === "Float")) inferred = "Float";
      else return null;
    }
  }
  return inferred;
}

function propertySchemaForValue(properties, key, metadataKey) {
  const schemas = propertySchemaMap(properties, metadataKey);
  if (schemas[key]) return schemas[key];
  const value = properties && properties[key];
  if (Array.isArray(value)) {
    const propertyType = inferListElementType(value);
    return {
      propertyType: propertyType || "String",
      isList: true,
      inferred: true,
      invalid: !propertyType
    };
  }
  return { propertyType: "String", isList: false, inferred: true };
}

function coercePropertyValue(value, propertyType) {
  const type = normalizePropertyType(propertyType);
  const raw = String(value == null ? "" : value).trim();
  if (type === "String") return { value: raw };
  if (type === "Integer") {
    if (!/^[+-]?\d+$/.test(raw)) return { error: "Integer properties must be whole numbers." };
    const number = Number(raw);
    return Number.isSafeInteger(number) ? { value: number } : { error: "Integer properties must be safe whole numbers." };
  }
  if (type === "Float") {
    if (!raw) return { error: "Float properties must be finite numbers." };
    const number = Number(raw);
    return Number.isFinite(number) ? { value: number } : { error: "Float properties must be finite numbers." };
  }
  if (type === "Boolean") {
    if (raw.toLowerCase() === "true") return { value: true };
    if (raw.toLowerCase() === "false") return { value: false };
    return { error: "Boolean properties must be true or false." };
  }
  if (type === "Date") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { error: "Date properties must use YYYY-MM-DD." };
    const date = new Date(`${raw}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === raw
      ? { value: raw }
      : { error: "Date properties must be valid calendar dates." };
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) || Number.isNaN(new Date(raw).getTime())) {
    return { error: "DateTime properties must use ISO-8601 with a timezone." };
  }
  return { value: raw };
}

function valueIdentity(value, propertyType) {
  return `${normalizePropertyType(propertyType)}:${String(value)}`;
}

function coerceListPropertyValues(values, propertyType) {
  const type = normalizePropertyType(propertyType);
  if (!supportsListPropertyType(type)) return { error: `${type} properties cannot be lists.` };
  if (!Array.isArray(values) || values.length === 0) return { error: "List properties must contain at least one value." };
  const result = [];
  const seen = new Set();
  for (const value of values) {
    if (value === null || value === undefined) return { error: "List properties cannot contain null values." };
    const coerced = coercePropertyValue(value, type);
    if (coerced.error) return coerced;
    const identity = valueIdentity(coerced.value, type);
    if (seen.has(identity)) return { error: "List properties cannot contain duplicate values." };
    seen.add(identity);
    result.push(coerced.value);
  }
  return { value: result };
}

function typedPropertyRows(properties, excludedKeys, metadataKey, templateFields) {
  const excluded = new Set([metadataKey, "id", "<id>", "_id", ...(excludedKeys || [])]);
  const propertyValues = properties || {};
  const templates = normalizeLabelPropertyTemplateFields(templateFields);
  const makeRow = (key, value, template) => {
      const schema = template
        ? { propertyType: template.type, isList: template.list }
        : propertySchemaForValue(propertyValues, key, metadataKey);
      return {
        key,
        // Lists share the same editor as scalar properties. Represent them as
        // comma-separated text so users can switch naturally between a single
        // value and a list without a separate mode control.
        value: schema.isList && Array.isArray(value)
          ? value.map((item) => String(item)).join(", ")
          : (value == null ? "" : String(value)),
        listValues: schema.isList && Array.isArray(value) ? value.slice() : [],
        propertyType: schema.propertyType,
        isList: schema.isList,
        listValidationError: schema.invalid ? "List properties must contain values of one supported primitive type." : "",
        isTemplate: !!template,
        templateSchema: template,
        hasStoredValue: Object.prototype.hasOwnProperty.call(propertyValues, key),
        fixed: false
      };
  };
  // Schema fields always lead, so every node of a label receives the same
  // visible rows and order. Node-only values follow afterwards.
  const rows = [];
  for (const [key, template] of Object.entries(templates)) {
    if (excluded.has(key)) continue;
    rows.push(makeRow(key, propertyValues[key], template));
  }
  for (const [key, value] of Object.entries(propertyValues)) {
    if (excluded.has(key) || Object.prototype.hasOwnProperty.call(templates, key)) continue;
    rows.push(makeRow(key, value, null));
  }
  return rows;
}

function buildTypedProperties(rows, metadataKey) {
  const properties = {};
  const types = {};
  for (const row of rows) {
    if (row.fixed || !String(row.key || "").trim()) continue;
    const key = String(row.key).trim();
    if (key === metadataKey) return { error: `${metadataKey} is reserved for property type metadata.` };
    if (key === "id" || key === "<id>" || key === "_id") return { error: `${key} is reserved and cannot be used as a custom property.` };
    const propertyType = normalizePropertyType(row.propertyType);
    if (row.isList) {
      if (row.isTemplate && (!Array.isArray(row.listValues) || row.listValues.length === 0)) continue;
      if (row.listValidationError) return { error: `${key}: ${row.listValidationError}` };
      const coerced = coerceListPropertyValues(row.listValues, propertyType);
      if (coerced.error) return { error: `${key}: ${coerced.error}` };
      properties[key] = coerced.value;
      types[key] = { type: propertyType, list: true };
      continue;
    }
    if (row.isTemplate && String(row.value == null ? "" : row.value).trim() === "") continue;
    const coerced = coercePropertyValue(row.value, propertyType);
    if (coerced.error) return { error: `${key}: ${coerced.error}` };
    properties[key] = coerced.value;
    // Keep legacy scalar metadata exactly as it was: String is implicit and
    // all other scalar types are represented by their string type name.
    if (propertyType !== "String") types[key] = propertyType;
  }
  if (Object.keys(types).length) properties[metadataKey] = types;
  return { properties };
}

function collectPropertySuggestions(tags, key, propertyType, selectedValues, metadataKey) {
  const cleanKey = String(key || "").trim();
  const type = normalizePropertyType(propertyType);
  if (!cleanKey || cleanKey === "id" || cleanKey === "<id>" || cleanKey === "_id" || cleanKey === metadataKey) return [];
  const selected = new Set();
  for (const value of Array.isArray(selectedValues) ? selectedValues : []) {
    const coerced = coercePropertyValue(value, type);
    if (!coerced.error) selected.add(valueIdentity(coerced.value, type));
  }
  const results = [];
  const seen = new Set(selected);
  for (const tag of Array.isArray(tags) ? tags : []) {
    const properties = tag && tag.properties;
    if (!properties || !Object.prototype.hasOwnProperty.call(properties, cleanKey)) continue;
    const schema = propertySchemaForValue(properties, cleanKey, metadataKey);
    if (schema.explicit && schema.propertyType !== type) continue;
    const rawValues = schema.isList ? properties[cleanKey] : [properties[cleanKey]];
    if (!Array.isArray(rawValues)) continue;
    for (const rawValue of rawValues) {
      const coerced = coercePropertyValue(rawValue, type);
      if (coerced.error) continue;
      const identity = valueIdentity(coerced.value, type);
      if (seen.has(identity)) continue;
      seen.add(identity);
      results.push(coerced.value);
    }
  }
  return results;
}

module.exports = {
  PROPERTY_TYPES,
  LABEL_PROPERTY_TEMPLATES_KEY,
  LABEL_PROPERTY_TEMPLATE_ORDER_KEY,
  normalizePropertyType,
  supportsListPropertyType,
  normalizePropertySchema,
  normalizeTemplateLabel,
  normalizeLabelPropertyTemplateFields,
  normalizeLabelPropertyTemplates,
  propertySchemaMap,
  propertySchemaForValue,
  inferListElementType,
  coercePropertyValue,
  coerceListPropertyValues,
  typedPropertyRows,
  buildTypedProperties,
  collectPropertySuggestions,
  valueIdentity
};
