// macOS Finder's Undo of a folder move does not always reach Obsidian's
// filesystem watcher as a single atomic "rename" event. It can instead surface
// as either delete-then-create or create-then-delete. Left uncorrelated, those
// pairs look like unrelated operations and can replace the original Entry or
// reject the valid destination as a duplicate. This module pairs both event
// orders back into one rename within a short grace period. Same-basename moves
// use global House-name uniqueness. Name-changing renames use a unique
// same-parent candidate (or, for cross-parent subtree renames, an exact
// nonempty tree signature).
//
// Basename matching is safe here because House folder names are already
// enforced globally unique across the whole House tree (see
// duplicateHouseFolderName in house-folder-sync-service.js) - two House
// folders can never legitimately coexist with the same name. The one accepted
// tradeoff: a brand-new, unrelated folder created with the same name within the
// grace window would be mistaken for the deleted one reappearing. Keeping the
// grace period short minimizes that window.
const DEFAULT_HOUSE_FOLDER_MOVE_CORRELATION_GRACE_MS = 2000;

function createHouseFolderMoveCorrelator({
  graceMs = DEFAULT_HOUSE_FOLDER_MOVE_CORRELATION_GRACE_MS,
  setTimeoutFn = (typeof globalThis !== "undefined" ? globalThis.setTimeout : setTimeout),
  clearTimeoutFn = (typeof globalThis !== "undefined" ? globalThis.clearTimeout : clearTimeout)
} = {}) {
  const pendingDeletes = new Map();
  const pendingCreates = new Map();

  const keyFor = (basename) => String(basename || "").toLocaleLowerCase();
  const parentPath = (folderPath) => {
    const normalized = String(folderPath || "").replace(/\\/g, "/");
    const index = normalized.lastIndexOf("/");
    return index < 0 ? "" : normalized.slice(0, index);
  };
  const claimRenamedPath = (pending, folderPath, basename, metadata = {}) => {
    const requestedKey = keyFor(basename);
    const requestedParent = parentPath(folderPath);
    const candidates = [...pending.entries()].filter(([key, entry]) => key !== requestedKey && entry.folderPath !== folderPath);
    let matches = candidates.filter(([, entry]) => parentPath(entry.folderPath) === requestedParent);
    if (matches.length !== 1) {
      const signature = String(metadata.signature || "");
      matches = signature ? candidates.filter(([, entry]) => entry.signature && entry.signature === signature) : [];
    }
    if (matches.length !== 1) return null;
    const [key, entry] = matches[0];
    pending.delete(key);
    clearTimeoutFn(entry.timer);
    return entry.folderPath;
  };

  return {
    registerDelete(folderPath, basename, onExpire, metadata = {}) {
      const key = keyFor(basename);
      if (!key || !folderPath) return;
      const existing = pendingDeletes.get(key);
      if (existing) clearTimeoutFn(existing.timer);
      const timer = setTimeoutFn(() => {
        pendingDeletes.delete(key);
        if (typeof onExpire === "function") onExpire();
      }, graceMs);
      pendingDeletes.set(key, { folderPath, timer, signature: String(metadata.signature || "") });
    },
    claimForCreate(basename) {
      const key = keyFor(basename);
      if (!key) return null;
      const entry = pendingDeletes.get(key);
      if (!entry) return null;
      pendingDeletes.delete(key);
      clearTimeoutFn(entry.timer);
      return entry.folderPath;
    },
    claimRenameForCreate(folderPath, basename, metadata = {}) {
      return claimRenamedPath(pendingDeletes, folderPath, basename, metadata);
    },
    registerCreate(folderPath, basename, onExpire, metadata = {}) {
      const key = keyFor(basename);
      if (!key || !folderPath) return;
      const existing = pendingCreates.get(key);
      if (existing) clearTimeoutFn(existing.timer);
      const timer = setTimeoutFn(() => {
        pendingCreates.delete(key);
        if (typeof onExpire === "function") onExpire();
      }, graceMs);
      pendingCreates.set(key, { folderPath, timer, signature: String(metadata.signature || "") });
    },
    claimForDelete(basename) {
      const key = keyFor(basename);
      if (!key) return null;
      const entry = pendingCreates.get(key);
      if (!entry) return null;
      pendingCreates.delete(key);
      clearTimeoutFn(entry.timer);
      return entry.folderPath;
    },
    claimRenameForDelete(folderPath, basename, metadata = {}) {
      return claimRenamedPath(pendingCreates, folderPath, basename, metadata);
    },
    hasPending(basename) {
      return pendingDeletes.has(keyFor(basename));
    },
    hasPendingCreate(basename) {
      return pendingCreates.has(keyFor(basename));
    },
    dispose() {
      for (const { timer } of pendingDeletes.values()) clearTimeoutFn(timer);
      for (const { timer } of pendingCreates.values()) clearTimeoutFn(timer);
      pendingDeletes.clear();
      pendingCreates.clear();
    }
  };
}

module.exports = { createHouseFolderMoveCorrelator, DEFAULT_HOUSE_FOLDER_MOVE_CORRELATION_GRACE_MS };
