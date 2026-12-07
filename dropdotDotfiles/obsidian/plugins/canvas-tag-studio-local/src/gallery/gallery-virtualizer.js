const { DenseGalleryPacker, OrderedGalleryPacker, GalleryIntervalIndex } = require('./gallery-layout.js');

const CACHE_MEDIA_EVENTS = ['load', 'loadedmetadata', 'emptied'];
const MAX_CACHE_MEDIA_CARDS = 8;
const MAX_CACHE_IMAGE_BYTES = 32 * 1024 * 1024;

function cachedCardUsage(card) {
    const descendants = card.querySelectorAll('*');
    let hasMedia = false, imageBytes = 0;
    for (const element of descendants) {
        if (element.tagName === 'IMG') {
            hasMedia = true;
            imageBytes += (element.naturalWidth || 0) * (element.naturalHeight || 0) * 4;
        } else if (element.tagName === 'VIDEO' || element.tagName === 'AUDIO') hasMedia = true;
    }
    return { nodes: descendants.length + 1, hasMedia, imageBytes };
}

class GalleryVirtualizer {
    constructor(options) {
        Object.assign(this, options);
        this.win = this.grid.ownerDocument.defaultView;
        this.records = options.records || [];
        this.mounted = new Map();
        this.cache = new Map();
        this.cacheNodes = 0;
        this.cacheMediaCards = 0;
        this.cacheImageBytes = 0;
        this.frame = null;
        this.layoutTimer = null;
        this.generation = 0;
        this.destroyed = false;
        this.stats = { mounts: 0, cacheHits: 0, updates: 0, maxMounted: 0, layoutMs: 0, maxLayoutSliceMs: 0, windowMs: [] };
        this.onScroll = () => this.schedule();
        this.scrollRoot.addEventListener('scroll', this.onScroll, { passive: true });
        this.win.addEventListener('resize', this.onScroll);
        this.ready = new Promise(resolve => { this.resolveReady = resolve; });
        this.repack();
    }

    bounds() {
        const grid = this.grid.getBoundingClientRect(), pane = this.scrollRoot.getBoundingClientRect();
        return { top: pane.top + this.scrollRoot.clientTop - grid.top, height: this.scrollRoot.clientHeight };
    }

    schedule() {
        if (this.destroyed || this.frame !== null) return;
        this.frame = this.win.requestAnimationFrame(() => { this.frame = null; this.update(); });
    }

    invalidate() {
        if (this.destroyed) return;
        this.dirty = true;
        if (this.packing || this.layoutTimer !== null) return;
        this.layoutTimer = this.win.setTimeout(() => { this.layoutTimer = null; this.repack(); }, 0);
    }

    anchor() {
        if (!this.index) return null;
        const { top, height } = this.bounds();
        const candidates = this.index.query(top, top + height);
        const record = candidates.find(r => r.rect.y >= top) || candidates[0];
        return record ? { record, offset: record.rect.y - top } : null;
    }

    repack() {
        if (this.destroyed) return;
        const generation = ++this.generation;
        const width = Math.max(2, Math.floor(this.grid.clientWidth));
        const records = [...this.records];
        const sizes = records.map(record => this.size(record));
        const minWidth = sizes.reduce((min, size) => Math.min(min, Math.max(2, Math.min(width, Math.ceil(size.width)))), width);
        const minHeight = sizes.reduce((min, size) => Math.min(min, Math.max(2, Math.ceil(size.height))), Infinity);
        // Holes smaller than every card can be discarded without changing placement.
        // This keeps free-rectangle storage compact in large, similarly sized galleries.
        const Packer = this.preserveOrder ? OrderedGalleryPacker : DenseGalleryPacker;
        const packer = new Packer(width, { minWidth, minHeight });
        this.packing = true;
        this.dirty = false;
        let cursor = 0, firstCommit = !this.index;
        const commit = length => {
            // Packing yields between slices. Anchor the *current* viewport so
            // a scroll made during that work is not undone by an older anchor.
            const before = this.bounds();
            const candidates = this.index?.query(before.top, before.top + before.height) || [];
            const anchorRecord = candidates.find(r => r.rect.y >= before.top) || candidates[0];
            const anchor = anchorRecord && { record: anchorRecord, offset: anchorRecord.rect.y - before.top };
            const prefix = length === records.length ? records : records.slice(0, length);
            for (let i = 0; i < prefix.length; i++) { prefix[i].rect = packer.rectangles[i]; prefix[i].order = i; }
            this.index = new GalleryIntervalIndex(prefix);
            this.grid.style.height = `${packer.height}px`;
            if (anchor) {
                // Changing the grid's height does not move its origin. Reuse
                // the pre-write viewport instead of flushing browser layout.
                this.scrollRoot.scrollTop += anchor.record.rect.y - anchor.offset - before.top;
            }
            for (const entry of this.mounted.values()) { this.position(entry); this.layout?.(entry.card, entry.record); }
            this.schedule();
        };
        const slice = () => {
            this.layoutTimer = null;
            if (this.destroyed || generation !== this.generation) return;
            const started = performance.now();
            do {
                if (cursor >= records.length) break;
                const size = sizes[cursor];
                packer.place(size.width, size.height);
                cursor++;
            } while (performance.now() - started < 4);
            const elapsed = performance.now() - started;
            this.stats.layoutMs += elapsed;
            this.stats.maxLayoutSliceMs = Math.max(this.stats.maxLayoutSliceMs, elapsed);
            // Show the first screen without waiting for a large catalog to finish packing.
            if (firstCommit && (cursor >= 60 || cursor === records.length)) { commit(cursor); firstCommit = false; }
            if (cursor < records.length) {
                this.layoutTimer = this.win.setTimeout(slice, 0);
            } else {
                commit(cursor);
                this.packer = packer;
                this.packing = false;
                this.resolveReady?.(); this.resolveReady = null;
                if (this.dirty) this.invalidate();
            }
        };
        slice();
    }

