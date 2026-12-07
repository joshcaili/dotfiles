// Integer, row-major dense placement, equivalent to the gallery's 1px CSS grid.
// Overlapping maximal free rectangles preserve holes that a skyline would lose.
class DenseGalleryPacker {
    constructor(width, { minWidth = 2, minHeight = 2 } = {}) {
        this.width = Math.max(2, Math.floor(width));
        this.minWidth = minWidth; this.minHeight = minHeight;
        this.free = [{ x: 0, y: 0, width: this.width, height: Infinity }];
        this.height = 0;
        this.rectangles = [];
    }

    place(width, height) {
        width = Math.max(2, Math.min(this.width, Math.ceil(width)));
        height = Math.max(2, Math.ceil(height));
        let best;
        for (const r of this.free) {
            if (r.width >= width && r.height >= height
                && (!best || r.y < best.y || (r.y === best.y && r.x < best.x))) best = r;
        }
        const placed = { x: best.x, y: best.y, width, height };
        const right = placed.x + width, bottom = placed.y + height;
        const survivors = [], added = [];
        for (const r of this.free) {
            const rr = r.x + r.width, rb = r.y + r.height;
            if (r.x >= right || rr <= placed.x || r.y >= bottom || rb <= placed.y) {
                survivors.push(r); continue;
            }
            if (r.x < placed.x) added.push({ x: r.x, y: r.y, width: placed.x - r.x, height: r.height });
            if (rr > right) added.push({ x: right, y: r.y, width: rr - right, height: r.height });
            if (r.y < placed.y) added.push({ x: r.x, y: r.y, width: r.width, height: placed.y - r.y });
            if (rb > bottom) added.push({ x: r.x, y: bottom, width: r.width, height: rb - bottom });
        }
        const contains = (a, b) => a.x <= b.x && a.y <= b.y
            && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
        // Survivors were already maximal. Only newly split rectangles need pruning.
        for (let i = 0; i < added.length; i++) {
            const r = added[i];
            if (r.width < this.minWidth || r.height < this.minHeight) continue;
            if (survivors.some(s => contains(s, r))) continue;
            if (added.some((s, j) => j !== i && contains(s, r) && (!contains(r, s) || j < i))) continue;
            survivors.push(r);
        }
        this.free = survivors;
        this.rectangles.push(placed);
        this.height = Math.max(this.height, bottom);
        return placed;
    }
}

// Shelves retain left-to-right, top-to-bottom order for explicitly sorted views.
class OrderedGalleryPacker {
    constructor(width) {
        this.width = Math.max(2, Math.floor(width));
        this.x = 0; this.y = 0; this.rowHeight = 0; this.height = 0;
        this.minWidth = 2; this.minHeight = 2; this.rectangles = [];
    }
    place(width, height) {
        width = Math.max(2, Math.min(this.width, Math.ceil(width)));
        height = Math.max(2, Math.ceil(height));
        if (this.x + width > this.width) {
            this.y += this.rowHeight; this.x = 0; this.rowHeight = 0;
        }
        const rect = { x: this.x, y: this.y, width, height };
        this.x += width; this.rowHeight = Math.max(this.rowHeight, height);
        this.height = this.y + this.rowHeight;
        this.rectangles.push(rect);
        return rect;
    }
}

// Balanced interval tree: viewport lookup visits intersecting subtrees, not all cards.
class GalleryIntervalIndex {
    constructor(records) {
        this.records = [...records].sort((a, b) => a.rect.y - b.rect.y || a.order - b.order);
        this.maxBottom = new Float64Array(records.length);
        const build = (lo, hi) => {
            if (lo >= hi) return -Infinity;
            const mid = (lo + hi) >>> 1, r = this.records[mid].rect;
            return this.maxBottom[mid] = Math.max(r.y + r.height, build(lo, mid), build(mid + 1, hi));
        };
        build(0, this.records.length);
    }
    query(top, bottom) {
        const result = [], records = this.records;
        const visit = (lo, hi) => {
            if (lo >= hi || records[lo].rect.y >= bottom) return;
            const mid = (lo + hi) >>> 1;
            if (this.maxBottom[mid] <= top) return;
            visit(lo, mid);
            const r = records[mid].rect;
            if (r.y < bottom && r.y + r.height > top) result.push(records[mid]);
            if (r.y < bottom) visit(mid + 1, hi);
        };
        visit(0, records.length);
        return result;
    }
}

module.exports = { DenseGalleryPacker, OrderedGalleryPacker, GalleryIntervalIndex };
