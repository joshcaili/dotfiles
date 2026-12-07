"use strict";

const { TAGSTUDIO_VAULT_FILE_SENTINEL } = require("../../constants.js");
const { entryVaultFilePath } = require("../../utils/entry-vault-path.js");
const { normalizeEntryAvatar, entryAvatarFromProperties, writeEntryAvatarProperties } = require("../../utils/entry-avatar.js");
const { entryHasNameOverride } = require("../../utils/entry-name.js");
const { pathBasename, pathExtension, iconPathForHouseFolder, houseFolderPathForIcon } = require("../../utils/house-icon-path.js");

const HOUSE_CLI_PROTOCOL_VERSION = 1;
const DEFAULT_TRANSACTION_LEASE_MS = 60_000;
const DEFAULT_LATE_EVENT_GUARD_MS = 5_000;

function normalizePath(value) {
  const parts = [];
  for (const part of String(value || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function isInside(path, root) {
  const normalized = normalizePath(path);
  const normalizedRoot = normalizePath(root);
  return !!normalized && !!normalizedRoot && normalized.startsWith(`${normalizedRoot}/`);
}

function parentPath(path) {
  const normalized = normalizePath(path);
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

function mapPath(path, renames) {
  const current = normalizePath(path);
  if (!current) return current;
  for (const operation of renames) {
    if (current === operation.from) return operation.to;
    if (current.startsWith(`${operation.from}/`)) return `${operation.to}/${current.slice(operation.from.length + 1)}`;
  }
  return current;
}

function pathIsDeleted(path, deletions) {
  const current = normalizePath(path);
  return deletions.some((operation) => current === operation.from || current.startsWith(`${operation.from}/`));
}

function cliError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

function validateRequestShape(request) {
  if (!request || typeof request !== "object") throw cliError("invalid_request", "The House CLI request must be an object.");
  if (Number(request.version) !== HOUSE_CLI_PROTOCOL_VERSION) {
    throw cliError("unsupported_version", `House CLI protocol version ${request.version} is not supported.`);
  }
  const transactionId = String(request.transactionId || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,160}$/.test(transactionId)) throw cliError("invalid_transaction_id", "A valid transaction ID is required.");
  const phase = String(request.phase || "").trim();
  if (!["health", "prepare", "commit", "abort"].includes(phase)) throw cliError("invalid_phase", `Unknown House CLI phase "${phase}".`);
  return { transactionId, phase };
}

function normalizeOperations(rawOperations, housePath) {
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) throw cliError("empty_operations", "At least one House operation is required.");
  const operations = rawOperations.map((raw, index) => {
    const type = String(raw && raw.type || "");
    const kind = String(raw && raw.kind || "");
    const from = normalizePath(raw && raw.from);
    const to = type === "rename" ? normalizePath(raw && raw.to) : "";
    if (!["rename", "delete"].includes(type)) throw cliError("invalid_operation", `Operation ${index + 1} has an invalid type.`);
    if (!["file", "folder"].includes(kind)) throw cliError("invalid_operation", `Operation ${index + 1} must identify a file or folder.`);
    if (!isInside(from, housePath)) throw cliError("source_outside_house", `Source "${from}" is not beneath "${normalizePath(housePath)}".`);
    if (type === "rename" && !isInside(to, housePath)) throw cliError("destination_outside_house", `Destination "${to}" is not beneath "${normalizePath(housePath)}".`);
    if (type === "rename" && from === to) throw cliError("no_op", `Source and destination are the same for "${from}".`);
    return { type, kind, from, ...(to ? { to } : {}) };
  });
  const sources = new Set();
  const destinations = new Set();
  for (const operation of operations) {
    if (sources.has(operation.from)) throw cliError("duplicate_source", `Source "${operation.from}" appears more than once.`);
    sources.add(operation.from);
    if (operation.to && destinations.has(operation.to)) throw cliError("duplicate_destination", `Destination "${operation.to}" appears more than once.`);
    if (operation.to) destinations.add(operation.to);
  }
  return operations;
}

async function storageExists(vault, path) {
  if (vault && vault.adapter && typeof vault.adapter.exists === "function") return !!(await vault.adapter.exists(path));
  return !!(vault && typeof vault.getAbstractFileByPath === "function" && vault.getAbstractFileByPath(path));
}

function avatarPath(entry) {
  const avatar = normalizeEntryAvatar(entry && entry.avatar) || entryAvatarFromProperties(entry && entry.properties);
  return avatar && normalizePath(avatar.imagePath) || "";
}

function entryPath(entry) {
  return normalizePath(entryVaultFilePath(entry, TAGSTUDIO_VAULT_FILE_SENTINEL));
}

function replaceManagedPath(entry, mapper) {
  const currentPath = entryPath(entry);
  const nextPath = mapper(currentPath);
  if (currentPath && nextPath !== currentPath) {
    if (String(entry.node_id || "")) entry.node_id = nextPath;
    else entry.properties = Object.assign({}, entry.properties || {}, { node_file: nextPath });
    if (entry.name && !entryHasNameOverride(entry)) entry.name = pathBasename(nextPath);
  }
  if (entry.canvas_path && entry.canvas_path !== TAGSTUDIO_VAULT_FILE_SENTINEL) entry.canvas_path = mapper(entry.canvas_path);
  const properties = entry.properties && typeof entry.properties === "object" ? entry.properties : {};
  const nodeFile = normalizePath(properties.node_file);
  if (nodeFile && String(entry.node_id || "")) entry.properties = Object.assign({}, properties, { node_file: mapper(nodeFile) });
  const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
  if (avatar) {
    const nextAvatar = Object.assign({}, avatar, { imagePath: mapper(avatar.imagePath) });
    entry.avatar = nextAvatar;
    entry.properties = writeEntryAvatarProperties(entry.properties, nextAvatar);
  }
}

function removeEntryIds(data, deletedIds) {
  const matches = (value) => deletedIds.has(String(value));
  data.entries = (data.entries || []).filter((entry) => !matches(entry && entry.id));
  for (const name of ["fields", "tag_entries", "tag_compositions", "tag_entry_attribute_flags"]) {
    data[name] = (data[name] || []).filter((row) => !matches(row && row.entry_id));
  }
  if (data.full_graph && typeof data.full_graph === "object") {
    data.full_graph.nodes = (data.full_graph.nodes || []).filter((node) => !matches(node && node.id));
    data.full_graph.edges = (data.full_graph.edges || []).filter((edge) => !matches(edge && edge.source_id) && !matches(edge && edge.target_id));
  }
}

function rebuildHouseParents(data, housePath) {
  const folders = (data.entries || []).filter((entry) => entry && entry.node_type === "folder" && (entryPath(entry) === normalizePath(housePath) || isInside(entryPath(entry), housePath)));
  const byPath = new Map(folders.map((entry) => [entryPath(entry), entry]));
  const childIds = new Set(folders.filter((entry) => entryPath(entry) !== normalizePath(housePath)).map((entry) => String(entry.id)));
  const graph = data.full_graph && typeof data.full_graph === "object" ? data.full_graph : (data.full_graph = { nodes: [], edges: [] });
  const existingEdges = (graph.edges || []).filter((edge) => String(edge && edge.relation_type || "") === "contains" && childIds.has(String(edge && edge.target_id)));
  graph.edges = (graph.edges || []).filter((edge) => !(String(edge && edge.relation_type || "") === "contains" && childIds.has(String(edge && edge.target_id))));
  for (const entry of folders) {
    const path = entryPath(entry);
    if (path === normalizePath(housePath)) continue;
    const parent = byPath.get(parentPath(path));
    if (!parent) throw cliError("missing_parent_entry", `No House Entry exists for parent "${parentPath(path)}".`);
    const existing = existingEdges.find((edge) => String(edge.source_id) === String(parent.id) && String(edge.target_id) === String(entry.id));
    graph.edges.push(existing || {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `edge:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      source_id: parent.id,
      target_id: entry.id,
      relation_type: "contains",
      properties: {}
    });
  }

}

function existingIconForHouseFolder(vault, folderPath, housePath, iconsPath) {
  const iconsRoot = vault && typeof vault.getAbstractFileByPath === "function"
    ? vault.getAbstractFileByPath(normalizePath(iconsPath)) : null;
  if (!iconsRoot || !Array.isArray(iconsRoot.children)) return "";
  const normalizedFolder = normalizePath(folderPath);
  const candidate = iconsRoot.children.find((child) => child && !Array.isArray(child.children)
    && houseFolderPathForIcon(child.path, housePath, iconsPath) === normalizedFolder);
  return candidate ? normalizePath(candidate.path) : "";
}

function buildIconPlan(data, operations, housePath, iconsPath, vault) {
  const renames = operations.filter((operation) => operation.type === "rename").sort((a, b) => b.from.length - a.from.length);
  const deletions = operations.filter((operation) => operation.type === "delete");
  const renameActions = [];
  const deletePaths = new Set();
  const relinks = [];
  for (const entry of data.entries || []) {
    const currentPath = entryPath(entry);
    if (!currentPath || entry.node_type !== "folder" || !isInside(currentPath, housePath)) continue;
    const currentIcon = avatarPath(entry);
    if (!currentIcon || parentPath(currentIcon) !== normalizePath(iconsPath)) continue;
    if (pathIsDeleted(currentPath, deletions)) {
      deletePaths.add(currentIcon);
      continue;
    }
    const nextPath = mapPath(currentPath, renames);
    if (nextPath === currentPath || pathBasename(nextPath) === pathBasename(currentPath)) continue;
    // Prefer an existing matching image at the destination even when its
    // extension differs from the current avatar.  This prevents a folder move
    // from introducing `Name.png` next to a user-provided `Name.jpg`.
    const existingTarget = existingIconForHouseFolder(vault, nextPath, housePath, iconsPath);
    const target = existingTarget || iconPathForHouseFolder(nextPath, housePath, iconsPath, pathExtension(currentIcon) || ".png");
    const normalizedTarget = normalizePath(target);
    if (normalizedTarget !== currentIcon) {
      if (existingTarget && pathExtension(existingTarget).toLocaleLowerCase() !== pathExtension(currentIcon).toLocaleLowerCase()) {
        relinks.push({ from: currentIcon, to: normalizedTarget });
      }
      else renameActions.push({ from: currentIcon, to: normalizedTarget });
    }
  }
  const uniqueRenames = Array.from(new Map(renameActions.map((action) => [action.from, action])).values());
  return {
    renames: uniqueRenames,
    relinks: Array.from(new Map(relinks.map((action) => [action.from, action])).values()),
    deletes: [...deletePaths].filter((path) => !uniqueRenames.some((action) => action.from === path))
  };
}

async function preflightOperations({ vault, db, operations, housePath, iconsPath }) {
  const sources = new Set(operations.map((operation) => operation.from));
  const entries = db.data && db.data.entries || [];
  for (const operation of operations) {
    if (!await storageExists(vault, operation.from)) throw cliError("source_missing", `Source "${operation.from}" does not exist.`);
    const cachedSource = vault && typeof vault.getAbstractFileByPath === "function" ? vault.getAbstractFileByPath(operation.from) : null;
    if (cachedSource) {
      const actualKind = Array.isArray(cachedSource.children) ? "folder" : "file";
      if (actualKind !== operation.kind) throw cliError("source_kind_mismatch", `Source "${operation.from}" is a ${actualKind}, not a ${operation.kind}.`);
    }
    const matchingEntries = entries.filter((entry) => entryPath(entry) === operation.from);
    // A House file can exist before it has been indexed by LadybugDB.  Its
    // deletion is still safe: the transaction records the filesystem change,
    // while the database projection simply has no entry to remove.  Renames
    // remain strict because their destination mapping needs an existing entry.
    if (matchingEntries.length === 0 && operation.type !== "delete") {
      throw cliError("database_source_missing", `LadybugDB has no Entry for "${operation.from}".`);
    }
    if (matchingEntries.length > 1) throw cliError("database_source_conflict", `LadybugDB has more than one Entry for "${operation.from}".`);
    const databaseKind = matchingEntries[0] && matchingEntries[0].node_type === "folder" ? "folder" : "file";
    if (matchingEntries.length > 0 && databaseKind !== operation.kind) {
      throw cliError("database_source_kind_mismatch", `LadybugDB does not identify "${operation.from}" as a ${operation.kind}.`);
    }
    if (operation.type === "rename" && await storageExists(vault, operation.to) && !sources.has(operation.to)) {
      throw cliError("destination_exists", `Destination "${operation.to}" already exists.`);
    }
  }
  const renames = operations.filter((operation) => operation.type === "rename").sort((a, b) => b.from.length - a.from.length);
  const folderNames = new Map();
  for (const entry of db.data && db.data.entries || []) {
    const current = entryPath(entry);
    if (!current || entry.node_type !== "folder" || !isInside(current, housePath)) continue;
    const next = mapPath(current, renames);
    const key = pathBasename(next).toLocaleLowerCase();
    if (folderNames.has(key) && folderNames.get(key) !== String(entry.id)) throw cliError("duplicate_folder_name", `House folder name "${pathBasename(next)}" would not be unique.`);
    folderNames.set(key, String(entry.id));
  }
  const iconPlan = buildIconPlan(db.data, operations, housePath, iconsPath, vault);
  const iconSources = new Set(iconPlan.renames.map((action) => action.from));
  for (const action of iconPlan.renames) {
    if (await storageExists(vault, action.to) && !iconSources.has(action.to)) throw cliError("icon_destination_collision", `House icon destination "${action.to}" already exists.`);
  }
  // Build the same clone used by commit while the filesystem is untouched.
  // This catches missing structural parents and malformed graph state before
  // Dired can perform an irreversible half of the transaction.
  const projected = projectDatabase(db.data, operations, housePath, iconPlan).data;
  const projectedFolders = new Set((projected.entries || [])
    .filter((entry) => entry && entry.node_type === "folder")
    .map(entryPath));
  for (const operation of operations) {
    if (operation.type === "rename" && !projectedFolders.has(parentPath(operation.to))) {
      throw cliError("database_destination_parent_missing", `LadybugDB has no folder Entry for destination parent "${parentPath(operation.to)}".`);
    }
  }
  return iconPlan;
}

async function verifyCommittedFilesystem(vault, operations) {
  const destinations = new Set(operations.filter((operation) => operation.type === "rename").map((operation) => operation.to));
  for (const operation of operations) {
    if (operation.type === "rename" && !await storageExists(vault, operation.to)) throw cliError("destination_missing", `Expected destination "${operation.to}" was not created.`);
    if (!destinations.has(operation.from) && await storageExists(vault, operation.from)) throw cliError("source_still_exists", `Source "${operation.from}" still exists.`);
  }
}

function ladybugReady(db) {
  return !!(db && db.enabled && db.data && db.fallbackMode === "ladybugdb"
    && typeof db.applyHouseCliProjection === "function");
}

async function applyIconPlan(vault, iconPlan, transactionId) {
  const moved = [];
  const deleted = [];
  const adapter = vault && vault.adapter;
  if (!adapter || typeof adapter.rename !== "function") throw cliError("adapter_unavailable", "The vault adapter cannot rename House icons.");
  try {
    for (let index = 0; index < iconPlan.renames.length; index++) {
      const action = iconPlan.renames[index];
      if (!await storageExists(vault, action.from)) continue;
      const temporary = `${parentPath(action.from)}/.canvas-filter-${transactionId.replace(/[^A-Za-z0-9_-]/g, "_")}-${index}${pathExtension(action.from)}`;
      await adapter.rename(action.from, temporary);
      moved.push({ from: action.from, temporary, to: action.to, finalized: false });
    }
    for (const action of moved) {
      await adapter.rename(action.temporary, action.to);
      action.finalized = true;
    }
    for (const path of iconPlan.deletes) {
      // External clients may already have trashed sidecars while the Vault
      // still exposes their cached TFiles. Use the adapter as disk truth.
      if (!await storageExists(vault, path)) continue;
      const file = vault.getAbstractFileByPath(path);
      if (!file || Array.isArray(file.children)) continue;
      try {
        const bytes = await vault.readBinary(file);
        await vault.delete(file);
        deleted.push({ path, bytes });
      } catch (error) {
        // The watcher/client may win the race after the existence check.
        // Ignore only confirmed absence; permissions and other I/O errors
        // must still stop commit and compensate changes made by this service.
        if (error && error.code === "ENOENT" && !await storageExists(vault, path)) continue;
        throw error;
      }
    }
  } catch (error) {
    await rollbackIconPlan(vault, { moved, deleted });
    throw error;
  }
  return { moved, deleted };
}

async function rollbackIconPlan(vault, applied) {
  const adapter = vault && vault.adapter;
  for (const action of [...(applied && applied.moved || [])].reverse()) {
    try {
      const current = action.finalized ? action.to : action.temporary;
      if (await storageExists(vault, current) && adapter && typeof adapter.rename === "function") await adapter.rename(current, action.from);
    } catch (_) {}
  }
  for (const item of applied && applied.deleted || []) {
    try { if (!await storageExists(vault, item.path)) await vault.createBinary(item.path, item.bytes); } catch (_) {}
  }
}

function projectDatabase(data, operations, housePath, iconPlan) {
  const next = JSON.parse(JSON.stringify(data));
  const renames = operations.filter((operation) => operation.type === "rename").sort((a, b) => b.from.length - a.from.length);
  const deletions = operations.filter((operation) => operation.type === "delete");
  const deletedIds = new Set((next.entries || []).filter((entry) => pathIsDeleted(entryPath(entry), deletions)).map((entry) => String(entry.id)));
  removeEntryIds(next, deletedIds);
  const iconRenames = [...(iconPlan.renames || []), ...(iconPlan.relinks || [])]
    .sort((a, b) => b.from.length - a.from.length);
  for (const entry of next.entries || []) {
    replaceManagedPath(entry, (path) => mapPath(mapPath(path, renames), iconRenames));
  }
  rebuildHouseParents(next, housePath);
  return { data: next, deletedEntryIds: [...deletedIds] };
}

function createHouseCliTransactionService(options) {
  const {
    vault, db, housePath, iconsPath,
    leaseMs = DEFAULT_TRANSACTION_LEASE_MS,
    lateEventGuardMs = DEFAULT_LATE_EVENT_GUARD_MS,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    now = () => Date.now(),
    onExpire = () => {},
    onAbort = () => {},
    onCommitted = () => {}
  } = options || {};
  let active = null;
  const completed = new Map();
  const recentGuards = new Map();

  const response = (transactionId, status, details = {}) => ({ ok: true, version: HOUSE_CLI_PROTOCOL_VERSION, transactionId, status, ...details });
  const fail = (transactionId, error) => ({ ok: false, version: HOUSE_CLI_PROTOCOL_VERSION, transactionId, status: "error", error: { code: error && error.code || "house_cli_error", message: error && error.message || String(error) } });
  const clearActive = () => {
    if (active && active.timer) clearTimeoutFn(active.timer);
    active = null;
  };
  const rememberPaths = (transaction) => {
    const until = now() + lateEventGuardMs;
    const addGuard = (path, subtree) => {
      const normalized = normalizePath(path);
      if (!normalized) return;
      recentGuards.set(`${subtree ? "tree" : "exact"}:${normalized}`, { path: normalized, subtree, until });
    };
    for (const operation of transaction.operations) {
      const subtree = operation.kind === "folder";
      addGuard(operation.from, subtree);
      if (operation.to) addGuard(operation.to, subtree);
    }
    for (const action of transaction.iconPlan && transaction.iconPlan.renames || []) {
      addGuard(action.from, false);
      addGuard(action.to, false);
    }
    for (const path of transaction.iconPlan && transaction.iconPlan.deletes || []) addGuard(path, false);
  };
  const lease = (transaction) => setTimeoutFn(() => {
    if (!active || active.transactionId !== transaction.transactionId) return;
    clearActive();
    try { onExpire(transaction); } catch (_) {}
  }, leaseMs);

  return {
    async handle(request) {
      let parsed;
      try { parsed = validateRequestShape(request); } catch (error) { return fail(String(request && request.transactionId || ""), error); }
      const { transactionId, phase } = parsed;
      try {
        if (phase === "health") {
          return response(transactionId, "healthy", { databaseReady: ladybugReady(db), housePath: normalizePath(housePath) });
        }
        if (!ladybugReady(db)) throw cliError("database_unavailable", "LadybugDB is not ready.");
        if (phase === "prepare") {
          if (completed.has(transactionId)) return completed.get(transactionId);
          const operations = normalizeOperations(request.operations, housePath);
          if (active) {
            if (active.transactionId === transactionId && JSON.stringify(active.operations) === JSON.stringify(operations)) return response(transactionId, "prepared", { operations });
            throw cliError("transaction_busy", `House transaction "${active.transactionId}" is still active.`);
          }
          const iconPlan = await preflightOperations({ vault, db, operations, housePath, iconsPath });
          active = { transactionId, operations, iconPlan, timer: null };
          active.timer = lease(active);
          return response(transactionId, "prepared", { operations });
        }
        if (phase === "abort") {
          if (completed.has(transactionId)) return completed.get(transactionId);
          if (active && active.transactionId === transactionId) {
            const aborted = active;
            clearActive();
            try { onAbort(aborted); } catch (_) {}
          }
          return response(transactionId, "aborted");
        }
        if (completed.has(transactionId)) return completed.get(transactionId);
        if (!active || active.transactionId !== transactionId) throw cliError("transaction_missing", `House transaction "${transactionId}" is not prepared.`);
        await verifyCommittedFilesystem(vault, active.operations);
        const appliedIcons = await applyIconPlan(vault, active.iconPlan, transactionId);
        let deletedEntryIds = [];
        try {
          // Icon I/O yields to the renderer. Project from the latest committed
          // Ladybug snapshot so an unrelated UI tag edit made during that I/O
          // is preserved rather than overwritten by the CLI transaction.
          const projection = projectDatabase(db.data, active.operations, housePath, active.iconPlan);
          if (typeof db.applyHouseCliProjection !== "function") throw cliError("database_projection_unavailable", "LadybugDB cannot apply a House CLI projection.");
          if (!await db.applyHouseCliProjection(projection.data)) throw cliError("database_projection_failed", "LadybugDB rejected the House CLI projection.");
          deletedEntryIds = projection.deletedEntryIds;
        } catch (error) {
          await rollbackIconPlan(vault, appliedIcons);
          throw error;
        }
        const result = response(transactionId, "committed", {
          results: active.operations.map((operation) => ({ ...operation, ok: true })),
          pathMappings: [
            ...active.operations
              .filter((operation) => operation.type === "rename")
              .map((operation) => ({ from: operation.from, to: operation.to, subtree: operation.kind === "folder", role: "house" })),
            ...(active.iconPlan && active.iconPlan.renames || [])
              .map((mapping) => ({ from: mapping.from, to: mapping.to, subtree: false, role: "icon" })),
            ...(active.iconPlan && active.iconPlan.relinks || [])
              .map((mapping) => ({ from: mapping.from, to: mapping.to, subtree: false, role: "icon" }))
          ],
          deletedEntryIds
        });
        rememberPaths(active);
        clearActive();
        completed.set(transactionId, result);
        if (completed.size > 100) completed.delete(completed.keys().next().value);
        try { onCommitted(result); } catch (_) {}
        return result;
      } catch (error) {
        return fail(transactionId, error);
      }
    },
    shouldSuppressEvent(...paths) {
      const normalized = paths.map(normalizePath).filter(Boolean);
      if (active && normalized.some((path) => isInside(path, housePath) || isInside(path, iconsPath))) return true;
      const timestamp = now();
      for (const [key, guard] of recentGuards) {
        if (guard.until <= timestamp) { recentGuards.delete(key); continue; }
        if (normalized.some((path) => path === guard.path || (guard.subtree && path.startsWith(`${guard.path}/`)))) return true;
      }
      return false;
    },
    dispose() {
      clearActive();
      completed.clear();
      recentGuards.clear();
    }
  };
}

module.exports = {
  HOUSE_CLI_PROTOCOL_VERSION,
  DEFAULT_TRANSACTION_LEASE_MS,
  normalizePath,
  isInside,
  mapPath,
  projectDatabase,
  createHouseCliTransactionService
};
