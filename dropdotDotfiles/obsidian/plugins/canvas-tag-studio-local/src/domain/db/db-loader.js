const import_path = require("path");
const { InlineTagStudioCompatDb } = require("./InlineTagStudioCompatDb.js");
let activeCompatDbClass = InlineTagStudioCompatDb;
let tagStudioDbLoadError = null;
/**
 * Resolve and require tagstudio-ladybugdb.js by its real absolute path.
 *
 * Obsidian executes plugin main.js in a context where the module's own
 * `__dirname` resolves to Obsidian's internal electron.asar bundle, NOT the
 * plugin's folder on disk — so a relative require can fail
 * with "Cannot find module .../electron.asar/renderer/tagstudio-ladybugdb.js".
 * We must compute the real plugin directory via the vault adapter and require
 * the explicit absolute path instead.
 */
function requireTagStudioLadybugDbModule(app, pluginId) {
  try {
    const adapter = app && app.vault && app.vault.adapter;
    if (!adapter || typeof adapter.getBasePath !== "function") {
      throw new Error("vault adapter has no getBasePath (mobile or non-desktop Obsidian?)");
    }
    const basePath = adapter.getBasePath();
    const configDir = app.vault.configDir || ".obsidian";
    const modulePath = import_path.join(basePath, configDir, "plugins", pluginId, "tagstudio-ladybugdb.js");
    // Obsidian can retain children of a disabled plugin in Node's require
    // cache. Reload this small wrapper on each enable so its persistence logic
    // actually matches the file in the plugin directory; the previous wrapper
    // has already closed its database during onunload().
    const moduleLoaders = [];
    if (typeof require === "function") moduleLoaders.push(require);
    if (typeof window !== "undefined" && typeof window.require === "function" && window.require !== require) {
      moduleLoaders.push(window.require);
    }
    for (const loader of moduleLoaders) {
      try {
        // These shared helpers also change during plugin updates. Retaining
        // their old exports would leave the external DB wrapper on the old
        // Canvas classification even though main.js has been rebuilt.
        for (const sourcePath of [modulePath,
          import_path.join(import_path.dirname(modulePath), "src/domain/node-created-at.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/utils/entry-name.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/utils/entry-avatar.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/utils/entry-vault-path.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/canvas-entry-migration.js"),
          import_path.join(import_path.dirname(modulePath), "src/plugin/canvas-entry-inventory.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/db/InlineTagStudioCompatDb.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/graph/graph-clipboard-patch.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/graph/graph-history-service.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/graph/canvas-entry-lifecycle.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/graph/graph-edit-preparation.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/instance-general-link-service.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/deferred-db-checkpoint.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/named-node-rename-service.js"),
          import_path.join(import_path.dirname(modulePath), "src/domain/services/house/house-filesystem-migration-service.js")]) {
          try {
          const cacheKey = typeof loader.resolve === "function" ? loader.resolve(sourcePath) : sourcePath;
          if (loader.cache && cacheKey) delete loader.cache[cacheKey];
          } catch (missingHelper) {}
        }
      } catch (cacheError) {}
    }
    console.log("Checking if modulePath exists:", require("fs").existsSync(modulePath));
    console.log("modulePath:", modulePath);
    let resolved;
    if (typeof window !== "undefined" && typeof window.require !== "undefined") {
        resolved = window.require(modulePath);
    } else {
        try {
            resolved = require(modulePath);
        } catch (e) {
            resolved = eval('require')(modulePath);
        }
    }
    tagStudioDbLoadError = null;
    return resolved;
  } catch (error) {
    console.error("DEBUG tagStudioDbLoadError:", error);
    tagStudioDbLoadError = error;
    return null;
  }
}
function enableLadybugDbWrapper(app, pluginId) {
  const loadedLbugDb = requireTagStudioLadybugDbModule(app, pluginId);
  if (loadedLbugDb && typeof loadedLbugDb.wrapCompatDb === "function") {
    // Always wrap — wrapCompatDb.initialize() handles unavailability itself
    // (fails loudly, never touches JSON). Gating on isAvailable() here would
    // silently fall back to the plain JSON-only base class.
    try {
      activeCompatDbClass = loadedLbugDb.wrapCompatDb(InlineTagStudioCompatDb);
      tagStudioDbLoadError = null;
      return true;
    } catch (error) {
      tagStudioDbLoadError = error;
      console.error("Failed to enable LadybugDB TagStudio DB wrapper:", error);
      return false;
    }
  } else if (!loadedLbugDb) {
    console.error("Failed to require tagstudio-ladybugdb.js:", tagStudioDbLoadError);
    return false;
  } else {
    tagStudioDbLoadError = new Error("tagstudio-ladybugdb.js loaded but wrapCompatDb export is missing");
    console.error(tagStudioDbLoadError.message);
    return false;
  }
}

function getTagStudioDbClass() { return activeCompatDbClass; }
function getTagStudioDbLoadError() { return tagStudioDbLoadError; }
module.exports = { enableLadybugDbWrapper, requireTagStudioLadybugDbModule, getTagStudioDbClass, getTagStudioDbLoadError, InlineTagStudioCompatDb };
