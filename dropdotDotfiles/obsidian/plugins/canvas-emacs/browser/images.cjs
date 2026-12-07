const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const crypto = require('node:crypto');
const mimeTypes = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon' };
const maxBytes = 20 * 1024 * 1024;
class ImageAssets {
  constructor(token) { this.token = token; this.assets = new Map(); this.id = null; }
  begin(id) { this.id = id; this.assets.clear(); }
  decorate(state) {
    if (state.op !== 'render') return state;
    const visit = run => {
      if (Array.isArray(run)) return run.map(visit);
      if (!run || typeof run !== 'object') return run;
      run = Object.fromEntries(Object.entries(run).map(([key,value])=>[key,key === 'image' ? value : visit(value)]));
      if (!run.image) return run;
      const image = run.image, mime = mimeTypes[image.type];
      if (!mime) return { ...run, image: null, text: `[Unsupported image: ${image.type}]` };
      let stamp = '';
      if (image.file) { try { const stat = syncFs.statSync(image.file); stamp = `${stat.mtimeMs}:${stat.size}`; } catch {} }
      const asset = crypto.createHash('sha256').update(JSON.stringify([image.file, image.data, image.type, stamp])).digest('hex');
      this.assets.set(asset, { file: image.file, data: image.data, mime });
      return { ...run, image: { src: `/api/image?asset=${asset}&id=${encodeURIComponent(this.id)}&token=${this.token}`, width: image.width, height: image.height, maxWidth: image.maxWidth, maxHeight: image.maxHeight } };
    };
    return visit(state);
  }
  async read(asset) {
    const image = this.assets.get(asset);
    if (!image) throw Object.assign(new Error('Image is not part of this editor session'), { status: 404 });
    if (image.file && (await fs.stat(image.file)).size > maxBytes) throw Object.assign(new Error('Image exceeds 20 MiB'), { status: 413 });
    if (image.data && image.data.length > maxBytes * 4 / 3 + 4) throw Object.assign(new Error('Image exceeds 20 MiB'), { status: 413 });
    const data = image.file ? await fs.readFile(image.file) : Buffer.from(image.data || '', 'base64');
    if (data.length > maxBytes) throw Object.assign(new Error('Image exceeds 20 MiB'), { status: 413 });
    return { data, mime: image.mime };
  }
}
module.exports = { ImageAssets };
