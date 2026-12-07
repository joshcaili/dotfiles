const { planCanvasEntryMigration, migrateCanvasEntryPaths } = require("../../domain/services/canvas-entry-migration.js");
const { createScopedPatch, equal } = require("../../domain/services/graph/graph-clipboard-patch.js");
const { runGraphOperation, scope, sameScope } = require("../../domain/services/graph/graph-history-service.js");
const { protectedCuts } = require("../../domain/services/system-graph-clipboard.js");
const { refresh } = require("../../domain/services/graph/graph-cut-paste.js");
const { reviewEmptyCanvasEntries, cutEntryIds } = require("../../domain/services/graph/canvas-entry-lifecycle.js");
const { Modal } = require("obsidian");
const { readCanvasInventory } = require("../canvas-entry-inventory.js");

function registerCanvasEntryMigrationCommands(plugin, Notice) {
  let running = false;
  for (const apply of [false, true]) plugin.addCommand({
    id: apply ? "migrate-legacy-canvas-entries" : "audit-legacy-canvas-entries",
    name: apply ? "Database: Migrate uniquely matched legacy Canvas Entries" : "Database: Audit legacy Canvas Entries",
    callback: async () => {
      if (running) return;
      running = true;
      try {
        const { db, app: { vault } } = plugin;
        if (!db?.enabled || db.fallbackMode !== "ladybugdb") throw new Error("LadybugDB is not ready.");
        const plan = async () => {
          const { canvases } = await readCanvasInventory(vault);
          if (plugin.db !== db || plugin._tagStudioUnloading || db._rebuilding) throw new Error("The database changed during the audit.");
          return planCanvasEntryMigration(db.data.entries, canvases, path => !!vault.getAbstractFileByPath(path));
        };
        let report = await plan();
        let backup;
        if (apply && report.moves.length) {
          if (protectedCuts(plugin).length) throw new Error("Paste or undo pending Tag Studio cuts before migrating Canvas Entries.");
          backup = await db.exportBackup();
          const backedUpData = db.data;
          report = await plan();
          if (db.data !== backedUpData) throw new Error("The database changed after the backup. Run the migration again.");
          if (protectedCuts(plugin).length) throw new Error("A Tag Studio cut is pending. Paste or undo it before migrating Canvas Entries.");
          if (report.moves.length) {
            const before = db.data;
            const patch = createScopedPatch(before, migrateCanvasEntryPaths(before, report.moves));
            runGraphOperation(plugin, "Migrate legacy Canvas Entry paths", () => {
              if (!db.applyGraphClipboardPatch(patch)) throw new Error("Could not save the Canvas Entry migration.");
            });
            refresh(plugin);
            try { await db._flushLadybug(); }
            catch (error) {
              throw new Error(`Canvas Entries changed in this session, but saving the changes to disk failed. Backup: ${backup}`, { cause: error });
            }
          }
        }
        console.info("Canvas Tag Studio legacy Canvas Entry migration", { applied: apply, backup, ...report });
        const verb = apply ? "migrated" : "ready to migrate";
        new Notice(`${report.moves.length} Canvas Entries ${verb}. ${report.unresolved.length} need review. See the developer console for details.`, 12000);
      } catch (error) {
        console.error("Canvas Tag Studio legacy Canvas Entry migration failed", error);
        new Notice(error.message, 12000);
      } finally {
        running = false;
      }
    }
  });
  plugin.addCommand({ id: "review-empty-canvas-entries", name: "Database: Review empty Canvas Entries",
    callback: async () => {
      if (running) return;
      running = true;
      try {
        const reviewedScope = scope(plugin);
        const { db } = reviewedScope;
        const vault = plugin.app.vault;
        const assertActiveDatabase = () => {
          if (!sameScope(reviewedScope, scope(plugin))) throw new Error("The active database changed during review.");
          if (!db?.enabled || db._closed || db._rebuilding || plugin._tagStudioUnloading
            || typeof db.applyGraphClipboardPatch !== "function") throw new Error("The active database is unavailable.");
        };
        const inspect = ({ canvases, assertUnchanged }) => {
          assertActiveDatabase();
          assertUnchanged();
          return reviewEmptyCanvasEntries(db.data, canvases, value => !!vault.getAbstractFileByPath(value), cutEntryIds(protectedCuts(plugin)));
        };
        assertActiveDatabase();
        const report = inspect(await readCanvasInventory(vault, "review"));
        console.info("Canvas Tag Studio empty Entry review", report);
        const eligible = report.ids.length;
        const unresolved = report.review.length;
        const summary = `${eligible} empty Canvas ${eligible === 1 ? "Entry qualifies" : "Entries qualify"}.`
          + ` ${unresolved} ${unresolved === 1 ? "binding needs" : "bindings need"} review.`;
        if (!report.ids.length) { new Notice(summary); return; }
        const confirmed = await new Promise(resolve => {
          const modal = new Modal(plugin.app);
          let apply = false;
          modal.onOpen = () => {
            modal.titleEl.setText("Review empty Canvas Entries");
            modal.contentEl.createEl("p", { text: summary });
            modal.contentEl.createEl("p", { text: "You can undo the cleanup with Tag Studio graph undo." });
            modal.contentEl.createEl("button", { text: "Cancel" }).addEventListener("click", () => modal.close());
            modal.contentEl.createEl("button", { text: "Remove empty Entries", cls: "mod-warning" })
              .addEventListener("click", () => { apply = true; modal.close(); });
          };
          modal.onClose = () => resolve(apply);
          modal.open();
        });
        if (!confirmed) return;
        assertActiveDatabase();
        const inventory = await readCanvasInventory(vault, "review");
        const current = inspect(inventory);
        if (!equal(report.bindings, current.bindings)) throw new Error("The eligible Entries changed. Review them again before cleaning up.");
        const ids = new Set(current.ids);
        runGraphOperation(plugin, "Remove empty Canvas Entries", () => {
          const before = db.data;
          const after = { ...before, entries: before.entries.filter(entry => !ids.has(String(entry.id))) };
          if (!db.applyGraphClipboardPatch(createScopedPatch(before, after))) throw new Error("Could not remove empty Canvas Entries.");
        }, { galleryRefresh: "attachments" });
        refresh(plugin, { galleryRefresh: "attachments" });
        new Notice(`Removed ${ids.size} empty Canvas ${ids.size === 1 ? "Entry" : "Entries"}.`);
      } catch (error) {
        new Notice(error.message, 12000);
      } finally {
        running = false;
      }
    }
  });
}

module.exports = { registerCanvasEntryMigrationCommands };
