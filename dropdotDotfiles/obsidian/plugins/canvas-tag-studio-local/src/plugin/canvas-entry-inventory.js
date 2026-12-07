const { planCanvasEntryMigration, migrateCanvasEntryPaths } = require("../domain/services/canvas-entry-migration.js");

async function readCanvasInventory(vault, operation = "migration") {
  const canvases = [];
  const canvasFiles = () => vault.getFiles().filter(file => file.extension.toLowerCase() === "canvas");
  const revisions = new Map();
  for (const file of canvasFiles()) {
    const { mtime, size } = file.stat;
    const path = file.path;
    revisions.set(path, { mtime, size });
    try {
      const { nodes } = JSON.parse(await vault.read(file));
      if (!Array.isArray(nodes) || nodes.some(node => typeof node?.id !== "string" || typeof node.type !== "string")) {
        throw new Error("Invalid card list");
      }
      canvases.push({ path, nodes });
    } catch (error) {
      throw new Error(`Cannot read ${path} for Canvas Entry ${operation}.`, { cause: error });
    }
  }
  const assertUnchanged = () => {
    const currentFiles = canvasFiles();
    if (currentFiles.length !== revisions.size || currentFiles.some(file => {
      const revision = revisions.get(file.path);
      return revision?.mtime !== file.stat.mtime || revision?.size !== file.stat.size;
    })) throw new Error(`Canvas files changed during the ${operation}. Try again.`);
  };
  assertUnchanged();
  return { canvases, assertUnchanged };
}

async function normalizeCanvasEntryImport(data, vault) {
  if (typeof vault?.getFiles !== "function" || typeof vault.read !== "function"
    || typeof vault.getAbstractFileByPath !== "function" || !data.entries.length) return data;

  const { canvases, assertUnchanged } = await readCanvasInventory(vault, "import");
  assertUnchanged();
  const { moves, unresolved } = planCanvasEntryMigration(data.entries, canvases, path => !!vault.getAbstractFileByPath(path));
  if (unresolved.length) {
    console.warn("Canvas Tag Studio import retained legacy Canvas Entries that need manual binding.", unresolved);
  }
  return moves.length ? migrateCanvasEntryPaths(data, moves) : data;
}

module.exports = { readCanvasInventory, normalizeCanvasEntryImport };
