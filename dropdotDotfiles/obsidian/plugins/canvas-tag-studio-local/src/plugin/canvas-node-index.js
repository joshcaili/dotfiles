// Canvas API adaptation shared by navigation and plugin workflows.
module.exports = {
    getActiveCanvasContext(app, ItemViewClass) {
      const view = app.workspace.getActiveViewOfType(ItemViewClass);
      if (!view || view.getViewType() !== "canvas" || !view.canvas) {
        return null;
      }
      const file = view.getFile?.() || view.file || app.workspace.getActiveFile();
      if (!file || file.extension !== "canvas") {
        return null;
      }
      const data = view.canvas.getData();
      if (!data || !Array.isArray(data.nodes)) {
        return null;
      }
      return { view, canvas: view.canvas, data, file };
    },
    indexNodes(canvasData) {
      const byId = /* @__PURE__ */ new Map();
      for (const node of canvasData.nodes || []) {
        byId.set(node.id, node);
      }
      return byId;
    },
    getNodeTitle(node) {
      if (!node) {
        return "Unknown node";
      }
      if (node.type === "file") {
        const parts = (node.file || "").split("/");
        return parts[parts.length - 1] || "File node";
      }
      if (node.type === "text") {
        const text = (node.text || "").trim();
        if (!text) {
          return "Text node";
        }
        return text.slice(0, 60);
      }
      if (node.type === "group") {
        return node.label || "Group";
      }
      return `${node.type || "unknown"} node`;
    },
    isImageExtension(path2) {
      return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path2 || "");
    },
    isPdfExtension(path2) {
      return /\.pdf$/i.test(path2 || "");
    },
    getSelectedNodeIds(canvas) {
      const ids = [];
      if (!canvas) return ids;
      for (const selected of Array.from(canvas.selection || [])) {
        if (selected && selected.id) {
          ids.push(selected.id);
        }
      }
      return ids;
    },
    trySelectAndCenterNode(canvas, nodeId) {
      const canvasNode = canvas.nodes.get(nodeId);
      if (!canvasNode) {
        return false;
      }
      if (typeof canvas.deselectAll === "function") {
        canvas.deselectAll();
      }
      if (typeof canvasNode.setSelected === "function") {
        canvasNode.setSelected(true);
      } else if (canvas.selection && typeof canvas.selection.add === "function") {
        canvas.selection.add(canvasNode);
      }
      let centered = false;
      if (typeof canvas.zoomToSelection === "function") {
        try {
          canvas.zoomToSelection();
          centered = true;
        } catch (_error) {
          centered = false;
        }
      }
      if (!centered) {
        const candidates = [canvasNode, canvasNode && canvasNode.node, canvasNode && canvasNode.data];
        for (const candidate of candidates) {
          if (!candidate) {
            continue;
          }
          const x = Number(candidate.x);
          const y = Number(candidate.y);
          const width = Number(candidate.width);
          const height = Number(candidate.height);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height) && typeof canvas.zoomToBbox === "function") {
            try {
              canvas.zoomToBbox({ x, y, width, height });
              centered = true;
            } catch (_error) {
              centered = false;
            }
            break;
          }
        }
      }
      if (!centered && canvasNode.nodeEl && typeof canvasNode.nodeEl.scrollIntoView === "function") {
        canvasNode.nodeEl.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      }
      return true;
    }
  };
