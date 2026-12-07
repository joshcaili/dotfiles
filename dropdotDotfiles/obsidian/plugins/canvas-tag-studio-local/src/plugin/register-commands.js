const { registerEntryEditHistoryCommand } = require("../domain/services/entry-edit-history.js");
/**
 * Registers command-palette actions and the Tag Studio settings tab.
 */
const { registerGraphMoveCommand } = require("./register-graph-move-command.ts");
const { registerCanvasNodeDateCommands } = require("./commands/canvas-node-date-commands.js");
const { registerCanvasEntryMigrationCommands } = require("./commands/canvas-entry-migration-commands.js");

function registerTagStudioCommands(plugin, dependencies) {
  const {
    import_obsidian,
    import_canvas_node_index,
    import_tagstudio_panel_view,
    SyncDirectionModal,
    TagCommandPaletteModal,
    TagSelectionModal,
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
    TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
    TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE,
    TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
    TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE,
    TAGSTUDIO_FULL_GRAPH_VIEW_TYPE,
    TAGSTUDIO_VAULT_FILE_SENTINEL
  } = dependencies;



    registerGraphMoveCommand(plugin, { Notice: import_obsidian.Notice });
    registerEntryEditHistoryCommand(plugin, import_obsidian.Notice);
    registerCanvasNodeDateCommands(plugin, import_obsidian.Notice);
    registerCanvasEntryMigrationCommands(plugin, import_obsidian.Notice);
    for (const redo of [false, true]) plugin.addCommand({
      id: redo ? "tagstudio-graph-redo" : "tagstudio-graph-undo",
      name: redo ? "Graph: Redo" : "Graph: Undo",
      checkCallback: checking => {
        const service = require("../domain/services/graph/graph-history-service.js");
        const history = service.historyFor(plugin);
        const available = !!plugin.db?.enabled && !!(redo ? history.redo : history.undo).length;
        if (!checking && available) void service.replayGraphHistory(plugin, redo);
        return available;
      }
    });
    require("../domain/services/graph/graph-history-service.js").registerGraphHistoryShortcuts(plugin);


    plugin.addCommand({
      id: 'tagstudio-open-gallery-sidebar',
      name: 'New tab: Open Canvas Group Preview Gallery',
      callback: () => plugin.openSavedPreviewGallery()
    });
    plugin.addCommand({
      id: 'tagstudio-open-gallery-current-tab',
      name: 'Replace tab: Open Canvas Group Preview Gallery',
      callback: () => plugin.openSavedPreviewGallery(null, 'current')
    });



    plugin.addCommand({
      id: "open-hierarchy-superset-editor",
      name: "Open Hierarchy / Superset Editor",
      callback: () => plugin.openHierarchySupersetPage()
    });

    plugin.addCommand({
      id: "open-tagstudio-full-graph",
      name: "Open full graph",
      callback: () => plugin.openFullGraphPage()
    });

    plugin.addCommand({
      id: "tagstudio-merge-duplicate-preset-tags",
      name: "Tags: Merge duplicate preset tags",
      callback: () => {
        try {
          const result = plugin.mergeDuplicatePresetTags();
          if (result && result.unavailable) {
            new import_obsidian.Notice("Tag database is not ready.");
            return;
          }
          if (!result || !result.merged) {
            new import_obsidian.Notice("No duplicate preset tags were found.");
            return;
          }
          new import_obsidian.Notice(`Merged ${result.merged} duplicate preset tag instance(s) across ${result.groups.length} tag name/preset group(s).`, 12000);
        } catch (error) {
          console.error("Canvas Tag Studio: failed to merge duplicate preset tags", error);
          new import_obsidian.Notice(`Could not merge duplicate preset tags: ${error && error.message ? error.message : error}`, 12000);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-reconcile-house-image-entries",
      name: "House: Reconcile image Entries",
      callback: async () => {
        try {
          const result = await plugin.reconcileHouseImageEntries();
          new import_obsidian.Notice(`House images: ${result.created} created, ${result.repaired} repaired, ${result.consolidated || 0} duplicate group(s) consolidated, ${result.skipped} already current.`);
        } catch (error) {
          new import_obsidian.Notice(`Could not reconcile House images: ${error && error.message ? error.message : error}`);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-repair-house-icons-from-clone",
      name: "House: Restore original icons from House copy 2",
      callback: async () => {
        try {
          const result = await plugin.repairHouseIconsFromClone();
          const stats = result.stats || {};
          new import_obsidian.Notice(`House icons restored: ${stats.entriesToRestore || 0} originals copied, ${stats.entriesToDelete || 0} stale Entries deleted, ${stats.templateFilesToRemove || 0} templates removed.`, 16000);
        } catch (error) {
          const conflicts = error && error.plan && error.plan.errors || [];
          if (conflicts.length) console.error("Canvas Tag Studio House icon recovery conflicts:", conflicts);
          new import_obsidian.Notice(`House icon recovery stopped: ${error && error.message ? error.message : error}`, 12000);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-prepare-house-migration-cleanup",
      name: "House: Prepare migration cleanup report",
      callback: async () => {
        try {
          const result = await plugin.prepareHouseMigrationCleanup();
          const stats = result.stats || {};
          const missing = result.report && result.report.summary && result.report.summary.total || 0;
          new import_obsidian.Notice(`House cleanup complete: ${stats.redundantEntries || 0} duplicate Entries merged, ${stats.redundantHouseEdges || 0} redundant House links removed, ${stats.invalidFilesToRename || 0} files renamed. Review ${missing} missing-image candidate(s) in ${result.reportPath}. Live conversion remains blocked.`, 16000);
        } catch (error) {
          const conflicts = error && error.plan && error.plan.errors || [];
          if (conflicts.length) console.error("Canvas Tag Studio House cleanup conflicts:", conflicts);
          new import_obsidian.Notice(`House cleanup stopped: ${error && error.message ? error.message : error}`, 12000);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-apply-reviewed-house-missing-report",
      name: "House: Apply reviewed missing-image report",
      callback: async () => {
        try {
          const result = await plugin.applyReviewedHouseMigrationReport();
          new import_obsidian.Notice(`Reviewed House actions applied: ${result.deleted || 0} deleted, ${result.preserved || 0} preserved with placeholders. ${result.report.summary.total || 0} candidate(s) remain unresolved.`, 14000);
        } catch (error) {
          new import_obsidian.Notice(`Could not apply reviewed House report: ${error && error.message ? error.message : error}`, 12000);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-migrate-house-hierarchical-filesystem",
      name: "House: Convert to hierarchical folders and mirrored icons",
      callback: async () => {
        try {
          const result = await plugin.migrateHouseFilesystem();
          if (result.alreadyCurrent) {
            new import_obsidian.Notice("House filesystem is already hierarchical.");
            return;
          }
          const stats = result.stats || {};
          new import_obsidian.Notice(`House migration complete: ${stats.entries || 0} Entries, ${stats.filesToMove || 0} avatars moved, ${stats.placeholdersToCreate || 0} placeholders created.`, 12000);
        } catch (error) {
          const conflicts = error && error.plan && error.plan.errors || [];
          if (conflicts.length) console.error("Canvas Tag Studio House migration conflicts:", conflicts);
          new import_obsidian.Notice(`House migration stopped: ${error && error.message ? error.message : error}`, 12000);
        }
      }
    });

    plugin.addCommand({
      id: "tagstudio-overwrite-selected-gallery-cards-with-preset",
      name: "Gallery: Overwrite selected cards with preset",
      callback: () => plugin.beginGalleryPresetOverwriteFromCommand()
    });

    plugin.addCommand({
      id: "export-database-backup",
      name: "LadybugDB: Export Database Backup",
      callback: async () => {
        if (!plugin.db || typeof plugin.db.exportBackup !== "function") {
          new import_obsidian.Notice("LadybugDB is not ready.");
          return;
        }
        try {
          const filename = await plugin.db.exportBackup();
          new import_obsidian.Notice(`Database backup created: ${filename}`);
        } catch (err) {
          const detail = err && err.message ? err.message : String(err);
          new import_obsidian.Notice(`Failed to export backup: ${detail}`);
        }
      }
    });

    plugin.addCommand({
      id: "sync-neo4j-ladybugdb",
      name: "Sync between LadybugDB and Neo4j",
      callback: () => {
        new SyncDirectionModal(plugin.app, plugin).open();
      }
    });
    plugin.addCommand({
      id: "reload-ladybugdb-from-compat-json",
      name: "LadybugDB: Overwrite database from tagstudio_compat.json",
      callback: async () => {
        if (!plugin.db || typeof plugin.db.reloadFromCompatJson !== "function") {
          new import_obsidian.Notice("LadybugDB is not ready.");
          return;
        }
        try {
          const res = await plugin.db.reloadFromCompatJson();
          if (typeof plugin.invalidateGraphNodeImageCaches === "function") plugin.invalidateGraphNodeImageCaches();
          new import_obsidian.Notice(`LadybugDB updated with ${res.tags.length} tags and ${res.entries.length} entries!`);
          if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
          if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
        } catch (err) {
          new import_obsidian.Notice(`Failed to reload from tagstudio_compat.json: ${err.message}`);
        }
      }
    });
    plugin.addCommand({
      id: "restore-historical-is-a-hierarchy",
      name: "LadybugDB: Restore historical is_a hierarchy",
      callback: async () => {
        if (!plugin.db || typeof plugin.db.restoreHistoricalIsAHierarchy !== "function") {
          new import_obsidian.Notice("LadybugDB is not ready.");
          return;
        }
        try {
          const result = await plugin.db.restoreHistoricalIsAHierarchy();
          const snapshot = result.snapshotPath ? " Recovery snapshot created." : "";
          new import_obsidian.Notice(`Restored ${result.restored} historical is_a links; ${result.alreadyPresent} already present; ${result.skippedMissingEndpoints} skipped.${snapshot}`);
          if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
          if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
        } catch (err) {
          new import_obsidian.Notice(`Failed to restore historical is_a hierarchy: ${err.message}`);
        }
      }
    });
    plugin.addCommand({
      id: "remove-duplicate-contains-relations",
      name: "LadybugDB: Remove duplicate contains relations",
      callback: async () => {
        if (!plugin.db || typeof plugin.db.removeDuplicateFullGraphRelations !== "function") {
          new import_obsidian.Notice("LadybugDB is not ready.");
          return;
        }
        try {
          const result = await plugin.db.removeDuplicateFullGraphRelations("contains");
          const snapshot = result.snapshotPath ? " Recovery snapshot created." : "";
          new import_obsidian.Notice(`Removed ${result.removed} duplicate contains relations.${snapshot}`);
          if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
          if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
        } catch (err) {
          new import_obsidian.Notice(`Failed to remove duplicate contains relations: ${err.message}`);
        }
      }
    });
    plugin.addCommand({
      id: "open-focused-entry-in-emacs",
      name: "Open focused entry in Emacs",
      callback: async () => {
        const activeView = plugin.app.workspace.activeLeaf?.view;
        const gallery = typeof activeView?.getSelectedTagTargets === "function"
          ? activeView
          : plugin.gallerySelectionOwner?.isGalleryKeyboardContext?.()
            ? plugin.gallerySelectionOwner : null;
        if (gallery) {
          const selected = gallery.getSelectedTagTargets();
          if ((gallery.selectedGalleryCardKeys?.size ?? selected.length) !== 1 || selected.length !== 1) {
            new import_obsidian.Notice("Select exactly one gallery card to open in Emacs.");
            return;
          }
          try {
            const { canvasPath, nodeId } = selected[0];
            const entry = plugin.getEntryDetails(canvasPath, nodeId)?.entry;
            const node = canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL
              ? { id: nodeId, type: "file", file: nodeId }
              : await plugin.getNodeByCanvasPathNodeId(canvasPath, nodeId);
            const emacs = require("./open-entry-in-emacs.js");
            const file = emacs.focusedEntryFile({ app: plugin.app, plugin }, entry?.id, node);
            await emacs.openEntryInEmacs(plugin.app.vault, file);
            await plugin.canvasNodeDates?.markOpened(canvasPath, nodeId);
          } catch (error) {
            new import_obsidian.Notice(error && error.message ? error.message : String(error));
          }
          return;
        }
        const context = plugin.getActiveCanvasContext();
        if (!context || !context.file) {
          new import_obsidian.Notice("Open a canvas and focus an entry first.");
          return;
        }
        const selectedIds = plugin.getSelectedNodeIds(context.canvas) || [];
        let nodeId = selectedIds[0] || null;
        if (!nodeId
          && plugin.sidebarTarget
          && plugin.sidebarTarget.canvasPath === context.file.path
          && plugin.sidebarTarget.nodeId
          && (plugin.sidebarTargetActive || context.file.path === TAGSTUDIO_VAULT_FILE_SENTINEL)) {
          nodeId = plugin.sidebarTarget.nodeId;
        }
        const node = nodeId ? context.nodeIndex.get(nodeId) : null;
        if (!node) {
          new import_obsidian.Notice("Select or focus a Canvas entry first.");
          return;
        }
        try {
          const entryId = plugin.getEntryDetails(context.file.path, node.id)?.entry?.id;
          const emacs = require("./open-entry-in-emacs.js");
          const file = emacs.focusedEntryFile({ app: plugin.app, plugin }, entryId, node, context);
          await emacs.openEntryInEmacs(plugin.app.vault, file);
          await plugin.canvasNodeDates?.markOpened(context.file.path, nodeId);
        } catch (error) {
          new import_obsidian.Notice(error && error.message ? error.message : String(error));
        }
      }
    });
    plugin.addCommand({
      id: "open-tagstudio-sidebar",
      name: "open Canvas sidebar",
      callback: async () => {
        await plugin.activateSidebarView(import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE);
      }
    });
    plugin.addCommand({
      id: "open-tagstudio-all-canvases-browser-page",
      name: "Canvas: open preview page (All Canvases)",
      callback: async () => {
        let leaf = plugin.app.workspace.getLeavesOfType(TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE)[0];
        if (!leaf) {
          leaf = plugin.app.workspace.getLeaf("split", "vertical");
        }
        if (!leaf) {
          new import_obsidian.Notice("Could not open All Canvases Node Browser tab.");
          return;
        }
        try {
          await leaf.setViewState({
            type: TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
            active: true,
            state: {}
          });
          plugin.app.workspace.revealLeaf(leaf);
          if (typeof plugin.app.workspace.setActiveLeaf === "function") {
            plugin.app.workspace.setActiveLeaf(leaf, false, true);
          }
        } catch {
          new import_obsidian.Notice("Could not open All Canvases Node Browser tab.");
        }
      }
    });
        
    plugin.addCommand({
      id: "open-tagstudio-all-canvases-browser-page-focus-search",
      name: "Canvas: open preview page (All) (focus search)",
      callback: async () => {
        let leaf = plugin.app.workspace.getLeavesOfType(TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE)[0];
        if (!leaf) {
          leaf = plugin.app.workspace.getLeaf("split", "vertical");
        }
        if (!leaf) {
          new import_obsidian.Notice("Could not open All Canvases Node Browser tab.");
          return;
        }
        try {
          await leaf.setViewState({
            type: TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
            active: true,
            state: {}
          });
          plugin.app.workspace.revealLeaf(leaf);
          if (typeof plugin.app.workspace.setActiveLeaf === "function") {
            plugin.app.workspace.setActiveLeaf(leaf, false, true);
          }
          if (leaf.view && typeof leaf.view.focusSearch === "function") {
            window.setTimeout(() => leaf.view.focusSearch(), 50);
          }
        } catch {
          new import_obsidian.Notice("Could not open All Canvases Node Browser tab.");
        }
      }
    });
    plugin.addCommand({
      id: "tagstudio-add-tag-from-command",
      name: "Global: Add tag to selected card(s)/node(s)",
      checkCallback: checking => require("./commands/tag-add-command-context.js").checkTagAddCommand(
        plugin, checking, targets => plugin.beginGlobalTagAddFromCommand(targets))
    });
    plugin.addCommand({
      id: "tagstudio-create-saved-add-tag-command",
      name: "Global: Create saved Add-Tag command",
      callback: () => plugin.beginSavedAddTagCommandFactory()
    });
    plugin.addCommand({
      id: "tagstudio-create-saved-add-relation-command",
      name: "Global: Create saved Add-Relation command",
      callback: () => plugin.beginSavedAddRelationCommandFactory()
    });
    plugin.addCommand({
      id: "tagstudio-add-tag-to-active-file",
      name: "Global: Add tag to current active file",
      callback: () => {
        const activeFile = plugin.app.workspace.getActiveFile();
        if (!activeFile) {
          new import_obsidian.Notice("No active file found.");
          return;
        }
        const openTagPicker = () => {
          const existingTags = plugin.getExistingTagNames();
          new TagCommandPaletteModal(plugin.app, existingTags, async (tagValue, meta) => {
            const tagName = String(tagValue || "").trim();
            if (!tagName) return;
            
            if (meta && meta.created) {
              await plugin.promptForNewTagRelationships(tagName, void 0, { choosePreset: !!meta.forceCreate });
            }
            
            const node = { id: activeFile.path, type: activeFile instanceof import_obsidian.TFolder ? "folder" : "file", displayName: activeFile.name };
            const entryId = plugin.ensureEntryForNode(TAGSTUDIO_VAULT_FILE_SENTINEL, node, activeFile.name);
            
            if (!entryId) {
              new import_obsidian.Notice("Could not access metadata storage.");
              return;
            }
            
            plugin.addTagToEntry(entryId, tagName);
            const createdText = meta && meta.created ? " (created new tag)" : "";
            if (!meta || !meta.isMulti) {
              new import_obsidian.Notice(`Added tag "${tagName}" to "${activeFile.name}"${createdText}. Press Esc to stop.`);
              plugin.refreshSidebarViews();
              window.setTimeout(() => openTagPicker(), 0);
            } else {
              new import_obsidian.Notice(`Added tag "${tagName}" to "${activeFile.name}"${createdText}.`);
              plugin.refreshSidebarViews();
            }
          }).open();
        };
        openTagPicker();
      }
    });
    plugin.addCommand({
      id: "tagstudio-remove-tag-from-command",
      name: "Global: remove tag from selected file(s) Not work/node(s)",
      callback: async () => {
        const targets = plugin.getTagCommandTargets();
        if (!targets.length) {
          new import_obsidian.Notice("Select at least one canvas node/card.");
          return;
        }
        const uniqueTargets = Array.from(
          new Map(targets.map((t) => [`${t.canvasPath}::${t.nodeId}`, t])).values()
        );
        // Collect all unique tags from selected entries
        const allTags = new Set();
        const activeContext = plugin.getActiveCanvasContext();
        for (const target of uniqueTargets) {
          let details = null;
          if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
            const entryId = plugin.ensureEntryForVaultPdf(target.nodeId);
            if (entryId) {
              details = plugin.getEntryDetails(TAGSTUDIO_VAULT_FILE_SENTINEL, target.nodeId);
            }
          } else {
            let node = null;
            if (activeContext && activeContext.file.path === target.canvasPath) {
              node = activeContext.nodeIndex.get(target.nodeId);
            }
            if (!node) {
              node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
            }
            if (node) {
              details = plugin.getEntryDetails(target.canvasPath, target.nodeId);
            }
          }
          if (details && details.tags) {
            for (const tag of details.tags) {
              allTags.add(tag.name);
            }
          }
        }
        const tagOptions = Array.from(allTags).sort((a, b) => a.localeCompare(b));
        tagOptions.unshift("all");
        const openTagRemover = () => {
          new TagCommandPaletteModal(plugin.app, tagOptions, async (tagValue) => {
            const selectedTag = String(tagValue || "").trim();
            if (!selectedTag) {
              return;
            }
            await require("../domain/services/graph/graph-history-service.js").runGraphOperation(plugin, "Global remove tags", async () => {
              if (plugin.db.runGraphEditBatch && plugin.removeTagsFromTargets) {
                const updatedCount = await plugin.removeTagsFromTargets(selectedTag, uniqueTargets);
                if (updatedCount > 0) {
                  new import_obsidian.Notice(`Removed ${selectedTag === "all" ? "all tags" : `tag "${selectedTag}"`} from ${updatedCount} node(s). Press Esc to stop.`);
                  plugin.refreshSidebarViews();
                }
                return;
              }
              let updatedCount = 0;
              const activeContextRemove = plugin.getActiveCanvasContext();
              for (const target of uniqueTargets) {
                let entryId = null;
                if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
                  entryId = plugin.ensureEntryForVaultPdf(target.nodeId);
                } else {
                  let node = null;
                  if (activeContextRemove && activeContextRemove.file.path === target.canvasPath) {
                    node = activeContextRemove.nodeIndex.get(target.nodeId);
                  }
                  if (!node) {
                    node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
                  }
                  if (!node) {
                    continue;
                  }
                  entryId = plugin.getEntryDetails(target.canvasPath, target.nodeId)?.entry?.id;
                }
                if (!entryId) {
                  continue;
                }
                if (selectedTag === "all") {
                  const details = plugin.getEntryDetails(target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL ? TAGSTUDIO_VAULT_FILE_SENTINEL : target.canvasPath, target.nodeId);
                  if (details && details.tags) {
                    for (const tag of details.tags) {
                      plugin.removeTagFromEntry(entryId, tag.id);
                    }
                  }
                } else {
                  const tagDef = plugin.getTagDefinition(selectedTag);
                  if (tagDef) {
                    plugin.removeTagFromEntry(entryId, tagDef.id);
                  }
                }
                updatedCount++;
              }
              if (updatedCount > 0) {
                new import_obsidian.Notice(`Removed ${selectedTag === "all" ? "all tags" : `tag "${selectedTag}"`} from ${updatedCount} node(s). Press Esc to stop.`);
                plugin.refreshSidebarViews();
              }
            });
            window.setTimeout(() => openTagRemover(), 0);
          }, {
            placeholder: "Search tags to remove...",
            instructions: [
              { command: "Enter", purpose: "Remove selected tag and continue" }
            ],
            allowCreate: false
          }).open();
        };
        openTagRemover();
      }
    });
    plugin.addCommand({
      id: "tagstudio-edit-tags",
      name: "Global: edit any graph node",
      callback: () => {
        const nodes = plugin.getNamedGraphNodes();
        if (!nodes.length) {
          new import_obsidian.Notice("No graph nodes with a name property found.");
          return;
        }
        new TagCommandPaletteModal(plugin.app, nodes, (node) => {
          void plugin.openGraphNodeEditor(node);
        }, {
          placeholder: "Search graph nodes by name...",
          // Labels identify the node, but are intentionally excluded from
          // matching so a label query never filters the name picker.
          searchTextFn: (node) => String(node.name),
          displayFn: (node) => `${node.name} — :${node.labels.join(":") || "()"}`,
          renderSuggestionFn: (node, el) => {
            el.createSpan({ text: String(node.name) });
            el.createSpan({ text: ` — :${node.labels.join(":") || "()"}`, cls: "tagstudio-command-node-label" });
          },
          instructions: [
            { command: "Enter", purpose: "Edit selected graph node" }
          ],
          allowCreate: false
        }).open();
      }
    });
    plugin.addCommand({
      id: "tagstudio-edit-edges",
      name: "Global: edit edge",
      callback: () => {
        const relations = plugin.getGlobalRelations();
        if (!relations.length) {
          new import_obsidian.Notice("No graph relations found to edit.");
          return;
        }
        new TagCommandPaletteModal(plugin.app, relations, (relation) => {
          plugin.openGlobalRelationEditor(relation);
        }, {
          placeholder: "Search relation names to edit...",
          searchTextFn: (relation) => relation.name,
          displayFn: (relation) => `${relation.name} — ${relation.count} connection${relation.count === 1 ? "" : "s"}`,
          instructions: [{ command: "Enter", purpose: "Edit selected relation" }],
          allowCreate: false
        }).open();
      }
    });
    plugin.addCommand({
      id: "tagstudio-edit-tags-current-canvas",
      name: "Canvas: edit ONLY tags existing in current canvas",
      callback: async () => {
        const context = plugin.getActiveCanvasContext();
        if (!context) {
          new import_obsidian.Notice("No active canvas found.");
          return;
        }
        const existingTags = await plugin.getCanvasTagNames(context.file.path);
        if (!existingTags.length) {
          new import_obsidian.Notice("No tags found in current canvas to edit.");
          return;
        }
        new TagSelectionModal(plugin.app, existingTags, (selectedTag, meta) => {
          if (meta && meta.created) {
            plugin.promptForNewTagRelationships(selectedTag, () => {
              plugin.openTagEditor(selectedTag);
            });
          } else {
            plugin.openTagEditor(selectedTag);
          }
        }).open();
      }
    });
    plugin.addCommand({
      id: "tagstudio-manage-ignored-paths",
      name: "Global: manage ignored files/folders",
      callback: async () => {
        const allFolders = await plugin.getAllVaultFolderPaths(true);
        const currentIgnored = plugin.getIgnoredPaths();
        const sortedFolders = allFolders.sort((a, b) => {
          const aIgnored = currentIgnored.includes(a);
          const bIgnored = currentIgnored.includes(b);
          if (aIgnored && !bIgnored) return -1;
          if (!aIgnored && bIgnored) return 1;
          return a.localeCompare(b);
        });
        const openIgnoredManager = (initialMode = 0) => {
          const modal = new TagCommandPaletteModal(plugin.app, sortedFolders, async (pathValue) => {
            const normalized = plugin.normalizeVaultPath(String(pathValue || "").trim());
            if (!normalized) {
              return;
            }
            const isCurrentlyIgnored = currentIgnored.includes(normalized);
            if (isCurrentlyIgnored) {
              const idx = currentIgnored.indexOf(normalized);
              if (idx >= 0) {
                currentIgnored.splice(idx, 1);
              }
            } else {
              currentIgnored.push(normalized);
            }
            await plugin.setIgnoredPaths(currentIgnored);
            new import_obsidian.Notice(`${isCurrentlyIgnored ? "Removed" : "Added"} ignored path: ${normalized}`);
            openIgnoredManager(modal.filterMode);
          }, { 
            isIgnoreManager: true, 
            initialFilterMode: initialMode,
            placeholder: "Toggle ignored paths (Tab to cycle Normal/Hidden)...",
            displayFn: (item) => currentIgnored.includes(item) ? `[IGNORED] ${item}` : item,
            onCancel: () => {
               plugin.refreshSidebarViews();
               new import_obsidian.Notice("Ignored paths updated.");
            }
          });
          modal.open();
        };
        openIgnoredManager();
      }
    });
    plugin.addCommand({
      id: "tagstudio-move-selected-to-folder",
      name: "Global: move selected cards/files to another folder",
      callback: async () => {
        const targets = plugin.getTagCommandTargets();
        if (!targets.length) {
          new import_obsidian.Notice("Select at least one card to move.");
          return;
        }
        const filesToMove = [];
        for (const target of targets) {
          if (target.canvasPath === TAGSTUDIO_VAULT_FILE_SENTINEL) {
            const file = plugin.app.vault.getAbstractFileByPath(target.nodeId);
            if (file) {
              filesToMove.push(file);
            }
          } else {
            const node = await plugin.getNodeByCanvasPathNodeId(target.canvasPath, target.nodeId);
            if (node && node.type === "file" && node.file) {
              const file = plugin.app.vault.getAbstractFileByPath(node.file);
              if (file) {
                filesToMove.push(file);
              }
            }
          }
        }
        if (!filesToMove.length) {
          new import_obsidian.Notice("No movable files/folders found in selection.");
          return;
        }
        const availableFolders = plugin.getAllVaultFolderPathsSync().filter((p) => !plugin.isIgnoredVaultPath(p));
        new TagCommandPaletteModal(plugin.app, availableFolders, async (folderPath, meta) => {
          const destPath = String(folderPath || "").trim().replace(/\/+$/, "");
          if (!destPath) {
            return;
          }
          let destFolder = plugin.app.vault.getAbstractFileByPath(destPath);
          if (!destFolder && meta && meta.created) {
            try {
              await plugin.app.vault.createFolder(destPath);
              destFolder = plugin.app.vault.getAbstractFileByPath(destPath);
            } catch (err) {
              new import_obsidian.Notice("Failed to create folder: " + destPath);
              return;
            }
          }
          if (!(destFolder instanceof import_obsidian.TFolder)) {
            new import_obsidian.Notice("Invalid destination folder.");
            return;
          }
          let movedCount = 0;
          for (const file of filesToMove) {
            try {
              const newPath = `${destFolder.path}/${file.name}`;
              if (file.path === newPath) {
                continue;
              }
              await plugin.app.fileManager.renameFile(file, newPath);
              movedCount++;
            } catch (err) {
              console.error(`Tag Studio: Failed to move ${file.path}`, err);
            }
          }
          if (movedCount > 0) {
            new import_obsidian.Notice(`Moved ${movedCount} item(s) to ${destFolder.path}`);
            plugin.refreshSidebarViews();
            const browserTypes = [
              TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
              TAGSTUDIO_ALL_CANVASES_BROWSER_VIEW_TYPE,
              TAGSTUDIO_UNIVERSAL_BROWSER_VIEW_TYPE
            ];
            for (const type of browserTypes) {
              plugin.app.workspace.getLeavesOfType(type).forEach((leaf) => {
                const view = leaf.view;
                if (view && typeof view.renderFromState === "function") {
                  view.renderFromState();
                }
              });
            }
          }
        }, {
          placeholder: "Select or type destination folder...",
          allowCreate: true,
          isFolderSelect: true,
          instructions: [
            { command: "Enter", purpose: "Move to selected/typed folder" },
            { command: "Cmd+1-9", purpose: "Quick select & move" },
            { command: "Opt+1-9", purpose: "Tab-complete folder name" },
            { command: "Shift+Enter", purpose: "Create new folder if missing, then move" }
          ]
        }).open();
      }
    });

    plugin.addCommand({
      id: "tagstudio-manage-ignored-tags",
      name: "Universal manage ignored tags for card search",
      callback: () => {
        const allTags = plugin.getTagAutocompleteItems();
        const currentIgnored = [...plugin.getIgnoredTags()];
        const sortedTags = allTags.sort((a, b) => {
          const aIgnored = currentIgnored.includes(a);
          const bIgnored = currentIgnored.includes(b);
          if (aIgnored && !bIgnored) return -1;
          if (!aIgnored && bIgnored) return 1;
          return a.localeCompare(b);
        });
        const openIgnoredManager = () => {
          new TagCommandPaletteModal(plugin.app, sortedTags, async (tagValue) => {
            const normalized = String(tagValue || "").trim();
            if (!normalized) {
              return;
            }
            if (currentIgnored.includes(normalized)) {
              // Remove
              const idx = currentIgnored.indexOf(normalized);
              if (idx >= 0) {
                currentIgnored.splice(idx, 1);
                new import_obsidian.Notice(`Removed "${normalized}" from ignored tags. Press Esc to save.`);
              }
            } else {
              // Add
              currentIgnored.push(normalized);
              currentIgnored.sort((a, b) => a.localeCompare(b));
              new import_obsidian.Notice(`Added "${normalized}" to ignored tags. Press Esc to save.`);
            }
            window.setTimeout(() => openIgnoredManager(), 0);
          }, {
            placeholder: "Toggle ignore status (select tag)",
            instructions: [
              { command: "Enter", purpose: "Toggle selected tag and continue" }
            ],
            allowCreate: false,
            displayFn: (tag) => currentIgnored.includes(tag) ? `${tag} (ignored)` : tag,
            onCancel: async () => {
              await plugin.setIgnoredTags(currentIgnored);
              new import_obsidian.Notice(`Saved ${currentIgnored.length} ignored tag(s).`);
            }
          }).open();
        };
        openIgnoredManager();
      }
    });
}

function registerTagStudioSecondaryCommands(plugin, dependencies) {
  const {
    import_obsidian,
    TagSelectionModal,
    TagCommandPaletteModal,
    CardGalleryView,
    CanvasFilterSettingTab,
    TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE,
    TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
  } = dependencies;

    plugin.addCommand({
      id: "color-nodes-by-tag",
      name: "Canvas: color nodes by TAG",
      checkCallback: plugin.ifActiveViewIsCanvas((canvas, canvasData) => {
        if (!plugin.db || !plugin.db.enabled) {
          new import_obsidian.Notice("Tag Studio DB is unavailable.");
          return;
        }
        const context = plugin.getActiveCanvasContext();
        if (!context) {
          return;
        }
        const tagRows = plugin.db.searchTags("", 500);
        const tagNames = tagRows.map((x) => x.name);
        if (tagNames.length === 0) {
          new import_obsidian.Notice("No tags in Tag Studio DB yet.");
          return;
        }
        new TagSelectionModal(plugin.app, tagNames, (tag) => {
          const colors = [
            { name: "Default (None)", value: "" },
            { name: "Red", value: "1" },
            { name: "Orange", value: "2" },
            { name: "Yellow", value: "3" },
            { name: "Green", value: "4" },
            { name: "Cyan", value: "5" },
            { name: "Purple", value: "6" }
          ];
          const colorNames = colors.map((c) => c.name);
          new TagCommandPaletteModal(
            plugin.app,
            colorNames,
            async (colorName, meta) => {
              let selectedColor = "";
              if (meta && meta.created) {
                selectedColor = colorName;
              } else {
                const found = colors.find((c) => c.name === colorName);
                selectedColor = found ? found.value : colorName;
              }
              const hits = await plugin.searchEntries(context.file.path, tag);
              const nodeIdsToColor = new Set(hits.map((x) => x.node_id));
              let appliedCount = 0;
              let useSetDataFallback = false;
              for (const node of canvas.nodes.values()) {
                if (nodeIdsToColor.has(node.id)) {
                  if (typeof node.setColor === "function") {
                    node.setColor(selectedColor, true);
                  } else {
                    node.color = selectedColor;
                    useSetDataFallback = true;
                  }
                  appliedCount++;
                }
              }
              if (appliedCount > 0) {
                if (useSetDataFallback) {
                  const data = canvas.getData();
                  for (const n of data.nodes) {
                    if (nodeIdsToColor.has(n.id)) {
                      n.color = selectedColor;
                    }
                  }
                  canvas.setData(data);
                }
                canvas.requestSave();
                new import_obsidian.Notice(`Set color for ${appliedCount} nodes with tag "${tag}".`);
              } else {
                new import_obsidian.Notice(`No nodes found with tag "${tag}".`);
              }
            },
            {
              placeholder: "Select color or type custom Hex code (e.g. #ff0000)",
              allowCreate: true,
              allowDirectEdit: true,
              instructions: [
                { command: "Enter", purpose: "Select color or use custom Hex" }
              ]
            }
          ).open();
        }).open();
      })
    });
        plugin.addCommand({
      id: "open-tagstudio-file-sidebar",
      name: "File: open right sidebar",
      callback: async () => {
        await plugin.activateSidebarView(TAGSTUDIO_FILE_SIDEBAR_VIEW_TYPE);
      }
    });
    
    plugin.addCommand({
      id: "open-house-sidebar",
      name: "Open House sidebar",
      callback: async () => {
        console.log("Executing Open House sidebar command...");
        try {
          await plugin.activateSidebarView(TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE);
        } catch (e) {
          console.error("Error opening House sidebar:", e);
        }
      }
    });
    plugin.addCommand({
      id: "tagstudio-gallery-insert-graph-path-search",
      name: "Gallery: Insert Graph Path into Search",
      checkCallback: (checking) => {
        const leaf = plugin.app.workspace.getActiveViewOfType(CardGalleryView);
        if (!leaf || typeof leaf.openGraphPathSearchPicker !== "function") return false;
        if (!checking) void leaf.openGraphPathSearchPicker();
        return true;
      }
    });
    plugin.addCommand({
      id: "tagstudio-focus-search",
      name: "Tag Studio: Focus search",
      checkCallback: (checking) => {
        const leaf = plugin.app.workspace.getActiveViewOfType(CardGalleryView);
        if (leaf) {
          if (!checking) {
            leaf.focusSearch();
          }
          return true;
        }
        return false;
      }
    });
    require("../ui/search/register-favorite-commands.js").registerFavoriteCommands(plugin, CardGalleryView);
    plugin.addSettingTab(new CanvasFilterSettingTab(plugin.app, plugin));
}

module.exports = { registerTagStudioCommands, registerTagStudioSecondaryCommands };
