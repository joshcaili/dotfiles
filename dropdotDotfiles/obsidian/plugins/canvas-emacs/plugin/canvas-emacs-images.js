const path = require('path');
const { randomUUID } = require('crypto');
const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

async function importClipboardImage(app, current, image) {
  const extension = extensions[image?.mime];
  if (!extension || Object.prototype.toString.call(image.bytes) !== '[object ArrayBuffer]' ||
      !image.bytes.byteLength || image.bytes.byteLength > MAX_IMAGE_BYTES)
    throw new Error('Paste a supported image smaller than 20 MiB.');
  const source = current.file?.path || current.canvas?.view?.file?.path || '';
  const filename = `Pasted image ${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`;
  // Obsidian owns attachment placement (including a note-relative folder),
  // directory creation, and collision avoidance. Never write into /tmp.
  const destination = await app.fileManager.getAvailablePathForAttachment(filename, source);
  if (current.closed) throw new Error('The original editor was closed before the image was pasted.');
  const file = await app.vault.createBinary(destination, image.bytes);
  const relative = path.posix.relative(source ? path.posix.dirname(source) : '', file.path);
  const encoded = relative.split('/').map(part => encodeURIComponent(part)
    .replace(/[()]/g, char => '%' + char.charCodeAt(0).toString(16))).join('/');
  // A source-relative Markdown link also resolves immediately in the retained
  // Emacs buffer, without relying on a metadata-cache refresh or a new session.
  return `![](${encoded})`;
}
module.exports = { importClipboardImage, MAX_IMAGE_BYTES };
