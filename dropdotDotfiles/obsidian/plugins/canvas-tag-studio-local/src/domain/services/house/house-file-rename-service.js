"use strict";

async function pathExists(adapter, path) {
  if (!adapter || typeof adapter.exists !== "function") {
    throw new Error("The vault storage adapter cannot verify file paths.");
  }
  return !!(await adapter.exists(path));
}

async function readRenameState(vault, oldPath, newPath) {
  const adapter = vault && vault.adapter;
  return {
    oldCached: !!(vault && vault.getAbstractFileByPath(oldPath)),
    newCached: !!(vault && vault.getAbstractFileByPath(newPath)),
    oldStored: await pathExists(adapter, oldPath),
    newStored: await pathExists(adapter, newPath)
  };
}

function isVerifiedRenameState(state) {
  return !!state && !state.oldCached && !state.oldStored && state.newCached && state.newStored;
}

async function rollbackVaultFileRename(vault, oldPath, newPath) {
  const adapter = vault && vault.adapter;
  const newFile = vault && vault.getAbstractFileByPath(newPath);
  try {
    if (newFile && vault && typeof vault.rename === "function") {
      await vault.rename(newFile, oldPath);
    } else if (await pathExists(adapter, newPath)) {
      if (!adapter || typeof adapter.rename !== "function") {
        throw new Error("The vault storage adapter cannot restore the original file.");
      }
      await adapter.rename(newPath, oldPath);
    }
  } catch (error) {
    return { ok: false, error };
  }

  try {
    const oldStored = await pathExists(adapter, oldPath);
    const newStored = await pathExists(adapter, newPath);
    return { ok: oldStored && !newStored };
  } catch (error) {
    return { ok: false, error };
  }
}

function renameError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

async function renameVaultFileAndVerify(vault, file, oldPath, newPath) {
  if (!vault || typeof vault.rename !== "function") {
    throw renameError("rename_unavailable", "Obsidian's vault rename service is unavailable.");
  }

  const before = await readRenameState(vault, oldPath, newPath);
  if (!before.oldCached || !before.oldStored) {
    throw renameError("source_missing", `The source file no longer exists at "${oldPath}".`);
  }
  if (before.newCached || before.newStored) {
    throw renameError("destination_exists", `A file already exists at "${newPath}".`);
  }

  let renameFailure = null;
  try {
    await vault.rename(file, newPath);
  } catch (error) {
    renameFailure = error;
  }

  let after;
  try {
    after = await readRenameState(vault, oldPath, newPath);
  } catch (verificationError) {
    const rollback = await rollbackVaultFileRename(vault, oldPath, newPath);
    throw renameError("rename_not_verified", verificationError.message, {
      cause: renameFailure || verificationError,
      rollback
    });
  }
  if (isVerifiedRenameState(after)) {
    return { oldPath, newPath, state: after };
  }

  let rollback = null;
  if (after.newStored && !after.oldStored) {
    rollback = await rollbackVaultFileRename(vault, oldPath, newPath);
  }
  const message = renameFailure && renameFailure.message
    ? renameFailure.message
    : `Obsidian did not complete the physical rename to "${newPath}".`;
  throw renameError("rename_not_verified", message, { cause: renameFailure, state: after, rollback });
}

async function renameVaultFileTransaction(options) {
  const { vault, file, oldPath, newPath, commit } = options || {};
  await renameVaultFileAndVerify(vault, file, oldPath, newPath);
  try {
    if (typeof commit === "function") await commit();
  } catch (cause) {
    const rollback = await rollbackVaultFileRename(vault, oldPath, newPath);
    throw renameError("metadata_commit_failed", cause && cause.message ? cause.message : "Could not update Entry paths.", {
      cause,
      rollback
    });
  }
  return { oldPath, newPath };
}

module.exports = {
  readRenameState,
  isVerifiedRenameState,
  rollbackVaultFileRename,
  renameVaultFileAndVerify,
  renameVaultFileTransaction
};
