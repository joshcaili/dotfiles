const { openCanvasNodeDateEditor } = require("../../ui/CanvasNodeDateEditor.js");

function registerCanvasNodeDateCommands(plugin, Notice) {
  for (const [label, field] of [["modified", "modifiedDates"], ["created", "createdAt"]]) {
    plugin.addCommand({
      id: `canvas-record-${label}-date-time`,
      name: `Canvas: Record ${label} date and time`,
      callback: async () => {
        const cardsByCanvas = new Map();
        const targets = plugin.getTagCommandTargets({ includeGallerySelection: true, canvasCardsOnly: true });
        for (const { canvasPath, nodeId } of targets) {
          if (!canvasPath?.endsWith(".canvas") || nodeId == null) continue;
          if (!cardsByCanvas.has(canvasPath)) cardsByCanvas.set(canvasPath, new Set());
          cardsByCanvas.get(canvasPath).add(String(nodeId));
        }
        if (!cardsByCanvas.size) {
          new Notice(`Select at least one Canvas card to record its ${label} date and time.`);
          return;
        }
        const service = plugin.canvasNodeDates;
        if (!service?.enabled) {
          new Notice("Card dates require Obsidian 1.7.4 or newer.");
          return;
        }
        const path = [...cardsByCanvas.keys()].find(path => service.canWrite(path));
        if (!path) {
          new Notice("The selected Canvas cards are read-only.");
          return;
        }
        const batches = [...cardsByCanvas];
        return openCanvasNodeDateEditor(plugin, {
          path, label: `${label} date and time`, value: null,
          save: async date => {
            if (!date.trim()) return;
            const results = await Promise.allSettled(batches.map(([path, ids]) => service.recordDate(path, [...ids], field, date)));
            const errors = new Set();
            let total = 0;
            let saved = 0;
            for (const [index, result] of results.entries()) {
              const [, ids] = batches[index];
              total += ids.size;
              if (result.status === "fulfilled") saved += ids.size;
              else errors.add(result.reason.message);
            }
            if (errors.size) {
              const status = saved ? `Recorded ${label} date and time for ${saved} of ${total} Canvas cards. ` : "";
              throw new Error(status + [...errors].join(" "));
            }
            const dateLabel = label[0].toUpperCase() + label.slice(1);
            const count = saved === 1 ? "" : ` for ${saved} Canvas cards`;
            new Notice(`${dateLabel} date and time recorded${count}.`);
          }
        });
      }
    });
  }
}

module.exports = { registerCanvasNodeDateCommands };
