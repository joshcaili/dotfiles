const import_obsidian = require("obsidian");
const { GRAPH_SURFACE_HOUSE_WIDGET, GRAPH_SURFACE_HIERARCHY_WIDGET, GRAPH_SURFACE_HIERARCHY_SUPERSET } = require("../../components/graph-surface-ids.js");

/** Coordinates interaction through the renderer; canvas and graph state stay renderer-owned. */
class GraphInteractionController {
  constructor(renderer) { this.renderer = renderer; }

  initInteraction() {
    const renderer = this.renderer;
    require("../../domain/services/graph/graph-cut-paste.js").registerSubtreeCutPasteRenderer(renderer);
    renderer.canvas.addEventListener("keydown", event => renderer._handleRemoveKey(event));
    renderer.restartSim = () => {
      if (!renderer.animationFrameId) renderer.startSimulation();
    };

    renderer.canvas.addEventListener("mousedown", (e) => {
      if (document.activeElement && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (e.button !== 0) return;
      renderer.canvas.focus({ preventScroll: true });
      const rect = renderer.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      renderer.dragMoved = false;
      renderer.mouseDownPos = { x: mx, y: my };
      renderer.lastMousePos = { x: mx, y: my };

      // Handle-drag takes priority over node-body drag.
      const handleHit = renderer._getHandleAt(mx, my);
      if (handleHit) {
        const sim = renderer._screenToSim(mx, my);
        renderer._connectDrag = {
          source: handleHit.node,
          currentSim: sim,
          currentScreen: { x: mx, y: my }
        };
        renderer.draggedNode = null;
        renderer.isDraggingView = false;
        renderer.restartSim();
        return;
      }

      renderer.draggedNode = renderer.getNodeAt(mx, my);
      if (!renderer.draggedNode) {
        renderer.isDraggingView = true;
      } else if (renderer.selectedNodeIds.size > 1 && renderer.selectedNodeIds.has(renderer.draggedNode.id)) {
        renderer._groupDragAnchor = { x: renderer.draggedNode.x, y: renderer.draggedNode.y };
      }
      renderer.restartSim();
    });

    renderer.canvas.addEventListener("mousemove", (e) => {
      const rect = renderer.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      if (renderer.draggedNode || renderer.isDraggingView || renderer._connectDrag) {
        const ddx = mx - renderer.mouseDownPos.x, ddy = my - renderer.mouseDownPos.y;
        if (ddx * ddx + ddy * ddy > 16) renderer.dragMoved = true;
      }

      if (renderer._connectDrag) {
        renderer._connectDrag.currentSim = renderer._screenToSim(mx, my);
        renderer._connectDrag.currentScreen = { x: mx, y: my };
        renderer.hoveredNode = renderer.getNodeAt(mx, my);
        renderer.lastMousePos = { x: mx, y: my };
        if (renderer.ctx) renderer.render();
        return;
      }

      let moved = false;
      if (renderer.draggedNode) {
        const simX = (mx - renderer.transform.x) / renderer.transform.scale;
        const simY = (my - renderer.transform.y) / renderer.transform.scale;
        if (renderer._groupDragAnchor) {
          const dx = simX - renderer._groupDragAnchor.x, dy = simY - renderer._groupDragAnchor.y;
          for (const n of renderer.nodes) {
            if (!renderer.selectedNodeIds.has(n.id)) continue;
            n.x += dx; n.y += dy;
            n.vx = 0; n.vy = 0;
            n.targetX = n.x; n.targetY = n.y;
            n.pinned = true;
          }
          renderer._groupDragAnchor = { x: simX, y: simY };
        } else {
          renderer.draggedNode.x = simX;
          renderer.draggedNode.y = simY;
          renderer.draggedNode.vx = 0; renderer.draggedNode.vy = 0;
          renderer.draggedNode.targetX = simX;
          renderer.draggedNode.targetY = simY;
          renderer.draggedNode.pinned = true;
        }
        moved = true;
      } else if (renderer.isDraggingView) {
        renderer.transform.x += mx - renderer.lastMousePos.x;
        renderer.transform.y += my - renderer.lastMousePos.y;
        if (mx !== renderer.lastMousePos.x || my !== renderer.lastMousePos.y) renderer.houseCameraManuallyMoved = true;
        moved = true;
      } else {
        const oldHover = renderer.hoveredNode;
        const oldHandleHover = renderer._handleHoverNode;
        const oldEdgeHover = renderer.hoveredEdge;
        renderer.hoveredNode = renderer.getNodeAt(mx, my);
        const handleHit = renderer._getHandleAt(mx, my);
        renderer._handleHoverNode = handleHit ? handleHit.node : (renderer.hoveredNode || null);
        renderer.hoveredEdge = !renderer.hoveredNode && !handleHit ? (renderer._getInsertionEdgeAt(mx, my) || renderer.getEdgeAt(mx, my)) : null;
        if (handleHit) renderer.canvas.style.cursor = "crosshair";
        else renderer.canvas.style.cursor = renderer._getInsertionEdgeAt(mx, my) ? "pointer" : "";
        if ((oldHover !== renderer.hoveredNode || oldHandleHover !== renderer._handleHoverNode || oldEdgeHover !== renderer.hoveredEdge) && renderer.ctx) renderer.render();
      }
      renderer.lastMousePos = { x: mx, y: my };
      if (moved) {
        if (renderer.ctx) renderer.render();
        renderer.restartSim();
      }
    });

    renderer.canvas.addEventListener("mouseup", (e) => {
      if (e.button !== 0) return;
      if (e.target !== renderer.canvas) {
        renderer._cancelPendingEmptyCanvasClick();
        renderer.draggedNode = null;
        renderer.isDraggingView = false;
        renderer._groupDragAnchor = null;
        renderer._connectDrag = null;
        return;
      }

      if (renderer._connectDrag) {
        const source = renderer._connectDrag.source;
        const dropSim = renderer._connectDrag.currentSim || renderer._screenToSim(
          e.clientX - renderer.canvas.getBoundingClientRect().left,
          e.clientY - renderer.canvas.getBoundingClientRect().top
        );
        const rect = renderer.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const targetNode = renderer.getNodeAt(mx, my);
        const moved = renderer.dragMoved;
        renderer._connectDrag = null;
        renderer.draggedNode = null;
        renderer.isDraggingView = false;
        renderer._groupDragAnchor = null;
        if (!moved || !source) {
          renderer.restartSim();
          return;
        }
        renderer._finishConnectDrag(source, targetNode, dropSim);
        return;
      }

      const wasClick = !renderer.dragMoved;
      const clickedNode = renderer.draggedNode;
      renderer.draggedNode = null;
      renderer.isDraggingView = false;
      renderer._groupDragAnchor = null;
      if (!wasClick) {
        renderer._cancelPendingEmptyCanvasClick();
        renderer.restartSim();
        return;
      }

      const rect = renderer.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;

      if (clickedNode) {
        renderer._cancelPendingEmptyCanvasClick();
        if (e.metaKey || e.ctrlKey) {
          renderer._toggleNodeInSelection(clickedNode);
          return;
        }
        renderer._setSelectedNodeIds(new Set([clickedNode.id]));
        renderer._selectNode(clickedNode);
        return;
      }
      if (renderer._getHandleAt(mx, my)) return;
      const insertEdge = renderer._getInsertionEdgeAt(mx, my);
      if (insertEdge) {
        renderer._cancelPendingEmptyCanvasClick();
        renderer._beginEdgeInsertion(insertEdge);
        return;
      }
      const hitEdge = renderer.getEdgeAt(mx, my);
      if (hitEdge) {
        renderer._cancelPendingEmptyCanvasClick();
        renderer._selectEdge(hitEdge);
        return;
      }
      renderer._handleEmptyCanvasClick(mx, my);
    });

    renderer.canvas.addEventListener("mouseleave", () => {
      renderer.hoveredEdge = null;
      if (renderer.ctx) renderer.render();
    });

    renderer.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const rect = renderer.canvas.getBoundingClientRect();
      const hit = renderer.getNodeAt(e.clientX - rect.left, e.clientY - rect.top);
      if (renderer.config.fullGraph && !hit && renderer.editorView && typeof renderer.editorView.openFullGraphContextMenu === "function") {
        renderer.editorView.openFullGraphContextMenu();
        return;
      }
      renderer.connectionFocusId = hit ? ((renderer.connectionFocusId === hit.id) ? null : hit.id) : null;
      if (renderer.ctx) renderer.render();
    });

