function validateBrowserInput(message) {
  if (!message || typeof message !== 'object') throw new Error('Invalid browser editor input');
  if (message.op === 'copy' && ((message.point === undefined && message.mark === undefined) ||
      (Number.isSafeInteger(message.point) && message.point >= 1 && Number.isSafeInteger(message.mark) && message.mark >= 1))) return message;
  if (message.op === 'resize' && message.tableColumns !== undefined &&
      (!Number.isInteger(message.tableColumns) || message.tableColumns < 20 || message.tableColumns > 1000))
    throw new Error('Invalid browser table width');
  if (message.op === 'point' && Number.isSafeInteger(message.point) && message.point >= 1 &&
      (message.mark === undefined || (Number.isSafeInteger(message.mark) && message.mark >= 1))) return message;
  if (message.op === 'viewport' && Number.isSafeInteger(message.start) && Number.isSafeInteger(message.end) &&
      message.start >= 1 && message.end >= message.start) return message;
  if (message.op === 'key' && typeof message.key === 'string' && message.key.length <= 100) return message;
  if (message.op === 'text' && typeof message.text === 'string' && Buffer.byteLength(message.text) <= 1024 * 1024) return message;
  if (message.op === 'resize' && Number.isInteger(message.width) && Number.isInteger(message.height) &&
      message.width >= 40 && message.height >= 40 && message.width <= 4096 && message.height <= 4096) return message;
  throw new Error('Invalid browser editor input');
}

class SerialQueue {
  constructor() { this.tail = Promise.resolve(); }
  run(operation) {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
}

function validateTypography(value) {
  if (!value || !Number.isFinite(value.bodyPx) || value.bodyPx < 4 || value.bodyPx > 256 ||
      !Array.isArray(value.headingPx) || value.headingPx.length !== 6 ||
      value.headingPx.some(size => !Number.isFinite(size) || size < 4 || size > 512))
    throw Object.assign(new Error('Invalid Canvas typography'), { status: 400 });
  return { bodyPx: value.bodyPx, headingPx: [...value.headingPx] };
}

module.exports = { validateBrowserInput, validateTypography, SerialQueue };
