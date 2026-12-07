const { normalizeEntryAvatar, entryAvatarFromProperties } = require('../domain/utils/entry-avatar.js');
const { nodeDates, modifiedDateTimestamp } = require('../domain/canvas-node-dates.js');
const SORT_MODES = ['default', 'name', 'added', 'modified', 'created'];
function normalizeGallerySortMode(value) {
    return SORT_MODES.includes(value) ? value : 'default';
}
function timestamp(value) {
    return Number.isFinite(value) && value > 0 ? value : null;
}

// Enrich records once before sorting, so comparisons never perform vault/DB lookups.
function sortGalleryRecords(records, { mode, reverse = false, vault, entries = [], addedAt = {}, initial = false, now = Date.now() }) {
    mode = normalizeGallerySortMode(mode);
    const names = new Map();
    for (const entry of entries) {
        const avatar = normalizeEntryAvatar(entry.avatar) || entryAvatarFromProperties(entry.properties);
        if (avatar?.imagePath && entry.name) names.set(avatar.imagePath, entry.name);
    }
    let changed = false;
    for (const record of records) {
        const file = record.file || vault.getAbstractFileByPath?.(record.filePath);
        record.sortData = {
            name: String(record.node?.label || record.node?.text?.split('\n').find(line => line.trim())
                || names.get(file?.path) || file?.basename || file?.name || record.filePath || '').trim()
        };
        if (record.node) {
            if (mode === 'modified' || mode === 'added' || mode === 'created') {
                const { createdAt, modifiedDates: [latest] } = nodeDates(record.node);
                Object.assign(record.sortData, {
                    added: createdAt, created: createdAt, modified: latest == null ? null : modifiedDateTimestamp(latest)
                });
            }
        } else {
            const created = timestamp(file?.stat?.ctime);
            if (!Object.hasOwn(addedAt, record.key) || timestamp(addedAt[record.key]) == null) {
                addedAt[record.key] = initial ? created ?? now : now;
                changed = true;
            }
            Object.assign(record.sortData, { added: addedAt[record.key], created, modified: timestamp(file?.stat?.mtime) });
        }
    }
    if (mode !== 'default') {
        const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
        records.sort((a, b) => {
            let order;
            if (mode === 'name') order = collator.compare(a.sortData.name, b.sortData.name);
            else {
                const left = a.sortData[mode], right = b.sortData[mode];
                // Missing dates stay at the end in either direction.
                if (left == null || right == null) return left != null ? -1 : right != null ? 1 : a.key.localeCompare(b.key);
                order = right - left;
            }
            if (order) return reverse ? -order : order;
            return collator.compare(a.sortData.name, b.sortData.name) || a.key.localeCompare(b.key);
        });
    }
    return changed;
}
module.exports = { normalizeGallerySortMode, sortGalleryRecords };
