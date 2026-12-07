const CREATED_AT_KEY = "__tagstudio_created_at";

// Identity metadata: creation stamps are assigned only when allocating a new ID.
function newNodeProperties(properties = {}, now = Date.now()) {
  return { ...properties, [CREATED_AT_KEY]: new Date(now).toISOString() };
}

function preserveNodeCreatedAt(current = {}, incoming = {}) {
  const next = { ...incoming };
  delete next[CREATED_AT_KEY];
  if (Object.hasOwn(current || {}, CREATED_AT_KEY)) next[CREATED_AT_KEY] = current[CREATED_AT_KEY];
  return next;
}

function nodeCreatedAtText(properties) {
  const value = properties?.[CREATED_AT_KEY];
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString() : "Not recorded";
}

module.exports = { CREATED_AT_KEY, newNodeProperties, preserveNodeCreatedAt, nodeCreatedAtText };