    append(records) {
        if (!records.length || this.destroyed) return;
        this.records.push(...records);
        if (this.packing || this.dirty || records.some(record => {
            const size = this.size(record);
            return size.width < this.packer.minWidth || size.height < this.packer.minHeight;
        })) { this.invalidate(); return; }
        // Existing free rectangles retain the dense placement state of the prefix.
        const started = performance.now();
        let cursor = this.records.length - records.length;
        const slice = () => {
            this.layoutTimer = null;
            if (this.destroyed) return;
            const t = performance.now();
            while (cursor < this.records.length && performance.now() - t < 4) {
                const r = this.records[cursor], size = this.size(r);
                r.rect = this.packer.place(size.width, size.height); r.order = cursor++;
            }
            if (cursor < this.records.length) this.layoutTimer = this.win.setTimeout(slice, 0);
            else {
                this.packing = false;
                this.index = new GalleryIntervalIndex(this.records);
                this.grid.style.height = `${this.packer.height}px`;
                this.stats.layoutMs += performance.now() - started;
                this.schedule();
                if (this.dirty) this.invalidate();
            }
        };
        this.packing = true; slice();
    }

    position(entry) {
        const r = entry.record.rect, style = entry.card.style;
        style.position = 'absolute';
        style.left = `${r.x}px`; style.top = `${r.y}px`;
        style.width = `${r.width}px`; style.height = `${r.height}px`;
    }

    detach(entry) {
        this.detachCard?.(entry.card, entry.record);
        entry.card.remove();
        this.mounted.delete(entry.record.key);
        Object.assign(entry, cachedCardUsage(entry.card));
        this.cache.set(entry.record.key, entry);
        this.cacheNodes += entry.nodes;
        this.cacheMediaCards += Number(entry.hasMedia);
        this.cacheImageBytes += entry.imageBytes;
        // Markdown children and image decodes can finish after detachment.
        // Neither DOM nor decoded pixels may escape the detached cache budget.
        entry.cacheMediaChanged ||= () => this.refreshCachedCardUsage(entry);
        for (const event of CACHE_MEDIA_EVENTS) entry.card.addEventListener(event, entry.cacheMediaChanged, true);
        if (this.win.MutationObserver) {
            entry.cacheObserver ||= new this.win.MutationObserver(entry.cacheMediaChanged);
            entry.cacheObserver.observe(entry.card, {
                childList: true, subtree: true, attributes: true,
                attributeFilter: ['src', 'srcset', 'width', 'height']
            });
        }
        this.trimCache();
    }

    refreshCachedCardUsage(entry) {
        if (this.cache.get(entry.record.key) !== entry) return;
        const usage = cachedCardUsage(entry.card);
        this.cacheNodes += usage.nodes - entry.nodes;
        this.cacheMediaCards += Number(usage.hasMedia) - Number(entry.hasMedia);
        this.cacheImageBytes += usage.imageBytes - entry.imageBytes;
        Object.assign(entry, usage);
        this.trimCache();
    }

    stopCacheTracking(entry) {
        entry.cacheObserver?.disconnect();
        for (const event of CACHE_MEDIA_EVENTS) entry.card.removeEventListener(event, entry.cacheMediaChanged, true);
    }

    takeCachedEntry(entry) {
        this.stopCacheTracking(entry);
        this.cache.delete(entry.record.key);
        this.cacheNodes -= entry.nodes;
        this.cacheMediaCards -= Number(entry.hasMedia);
        this.cacheImageBytes -= entry.imageBytes;
    }