    renderer.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= renderer.canvas.height;
      const sens = typeof renderer.config.zoomSensitivity === "number" ? renderer.config.zoomSensitivity : 0.002;
      const oldScale = renderer.transform.scale;
      const factor = Math.exp(-dy * sens);
      renderer.transform.scale = Math.max(0.1, Math.min(10, oldScale * factor));
      const rect = renderer.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      renderer.transform.x = mx - (mx - renderer.transform.x) * (renderer.transform.scale / oldScale);
      renderer.transform.y = my - (my - renderer.transform.y) * (renderer.transform.scale / oldScale);
      if (renderer.transform.scale !== oldScale) renderer.houseCameraManuallyMoved = true;
      renderer.restartSim();
    });
    renderer._onWindowMouseUp = (e) => {
      if (e.target !== renderer.canvas && (renderer._connectDrag || renderer.draggedNode || renderer.isDraggingView)) {
        renderer._cancelPendingEmptyCanvasClick();
        renderer.draggedNode = null;
        renderer.isDraggingView = false;
        renderer._groupDragAnchor = null;
        renderer._connectDrag = null;
        renderer.restartSim();
      }
    };
    renderer._onWindowBlur = () => {
      renderer.draggedNode = null;
      renderer.isDraggingView = false;
      renderer._groupDragAnchor = null;
      renderer._connectDrag = null;
    };
    window.addEventListener("mouseup", renderer._onWindowMouseUp);
    window.addEventListener("blur", renderer._onWindowBlur);
  }

  _beginEdgeInsertion(edge) {
    const renderer = this.renderer;
    const { captureInsertionEdge } = require("../../domain/services/graph/graph-edge-insertion.js");
    const { runGraphOperation, scope, sameScope } = require("../../domain/services/graph/graph-history-service.js");
    const plugin = renderer.plugin, db = plugin?.db;
    if (!db || typeof plugin.openGlobalTagAddPicker !== "function") return;
    const edgeReference = captureInsertionEdge(db.data, edge);
    if (!edgeReference) {
      new import_obsidian.Notice("This edge cannot be inserted into. It may have changed.");
      return;
    }
    const context = scope(plugin), entryId = renderer.entryId;
    const sessionContext = renderer.editorView?.session?.contextId;
    const position = { x: (edge.source.x + edge.target.x) / 2, y: (edge.source.y + edge.target.y) / 2, pinned: true };
    const session = { repeat: false, placeholder: "Insert tag between nodes", edgeLabel: edgeReference.relationType,
      onCancel: () => { if (renderer._edgeInsertionSession === session) renderer._edgeInsertionSession = null; },
      onSelection: selection => {
        if (renderer._edgeInsertionSession !== session || !sameScope(context, scope(plugin))
          || renderer.entryId !== entryId || renderer.editorView?.session?.contextId !== sessionContext) {
          return { ok: false, reason: "context_changed", message: "The graph context changed. Choose the edge again." };
        }
        return runGraphOperation(plugin, "Insert tag between nodes", () => {
          const tagIds = new Set((db.data.tags || []).map(tag => String(tag.id)));
          const visibleTagIds = renderer.nodes.filter(node => !node._layoutOnly
            && tagIds.has(String(node.rawId ?? node.id).replace(/^tag:/, "")))
            .map(node => String(node.rawId ?? node.id).replace(/^tag:/, ""));
          const result = db.insertTagBetweenEdge({ edgeReference, selection,
            relationType: selection.edgeLabel, visibleTagIds });
          if (!result.ok) return result;
          renderer._edgeInsertionSession = null;
          const positions = new Map(renderer.nodes.map(node => [node.id, { x: node.x, y: node.y,
            vx: node.vx, vy: node.vy, pinned: node.pinned, targetX: node.targetX, targetY: node.targetY }]));
          const camera = { ...renderer.transform };
          const nodeId = renderer.config.fullGraph ? `tag:${result.tagId}` : result.tagId;
          renderer._pendingPinPositions.set(nodeId, position);
          if (typeof renderer.editorView?._refreshGraph === "function") renderer.editorView._refreshGraph();
          else if (typeof renderer.editorView?.refresh === "function") renderer.editorView.refresh();
          else renderer.initData();
          Object.assign(renderer.transform, camera);
          renderer.houseCameraManuallyMoved = true;
          for (const node of renderer.nodes) {
            if (positions.has(node.id)) Object.assign(node, positions.get(node.id));
          }
          const inserted = renderer.nodes.find(node => String(node.rawId ?? node.id).replace(/^tag:/, "") === result.tagId);
          if (inserted) {
            Object.assign(inserted, position, { targetX: position.x, targetY: position.y, vx: 0, vy: 0 });
            renderer._setSelectedNodeIds(new Set([inserted.id])); renderer._selectNode(inserted);
          }
          renderer.hoveredEdge = null;
          renderer.restartSim?.();
          return result;
        });
      }
    };
    renderer._edgeInsertionSession = session;
    plugin.openGlobalTagAddPicker(session);
  }

  _handleRemoveKey(event) {
    const renderer = this.renderer;
    if (![GRAPH_SURFACE_HOUSE_WIDGET, GRAPH_SURFACE_HIERARCHY_WIDGET, GRAPH_SURFACE_HIERARCHY_SUPERSET].includes(renderer.config.surfaceId)
      || event.target !== renderer.canvas || event.isComposing || event.repeat
      || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
      || !["Backspace", "Delete"].includes(event.key)
      || (!renderer.selectedNode && !renderer.selectedEdge)) return false;

    // Refresh renderer graph's inspector so a different graph's stale selection
    // cannot be removed. Click its existing action to retain all removal rules.
    if (renderer.selectedEdge) renderer._selectEdge(renderer.selectedEdge);
    else renderer._selectNode(renderer.selectedNode);
    const inspector = renderer.editorView?.inspectorEl || renderer.editorView?.panelView?._graphPropertiesWidget?.content;
    const removeButton = inspector?.querySelector("[data-graph-remove-action]");
    if (!removeButton || removeButton.disabled) return false;
    event.preventDefault();
    event.stopPropagation();
    removeButton.click();
    return true;
  }

  _cancelPendingEmptyCanvasClick() {
    const renderer = this.renderer;
    const pending = renderer._emptyCanvasClick;
    if (!pending) return;
    globalThis.clearTimeout(pending.timer);
    renderer._emptyCanvasClick = null;
  }

  _finishEmptyCanvasSingleClick() {
    const renderer = this.renderer;
    renderer.selectedNode = null;
    renderer.selectedEdge = null;
    renderer._setSelectedNodeIds(new Set());
    if (renderer.editorView) renderer.editorView.clearInspector();
    renderer.render();
    renderer.restartSim();
  }

  _handleEmptyCanvasClick(mx, my) {
    const renderer = this.renderer;
    const pending = renderer._emptyCanvasClick;
    const now = Date.now();
    const dx = pending ? mx - pending.x : 0;
    const dy = pending ? my - pending.y : 0;
    if (pending && now - pending.time <= 450 && dx * dx + dy * dy <= 64) {
      renderer._cancelPendingEmptyCanvasClick();
      const drop = renderer._screenToSim(mx, my);
      renderer._beginCreateStandalone(drop.x, drop.y);
      return;
    }
    renderer._cancelPendingEmptyCanvasClick();
    const record = {
      x: mx,
      y: my,
      time: now,
      timer: null
    };
    record.timer = globalThis.setTimeout(() => {
      if (renderer._emptyCanvasClick !== record) return;
      renderer._emptyCanvasClick = null;
      renderer._finishEmptyCanvasSingleClick();
    }, 450);
    renderer._emptyCanvasClick = record;
  }
}

module.exports = { GraphInteractionController };
