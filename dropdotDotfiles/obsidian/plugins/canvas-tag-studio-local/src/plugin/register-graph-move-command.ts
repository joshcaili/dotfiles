const {
  performGraphMove,
  buildGraphMoveNodeIndex,
  graphMoveNodeDisplay,
  materializeLegacyFullGraphEdges,
  normalizeGraphMoveId,
  prepareGraphMove,
  resolveGraphMoveNode
} = require("../domain/services/graph/graph-move-service.ts");
const { graphPathDestinationCandidates } = require("./graph-path-destination-candidates.ts");

const createEdgeId = () => typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : require("crypto").randomUUID();

const defaultPrompt = (app: any, options: any) => require("../modals/graph-move-prompts.ts").promptForGraphMoveId(app, options);
const defaultRelationPrompt = (app: any, options: any) => require("../modals/graph-move-prompts.ts").promptForGraphMoveRelationType(app, options);

export function registerGraphMoveCommand(plugin: any, dependencies: any = {}) {
  const Notice = dependencies.Notice || require("obsidian").Notice;
  const promptForGraphMoveId = dependencies.promptForGraphMoveId || defaultPrompt;
  const promptForGraphMoveRelationType = dependencies.promptForGraphMoveRelationType || defaultRelationPrompt;
  const promptForGraphPathDestination = dependencies.promptForGraphPathDestination
    || ((candidates: any[]) => require("../modals/graph-path-picker.ts").promptForGraphPathDestination(plugin.app, plugin, candidates));

  const pathDestinationCandidates = (state: any, excludedIds: Set<string> = new Set()) =>
    graphPathDestinationCandidates(plugin, state, excludedIds);

  plugin.addCommand({
    id: "graph-move-path",
    name: "Graph: Move Path",
    callback: async () => {
      if (!plugin.db || !plugin.db.enabled || typeof plugin.db.getFullGraphState !== "function" || typeof plugin.db.moveGraphPathRelationships !== "function") {
        new Notice("Graph storage is not ready.");
        return;
      }
      const sourceInput = await promptForGraphMoveId(plugin.app, { title: "Enter source node ID", description: "Enter source node ID", placeholder: "Source node UUID" });
      if (sourceInput == null) return;
      const sourceId = normalizeGraphMoveId(sourceInput);
      const state = plugin.fullGraphStateSnapshot ? plugin.fullGraphStateSnapshot() : plugin.db.getFullGraphState();
      const index = buildGraphMoveNodeIndex(plugin.db.data, state);
      const source = resolveGraphMoveNode(index, sourceId);
      if (!source) { new Notice(`Node #${sourceId || sourceInput} was not found.`); return; }

      const destinationInput = await promptForGraphMoveId(plugin.app, {
        title: `Moving: ${graphMoveNodeDisplay(source)}`,
        description: "Enter destination node ID",
        placeholder: "Destination node UUID"
      });
      if (destinationInput == null) return;

      await performGraphMove(plugin, {
        sourceInput,
        destinationInput,
        dependencies: { Notice, promptForGraphMoveRelationType }
      });
    }
  });

  plugin.addCommand({
    id: "graph-move-clipboard-node-to-path",
    name: "Graph: Move Clipboard Node to Path",
    callback: async () => {
      if (!plugin.db || !plugin.db.enabled || typeof plugin.db.getFullGraphState !== "function") {
        new Notice("Graph storage is not ready.");
        return;
      }
      if (!Array.isArray(plugin.graphPathBreadcrumbRelationTypes) || !plugin.graphPathBreadcrumbRelationTypes.length) {
        new Notice("Configure Graph path breadcrumb relations in Canvas Tag Studio settings first.", 10000);
        return;
      }
      let sourceInput = "";
      try { sourceInput = await navigator.clipboard.readText(); }
      catch (_) { new Notice("Could not read the clipboard node ID."); return; }
      const sourceId = normalizeGraphMoveId(sourceInput);
      const rawState = plugin.fullGraphStateSnapshot ? plugin.fullGraphStateSnapshot() : plugin.db.getFullGraphState();
      const state = materializeLegacyFullGraphEdges(rawState, plugin.db.data, createEdgeId);
      const index = buildGraphMoveNodeIndex(plugin.db.data, state);
      if (!resolveGraphMoveNode(index, sourceId)) {
        new Notice(`Node #${sourceId || sourceInput} was not found.`);
        return;
      }
      const candidates = pathDestinationCandidates(state, new Set([sourceId])) || [];
      const destination = await promptForGraphPathDestination(candidates);
      if (!destination) return;
      await performGraphMove(plugin, {
        sourceInput: sourceId,
        destinationInput: destination.id,
        dependencies: { Notice, promptForGraphMoveRelationType }
      });
    }
  });

  plugin.addCommand({
    id: "graph-move-selected-gallery-cards-to-path",
    name: "Graph: Move Selected Gallery Cards to Path",
    callback: async () => {
      try {
      if (!plugin.db || !plugin.db.enabled || typeof plugin.db.getFullGraphState !== "function" || typeof plugin.db.moveGraphPathRelationships !== "function") {
        new Notice("Graph storage is not ready.");
        return;
      }
      if (!Array.isArray(plugin.graphPathBreadcrumbRelationTypes) || !plugin.graphPathBreadcrumbRelationTypes.length) {
        new Notice("Configure Graph path breadcrumb relations in Canvas Tag Studio settings first.", 10000);
        return;
      }
      if (typeof plugin.getHouseGalleryMoveTargets !== "function" || typeof plugin.resolveGalleryPresetOverwriteEntry !== "function") {
        new Notice("Gallery selection is unavailable.");
        return;
      }

      const targetResult = plugin.getHouseGalleryMoveTargets();
      const targets = targetResult && targetResult.targets;
      if (!Array.isArray(targets) || !targets.length) {
        new Notice("Select or focus a House gallery card first.");
        return;
      }
      if (targetResult.ignoredCount > 0) {
        new Notice(`Ignoring ${targetResult.ignoredCount} non-House gallery card${targetResult.ignoredCount === 1 ? "" : "s"}.`);
      }

      let activeContext = null;
      try { activeContext = plugin.getActiveCanvasContext && plugin.getActiveCanvasContext(); } catch (_) {}
      const sourceIds: string[] = [];
      const seenSourceIds = new Set<string>();
      for (const target of targets) {
        let entryId: any = null;
        try { entryId = await plugin.resolveGalleryPresetOverwriteEntry(target, activeContext); }
        catch (error) { console.error("Canvas Tag Studio: could not resolve selected gallery card", error); }
        const sourceId = normalizeGraphMoveId(entryId);
        if (!sourceId) {
          new Notice("Could not resolve a selected gallery card to a graph Entry.");
          return;
        }
        if (!seenSourceIds.has(sourceId)) {
          seenSourceIds.add(sourceId);
          sourceIds.push(sourceId);
        }
      }

      const rawState = plugin.fullGraphStateSnapshot ? plugin.fullGraphStateSnapshot() : plugin.db.getFullGraphState();
      const state = materializeLegacyFullGraphEdges(rawState, plugin.db.data, createEdgeId);
      const candidates = pathDestinationCandidates(state, seenSourceIds);
      if (!candidates) {
        new Notice("Configure Graph path breadcrumb relations in Canvas Tag Studio settings first.", 10000);
        return;
      }
      if (!candidates.length) {
        new Notice("No eligible graph destination paths were found.");
        return;
      }
      const destination = await promptForGraphPathDestination(candidates);
      if (!destination) {
        new Notice("Move canceled: no destination path was selected.");
        return;
      }
      const destinationId = normalizeGraphMoveId(destination.id);
      if (!destinationId) {
        new Notice("The selected destination path has no persisted graph ID.");
        return;
      }

      await require("../domain/services/graph/graph-history-service.js").runGraphOperation(plugin, "Move selected gallery cards", async () => {
        let batchRelationType: string | undefined;
        let movedCount = 0;
        for (const sourceId of sourceIds) {
          const currentState = plugin.fullGraphStateSnapshot ? plugin.fullGraphStateSnapshot() : plugin.db.getFullGraphState();
          const prepared = prepareGraphMove(currentState, plugin.db.data, sourceId, destinationId, createEdgeId);
          if (!prepared.ok) {
            // Reuse the shared move's precise validation notice and stop before
            // any later card is attempted.
            await performGraphMove(plugin, { sourceInput: sourceId, destinationInput: destinationId, dependencies: { Notice, promptForGraphMoveRelationType } });
            return;
          }
          let selectedRelationType: string | undefined;
          if (prepared.needsRelationPrompt) {
            if (batchRelationType === undefined) {
              const chosen = await promptForGraphMoveRelationType(plugin.app, {
                title: "Choose Relation Type for Selected Gallery Cards",
                description: "Choose the relationship type for selected cards that do not have one to reuse.",
                knownTypes: prepared.knownRelationTypes,
                defaultType: prepared.knownRelationTypes[0]
              });
              if (!chosen) {
                new Notice("Move canceled: no relationship type was selected.");
                return;
              }
              batchRelationType = String(chosen).trim();
            }
            selectedRelationType = batchRelationType;
          }
          const moved = await performGraphMove(plugin, {
            sourceInput: sourceId,
            destinationInput: destinationId,
            selectedRelationType,
            dependencies: { Notice, promptForGraphMoveRelationType }
          });
          if (!moved) return;
          movedCount++;
        }
        new Notice(`Finished moving ${movedCount} gallery card${movedCount === 1 ? "" : "s"} under ${destination.pathText || `#${destinationId}`}.`);
      });
      } catch (error) {
        console.error("Canvas Tag Studio: selected gallery graph move failed", error);
        const detail = error && typeof error === "object" && "message" in error
          ? String((error as any).message || "").trim()
          : "";
        new Notice(detail
          ? `Could not move selected gallery cards: ${detail}`
          : "Could not move selected gallery cards. See the developer console for details.", 10000);
      }
    }
  });
}

export { performGraphMove } from "../domain/services/graph/graph-move-service.ts";