    trimCache() {
        while (this.cache.size > 120 || this.cacheNodes > 10000
            || this.cacheMediaCards > MAX_CACHE_MEDIA_CARDS || this.cacheImageBytes > MAX_CACHE_IMAGE_BYTES) {
            // Preserve reusable text DOM before retaining expensive media.
            let victim;
            for (const entry of this.cache.values()) if (entry.hasMedia) { victim = entry; break; }
            victim ||= this.cache.values().next().value;
            this.takeCachedEntry(victim);
            this.dispose(victim.card, victim.record);
        }
    }

    update() {
        if (this.destroyed || !this.index) return;
        const started = performance.now(), { top, height } = this.bounds();
        if (height <= 0) return;
        const desired = this.index.query(top - height, top + 2 * height);
        const keys = new Set(desired.map(r => r.key));
        for (const entry of this.mounted.values()) if (!keys.has(entry.record.key)) this.detach(entry);
        // Mount visible cards before the overscan, preserving catalog order for ties.
        const distance = r => r.rect.y + r.rect.height <= top ? top - r.rect.y - r.rect.height : Math.max(0, r.rect.y - top - height);
        desired.sort((a, b) => distance(a) - distance(b) || a.order - b.order);
        for (const record of desired) {
            if (this.mounted.has(record.key)) continue;
            if (performance.now() - started >= 4) { this.schedule(); break; }
            let entry = this.cache.get(record.key);
            if (entry) {
                this.takeCachedEntry(entry);
                this.stats.cacheHits++;
            } else {
                const card = this.create(record);
                entry = { record, card };
                this.stats.mounts++;
            }
            this.position(entry);
            this.grid.appendChild(entry.card);
            this.mounted.set(record.key, entry);
            this.attachCard?.(entry.card, record, distance(record) === 0);
        }
        this.stats.updates++;
        this.stats.maxMounted = Math.max(this.stats.maxMounted, this.mounted.size);
        // Bounded diagnostic samples, useful in the browser performance harness.
        this.stats.windowMs.push(performance.now() - started);
        if (this.stats.windowMs.length > 240) this.stats.windowMs.shift();
    }

    hitTest(left, top, right, bottom) {
        return this.index ? this.index.query(top, bottom).filter(r => r.rect.x <= right && r.rect.x + r.rect.width >= left) : [];
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true; this.generation++;
        if (this.frame !== null) this.win.cancelAnimationFrame(this.frame);
        if (this.layoutTimer !== null) this.win.clearTimeout(this.layoutTimer);
        this.scrollRoot.removeEventListener('scroll', this.onScroll);
        this.win.removeEventListener('resize', this.onScroll);
        for (const entry of [...this.mounted.values(), ...this.cache.values()]) {
            this.stopCacheTracking(entry);
            this.dispose(entry.card, entry.record);
        }
        this.mounted.clear(); this.cache.clear(); this.cacheNodes = 0;
        this.cacheMediaCards = 0; this.cacheImageBytes = 0;
        this.index = null; this.records = []; this.resolveReady?.();
    }
}

// Deduplicated, viewport-prioritized metadata probes. Cancellation aborts active
// image/video loads as well as queued work, so an old query cannot publish sizes.
class GalleryMetadataQueue {
    constructor(limit = 4) { this.limit = limit; this.active = 0; this.pending = []; this.jobs = new Map(); this.destroyed = false; this.sequence = 0; }
    request(key, loader, priority = 0) {
        if (this.destroyed) return Promise.resolve(null);
        if (this.jobs.has(key)) {
            const job = this.jobs.get(key);
            job.priority = Math.max(job.priority, priority); job.sequence = ++this.sequence;
            return job.promise;
        }
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        const job = { key, loader, promise, resolve, priority, sequence: ++this.sequence, abort: new AbortController() };
        this.jobs.set(key, job); this.pending.unshift(job); this.drain();
        return promise;
    }
    drain() {
        this.pending.sort((a, b) => b.priority - a.priority || b.sequence - a.sequence);
        while (!this.destroyed && this.active < this.limit && this.pending.length) {
            const job = this.pending.shift(); this.active++;
            Promise.resolve().then(() => job.loader(job.abort.signal)).catch(() => null).then(value => {
                // Records retain their resolved dimensions; only in-flight work
                // belongs here, otherwise every visited file retains its loader.
                if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
                job.resolve(this.destroyed ? null : value);
            }).finally(() => { this.active--; this.drain(); });
        }
    }
    destroy() {
        this.destroyed = true;
        for (const job of this.jobs.values()) { job.abort.abort(); job.resolve(null); }
        this.pending = []; this.jobs.clear();
    }
}

module.exports = { GalleryVirtualizer, GalleryMetadataQueue };
