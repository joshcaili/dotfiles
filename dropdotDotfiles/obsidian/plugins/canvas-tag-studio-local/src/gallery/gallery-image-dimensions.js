// Layout needs intrinsic dimensions, not decoded pixels. Reading small headers
// avoids the mount -> image decode -> full repack cascade on gallery startup.
const cache = new Map();
const MAX_CACHE = 8192;

function dimensions(width, height, orientation = 1) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];
    return { width, height, ratio: width / height, isMedia: true };
}

function exifOrientation(buffer) {
    try {
        if (buffer.toString('ascii', 0, 6) !== 'Exif\0\0') return 1;
        const offset = 6, little = buffer.toString('ascii', offset, offset + 2) === 'II';
        const u16 = at => little ? buffer.readUInt16LE(at) : buffer.readUInt16BE(at);
        const u32 = at => little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at);
        if (u16(offset + 2) !== 42) return 1;
        const ifd = offset + u32(offset + 4), count = Math.min(u16(ifd), 4096);
        for (let i = 0; i < count; i++) {
            const at = ifd + 2 + i * 12;
            if (u16(at) === 0x112 && u16(at + 2) === 3 && u32(at + 4) === 1) return u16(at + 8);
        }
    } catch {}
    return 1;
}

function imageHeaderDimensions(buffer, extension = '') {
    try {
        if (buffer.length >= 24 && buffer.toString('hex', 0, 8) === '89504e470d0a1a0a') {
            return dimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
        }
        if (buffer.length >= 10 && /^GIF8[79]a$/.test(buffer.toString('ascii', 0, 6))) {
            return dimensions(buffer.readUInt16LE(6), buffer.readUInt16LE(8));
        }
        if (buffer.length >= 26 && buffer.toString('ascii', 0, 2) === 'BM') {
            return buffer.readUInt32LE(14) === 12
                ? dimensions(buffer.readUInt16LE(18), buffer.readUInt16LE(20))
                : dimensions(buffer.readInt32LE(18), Math.abs(buffer.readInt32LE(22)));
        }
        if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
            const kind = buffer.toString('ascii', 12, 16);
            if (kind === 'VP8X') return dimensions(1 + buffer.readUIntLE(24, 3), 1 + buffer.readUIntLE(27, 3));
            if (kind === 'VP8 ' && buffer.toString('hex', 23, 26) === '9d012a') return dimensions(buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff);
            if (kind === 'VP8L' && buffer[20] === 0x2f) {
                const bits = buffer.readUInt32LE(21);
                return dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
            }
        }
        if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
            let at = 2, size = null, orientation = 1;
            while (at + 4 <= buffer.length) {
                if (buffer[at++] !== 0xff) return null;
                while (buffer[at] === 0xff) at++;
                const marker = buffer[at++];
                if (marker === 0xda || marker === 0xd9) break;
                if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
                const length = buffer.readUInt16BE(at);
                if (length < 2 || at + length > buffer.length) return null;
                if (marker === 0xe1) orientation = exifOrientation(buffer.subarray(at + 2, at + length));
                if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
                    size = [buffer.readUInt16BE(at + 5), buffer.readUInt16BE(at + 3)];
                }
                at += length;
                // EXIF metadata conventionally precedes SOF. Stop here rather
                // than requiring the compressed image body in the header buffer.
                if (size) return dimensions(...size, orientation);
            }
        }
        if (String(extension).toLowerCase() === 'svg') {
            const tag = buffer.toString('utf8').match(/<svg\b[^>]*>/i)?.[0];
            if (!tag) return null;
            const attribute = name => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1];
            const pixels = value => value && /^\d+(?:\.\d+)?(?:px)?$/.test(value.trim()) ? parseFloat(value) : null;
            const width = pixels(attribute('width')), height = pixels(attribute('height'));
            if (width && height) return dimensions(width, height);
            // Percentage/missing SVG dimensions use browser defaults; leave
            // those to the existing decoder rather than guessing from viewBox.
        }
    } catch {}
    return null;
}

async function readImageDimensions(fullPath, version) {
    const key = `${fullPath}\0${version}`;
    if (cache.has(key)) {
        const promise = cache.get(key);
        cache.delete(key); cache.set(key, promise);
        return promise;
    }
    const pending = (async () => {
        let handle;
        try {
            handle = await require('fs').promises.open(fullPath, 'r');
            let buffer = Buffer.alloc(32768);
            let { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            let size = imageHeaderDimensions(buffer.subarray(0, bytesRead), fullPath.split('.').pop());
            if (!size && bytesRead === buffer.length) {
                // Unusually large JPEG metadata can push SOF beyond the first read.
                buffer = Buffer.alloc(262144);
                ({ bytesRead } = await handle.read(buffer, 0, buffer.length, 0));
                size = imageHeaderDimensions(buffer.subarray(0, bytesRead), fullPath.split('.').pop());
            }
            return size;
        } catch { return null; }
        finally { await handle?.close().catch(() => {}); }
    })();
    cache.set(key, pending);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return pending;
}

async function prepareGalleryImageDimensions(records, adapter, current = () => true) {
    if (typeof adapter?.getFullPath !== 'function') return;
    const pending = records.filter(record => !record.mediaInfo && record.file
        && /^(png|jpe?g|gif|bmp|webp|svg)$/i.test(record.file.extension));
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(8, pending.length) }, async () => {
        while (cursor < pending.length && current()) {
            const record = pending[cursor++];
            let fullPath;
            try { fullPath = adapter.getFullPath(record.file.path); } catch { continue; }
            const size = await readImageDimensions(fullPath, record.version);
            if (current() && size) record.mediaInfo = size;
        }
    }));
}

module.exports = { imageHeaderDimensions, readImageDimensions, prepareGalleryImageDimensions };
