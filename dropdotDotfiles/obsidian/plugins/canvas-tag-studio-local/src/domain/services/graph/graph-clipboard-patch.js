const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const stable = (value) => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`
  : JSON.stringify(value);
const equal = (a, b) => a === b || stable(a) === stable(b);
const object = value => value && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => value != null && Object.hasOwn(value, key);

// Arrays are multisets of records, not whole-database replacement snapshots.
// Removing an expected record fails when somebody has since edited that record.
function createScopedPatch(before, after) {
  const patch = [];
  function visit(a, b, path, aExists = true, bExists = true) {
    if (a === b && aExists === bExists) return;
    if (Array.isArray(a) || Array.isArray(b)) {
      if ((aExists && !Array.isArray(a)) || (bExists && !Array.isArray(b))) throw new Error("Incompatible graph patch array");
      const buckets = new Map();
      const matched = new Set();
      (a || []).forEach((value, index) => {
        const signature = stable(value);
        if (!buckets.has(signature)) buckets.set(signature, { indices: [], cursor: 0 });
        buckets.get(signature).indices.push(index);
      });
      const added = [];
      (b || []).forEach((value, index) => {
        const bucket = buckets.get(stable(value));
        if (bucket && bucket.cursor < bucket.indices.length) matched.add(bucket.indices[bucket.cursor++]);
        else added.push({ value, index });
      });
      const removed = (a || []).flatMap((value, index) => matched.has(index) ? [] : [{ value, index }]);
      if (removed.length || added.length || aExists !== bExists) patch.push({ path, removed: clone(removed), added: clone(added), beforeExists: aExists, afterExists: bExists });
    } else if ((!aExists || object(a)) && (!bExists || object(b))) {
      for (const key of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
        // Full Graph is also stored under Meta, but has one authoritative patch.
        if (path.length === 1 && path[0] === "_metaProperties" && ["__tagstudio_full_graph", "__tagstudio_full_graph_state"].includes(key)) continue;
        visit(a?.[key], b?.[key], [...path, key], own(a, key), own(b, key));
      }
    } else if (!equal(a, b) || aExists !== bExists) patch.push({ path, before: { exists: aExists, value: clone(a) }, after: { exists: bExists, value: clone(b) } });
  }
  visit(before, after, []);
  return patch;
}

function applyScopedPatch(current, patch, reverse = false) {
  const next = { ...current };
  const copied = new WeakSet([next]);
  function writableChild(parent, key) {
    if (!own(parent, key)) Object.defineProperty(parent, key, { value: {}, writable: true, enumerable: true, configurable: true });
    if (!object(parent[key])) return false;
    if (!copied.has(parent[key])) {
      Object.defineProperty(parent, key, { value: { ...parent[key] }, writable: true, enumerable: true, configurable: true });
      copied.add(parent[key]);
    }
    return true;
  }
  for (const change of patch) {
    const conflict = record => new Error(`Graph history conflicts with a newer edit at ${change.path.join(".")}${record?.id != null ? ` (ID ${record.id})` : ""}.`);
    let parent = next;
    for (const key of change.path.slice(0, -1)) {
      if (!writableChild(parent, key)) throw conflict();
      parent = parent[key];
    }
    const key = change.path.at(-1);
    if (change.removed) {
      const values = own(parent, key) ? parent[key] : [];
      if (!Array.isArray(values)) throw conflict();
      const remove = reverse ? change.added : change.removed;
      const add = reverse ? change.removed : change.added;
      const buckets = new Map();
      values.forEach((value, index) => {
        const signature = stable(value);
        if (!buckets.has(signature)) buckets.set(signature, { indices: [], cursor: 0 });
        buckets.get(signature).indices.push(index);
      });
      const removedIndices = new Set();
      for (const item of remove) {
        const bucket = buckets.get(stable(item.value));
        if (!bucket || bucket.cursor >= bucket.indices.length) throw conflict(item.value);
        removedIndices.add(bucket.indices[bucket.cursor++]);
      }
      const retained = values.filter((value, index) => !removedIndices.has(index));
      const ids = new Set(retained.filter(value => value?.id != null).map(value => value.id));
      const additions = add.slice().sort((left, right) => left.index - right.index);
      for (const item of additions) {
        if (item.value?.id != null && ids.has(item.value.id)) throw conflict(item.value);
        if (item.value?.id != null) ids.add(item.value.id);
      }
      let updated = [], cursor = 0;
      const ordinaryIndices = additions.every((item, index) => Number.isInteger(item.index) && item.index >= 0
        && (!index || item.index > additions[index - 1].index));
      if (ordinaryIndices) {
        for (const item of additions) {
          while (updated.length < item.index && cursor < retained.length) updated.push(retained[cursor++]);
          updated.push(clone(item.value));
        }
        while (cursor < retained.length) updated.push(retained[cursor++]);
      } else {
        updated = retained;
        for (const item of additions) updated.splice(Math.min(item.index, updated.length), 0, clone(item.value));
      }
      const exists = reverse ? change.beforeExists : change.afterExists;
      if (exists === false && !updated.length) delete parent[key];
      else Object.defineProperty(parent, key, { value: updated, writable: true, enumerable: true, configurable: true });
    } else {
      const expected = reverse ? change.after : change.before;
      const replacement = reverse ? change.before : change.after;
      if (own(parent, key) !== expected.exists || !equal(parent[key], expected.value)) throw conflict();
      if (replacement.exists) Object.defineProperty(parent, key, { value: clone(replacement.value), writable: true, enumerable: true, configurable: true });
      else delete parent[key];
    }
  }
  if (next.full_graph) {
    writableChild(next, "_metaProperties");
    next._metaProperties.__tagstudio_full_graph = next.full_graph;
  }
  if (next.full_graph_state) {
    writableChild(next, "_metaProperties");
    next._metaProperties.__tagstudio_full_graph_state = next.full_graph_state;
  }
  return next;
}

function applyScopedPatchSequence(current, steps, reverse = false) {
  let next = current;
  for (const patch of reverse ? steps.slice().reverse() : steps) next = applyScopedPatch(next, patch, reverse);
  return next;
}
module.exports = { clone, stable, equal, createScopedPatch, applyScopedPatch, applyScopedPatchSequence };
