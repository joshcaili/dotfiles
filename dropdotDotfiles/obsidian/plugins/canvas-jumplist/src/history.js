const sameTarget = (a, b) => a && b && a.canvasPath === b.canvasPath && a.nodeId === b.nodeId;
const within = (path, folder) => path === folder || path.startsWith(folder + '/');

class CanvasJumpHistory {
  constructor(limit = 50) {
    this.limit = limit;
    this.entries = [];
    this.index = -1;
  }
  record(canvasPath, nodeId) {
    if (typeof canvasPath !== 'string' || !canvasPath.endsWith('.canvas') || !nodeId) return false;
    const target = { canvasPath, nodeId: String(nodeId) };
    if (sameTarget(this.entries[this.index], target)) return false;
    this.entries.splice(this.index + 1);
    this.entries.push(target);
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
    return true;
  }
  rename(oldPath, newPath) {
    let changed = false;
    for (const entry of this.entries) if (within(entry.canvasPath, oldPath)) {
      entry.canvasPath = newPath + entry.canvasPath.slice(oldPath.length);
      changed = true;
    }
    return changed;
  }
  remove(path) {
    const current = this.entries[this.index];
    const before = this.entries.length;
    const preceding = this.entries.slice(0, this.index + 1).filter(entry => !within(entry.canvasPath, path));
    this.entries = this.entries.filter(entry => !within(entry.canvasPath, path));
    this.index = this.entries.includes(current) ? this.entries.indexOf(current) : preceding.length - 1;
    return before !== this.entries.length;
  }
}
module.exports = { CanvasJumpHistory };
