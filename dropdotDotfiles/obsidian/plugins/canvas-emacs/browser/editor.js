import { emacsKey } from './keys.js';
import { paintBuffer, paintChrome, layoutBuffer, sourcePosition, resetImages } from './render.js';
const parameters = new URLSearchParams(location.hash.slice(1));
const token = parameters.get('token');
history.replaceState(null, '', location.pathname);
const screen = document.getElementById('document'), echo = document.getElementById('echo');
const input = document.querySelector('textarea');
const instance = crypto.randomUUID();
const ws = new WebSocket(`ws://${location.host}/editor?token=${encodeURIComponent(token)}`);
let id = null, generation = 0, bound = false, live = false, parked = true;
let state, composing = false, lastDimensions = '', lastResize = '', lastBody = '', lastPoint = null;
let lastViewport = '', viewportFrame, readyFrame, bindingSequence = 0;
const pending = new Map();
const imageRequests = new Map();
let inputTail = null, imageRequestId = 0;
const post = message => window.parent.postMessage({ ...message, instance }, '*');
const send = message => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
const sameSession = (session, version) => session === id && version === generation;
function queueInput(work) {
  const task = (inputTail || Promise.resolve()).then(work).catch(error => {
    echo.hidden = false; echo.textContent = error.message;
  });
  inputTail = task;
  void task.then(() => { if (inputTail === task) inputTail = null; });
}
const sendInput = message => {
  if (!bound || !live || parked || !id) return;
  const session = id, version = generation;
  const transmit = () => { if (sameSession(session, version)) send({ ...message, sessionId: session, generation: version }); };
  if (inputTail) queueInput(transmit); else transmit();
};
function resetInput() { composing = false; input.value = ''; cancelAnimationFrame(viewportFrame); }
function control(data) {
  if (data.action === 'suspend') { parked = true; cancelAnimationFrame(viewportFrame); return; }
  if (data.action === 'park') {
    parked = true; bound = false; live = false; id = null; state = null;
    bindingSequence++; resetInput(); cancelAnimationFrame(readyFrame); return;
  }
  if (data.action === 'focus') { if (bound && !parked) input.focus({ preventScroll: true }); return; }
  if (data.action === 'bind') {
    resetInput(); bindingSequence++; cancelAnimationFrame(readyFrame);
    id = data.id; generation = data.generation;
    bound = false; live = false; parked = false; state = null;
    lastDimensions = ''; lastResize = ''; lastBody = ''; lastPoint = null; lastViewport = '';
    screen.replaceChildren(); screen.scrollTop = 0; screen.scrollLeft = 0; resetImages(screen);
    paintChrome(document, { palette: {}, runs: [], modeLine: {} });
    echo.hidden = false; echo.textContent = 'Opening Emacs…';
  } else if (data.action === 'quiesce') {
    // A synchronous Canvas detach may have suspended input first. Commit the
    // active composition to its old session before the ordered socket barrier.
    if (composing && input.value && bound && id) {
      const message = { op: 'text', text: input.value, sessionId: id, generation };
      const transmit = () => { if (sameSession(message.sessionId, message.generation)) send(message); };
      if (inputTail) queueInput(transmit); else transmit();
    }
    // A delayed acknowledgement for an earlier bind must not re-enable input
    // after this barrier, even when that bind used the same node generation.
    bindingSequence++; cancelAnimationFrame(readyFrame);
    bound = false; resetInput();
  } else return;
  const transmit = () => {
    if (!sameSession(data.id, data.generation)) return;
    pending.set(data.requestId, { ...data, sequence: bindingSequence });
    send({ op: data.action, requestId: data.requestId, sessionId: data.id, generation: data.generation });
  };
  // An image accepted before Close/switch must finish importing and inserting
  // into its original buffer before the bridge drains/saves that buffer.
  if (data.action === 'quiesce' && inputTail) void inputTail.then(transmit); else transmit();
}
window.addEventListener('message', event => {
  if (event.source !== window.parent) return;
  if (event.data?.type === 'canvas-emacs-paste-image-result') {
    const data = event.data, request = imageRequests.get(data.requestId);
    if (!request || data.id !== request.id || data.generation !== request.generation) return;
    imageRequests.delete(data.requestId); clearTimeout(request.timer);
    data.error ? request.reject(new Error(data.error)) : request.resolve(data.text);
    return;
  }
  if (event.data?.type !== 'canvas-emacs-control') return;
  if (ws.readyState !== WebSocket.OPEN) {
    post({ type: 'canvas-emacs-control-result', requestId: event.data.requestId, error: 'Emacs viewer is disconnected.' }); return;
  }
  control(event.data);
});
function updateGeometry() {
  if (!state || parked) return;
  layoutBuffer(screen, state); layoutBuffer(document.getElementById('minibuffer-input'), state);
  publishViewport();
}
window.addEventListener('canvas-emacs-layout', updateGeometry);
document.fonts?.ready.then(updateGeometry);
function publishViewport() {
  if (!state || parked || !bound) return;
  const rect = screen.getBoundingClientRect();
  if (!rect.height) return;
  const rows = [...screen.querySelectorAll('.buffer-line')].filter(row => {
    const box = row.getBoundingClientRect(); return box.bottom > rect.top && box.top < rect.bottom;
  });
  if (!rows.length) return;
  const start = Number(rows[0].dataset.lineStart), end = Number(rows.at(-1).dataset.lineEnd) + 1;
  const range = `${start}:${end}`;
  if (range !== lastViewport) { lastViewport = range; sendInput({ op: 'viewport', start, end }); }
}
screen.addEventListener('scroll', () => {
  if (parked) return;
  cancelAnimationFrame(viewportFrame); viewportFrame = requestAnimationFrame(publishViewport);
}, { passive: true });
function announceReady() {
  if (!state || parked) return;
  const width = screen.clientWidth, height = screen.clientHeight, size = `${width}x${height}`;
  if (size !== lastDimensions) {
    lastDimensions = size;
    const sequence = bindingSequence, sessionId = id, version = generation, nativeWindows = state.nativeWindows;
    cancelAnimationFrame(readyFrame);
    readyFrame = requestAnimationFrame(() => {
      if (sequence !== bindingSequence || parked || sessionId !== id || version !== generation) return;
      post({ type: 'canvas-emacs-ready', id, generation, width, height, backend: 'browser', nativeWindows });
      if (bound) input.focus({ preventScroll: true });
    });
  }
  if (!bound || !width || !height) return;
  const face = state.palette?.table || state.palette?.default || {};
  const probe = document.createElement('span'); probe.textContent = 'MMMMMMMMMM';
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', fontFamily: face.family || 'monospace', fontSize: `${(face.size || 130) / 10 * (state.fontPixelScale || 1)}px` });
  document.body.append(probe);
  const cellWidth = probe.getBoundingClientRect().width / 10 || (face.size || 130) / 10 * (state.fontPixelScale || 1) * .6;
  probe.remove();
  const gutter = screen.querySelector('.line-number')?.getBoundingClientRect().width || 0;
  const tableColumns = Math.max(20, Math.min(1000, Math.floor((width - gutter - 16) / cellWidth) - 1));
  const dimensions = `${width}:${height}:${tableColumns}`;
  if (dimensions === lastResize) return;
  lastResize = dimensions;
  sendInput({ op: 'resize', width: Math.max(40, Math.min(4096, width)), height: Math.max(40, Math.min(4096, height)), tableColumns });
}
const observer = new ResizeObserver(announceReady); observer.observe(screen);
ws.addEventListener('open', () => { post({ type: 'canvas-emacs-viewer-ready', backend: 'browser' }); });
ws.addEventListener('message', event => {
  if (typeof event.data !== 'string') return;
  let message;
  try { message = JSON.parse(event.data); } catch { return; }
  const request = pending.get(message.requestId);
  if (request) {
    pending.delete(message.requestId);
    if (!message.error && message.op === 'bound' && request.sequence === bindingSequence &&
        !parked && request.id === id && request.generation === generation) {
      bound = true; announceReady(); publishViewport(); if (live) input.focus({ preventScroll: true });
    }
    post({ type: 'canvas-emacs-control-result', requestId: message.requestId, error: message.error }); return;
  }
  if (message.op === 'clipboard') {
    if (!parked && id && message.sessionId === id && message.generation === generation && typeof message.text === 'string')
      post({ type: 'canvas-emacs-copy', id, generation, text: message.text });
    return;
  }
  if (message.op === 'error') {
    if (parked || (message.sessionId !== undefined && message.sessionId !== id) ||
        (message.generation !== undefined && message.generation !== generation)) return;
    echo.hidden = false; echo.textContent = message.error; return;
  }
  if (message.op !== 'render' || parked || !id || (message.sessionId && message.sessionId !== id)) return;
  if (message.generation !== undefined && message.generation !== generation) return;
  state = message;
  const body = JSON.stringify([state.runs, state.lines, state.point, state.mark, state.evil, state.cursor, state.palette, state.lineSpacing]);
  paintChrome(document, state);
  if (body !== lastBody) { paintBuffer(screen, state); lastBody = body; }
  live = true;
  updateGeometry();
  if (state.point !== lastPoint) {
    const cursor = screen.querySelector('.caret');
    cursor?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    lastPoint = state.point;
  }
  announceReady(); publishViewport();
});
ws.addEventListener('close', () => {
  bound = false; live = false;
  for (const requestId of pending.keys()) post({ type: 'canvas-emacs-control-result', requestId, error: 'Emacs disconnected.' });
  pending.clear(); echo.hidden = false; echo.textContent = 'Emacs disconnected. Your draft remains in recovery.';
  post({ type: 'canvas-emacs-viewer-disconnected' });
});
document.addEventListener('keydown', event => {
  if (bound && live && !parked && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'g') {
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) post({ type: 'canvas-emacs-close', id, generation });
    return;
  }
  if (composing || event.isComposing || !bound || !live || parked) return;
  const systemCopy = !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'c' &&
    (event.metaKey || (event.ctrlKey && !/Mac|iPhone|iPad/.test(navigator.platform)));
  if (systemCopy) { event.preventDefault(); event.stopPropagation(); copySelection(); return; }
  // Let Chromium read the system clipboard and dispatch `paste` to the
  // focused textarea. Preventing this default turns Command-V into s-v and
  // suppresses the clipboard event entirely. Keep C-y as Emacs's own yank.
  const systemPaste = (!event.altKey && !event.shiftKey &&
    event.key.toLowerCase() === 'v' && (event.metaKey ||
      (event.ctrlKey && !/Mac|iPhone|iPad/.test(navigator.platform)))) ||
    (event.key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey);
  if (systemPaste) { input.focus({ preventScroll: true }); event.stopPropagation(); return; }
  const key = emacsKey(event);
  if (key) { event.preventDefault(); event.stopPropagation(); sendInput({ op: 'key', key }); }
});
function copySelection() {
  const selection = getSelection();
  if (selection && !selection.isCollapsed && screen.contains(selection.anchorNode) && screen.contains(selection.focusNode)) {
    const mark = sourcePosition(selection.anchorNode, selection.anchorOffset);
    const point = sourcePosition(selection.focusNode, selection.focusOffset);
    if (mark !== null && point !== null && mark !== point) { sendInput({ op: 'copy', point, mark }); return; }
  }
  sendInput({ op: 'copy' });
}
document.addEventListener('copy', event => {
  if (!bound || !live || parked) return;
  event.preventDefault(); event.stopPropagation(); copySelection();
});
input.addEventListener('compositionstart', () => { composing = true; });
input.addEventListener('compositionend', event => {
  if (composing && event.data) sendInput({ op: 'text', text: event.data });
  composing = false; input.value = '';
});
input.addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  const files = [...(clipboard?.items || [])].filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(Boolean);
  if (!files.length) files.push(...[...(clipboard?.files || [])].filter(file => file.type.startsWith('image/')));
  if (files.length) {
    event.preventDefault(); input.value = '';
    if (!bound || !live || parked || !id) return;
    const session = id, version = generation;
    for (const file of files) queueInput(async () => {
      if (!sameSession(session, version)) return;
      if (!file.size || file.size > 20 * 1024 * 1024) throw new Error('Paste an image smaller than 20 MiB.');
      const bytes = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the clipboard image.'));
        reader.readAsArrayBuffer(file);
      });
      if (!sameSession(session, version)) return;
      const text = await new Promise((resolve, reject) => {
        const requestId = `image-${++imageRequestId}`;
        const timer = setTimeout(() => { imageRequests.delete(requestId); reject(new Error('Clipboard image import timed out.')); }, 10000);
        imageRequests.set(requestId, { id: session, generation: version, resolve, reject, timer });
        post({ type: 'canvas-emacs-paste-image', requestId, id: session, generation: version, mime: file.type, bytes });
      });
      if (typeof text !== 'string') throw new Error('Image import did not return a Markdown embed.');
      if (sameSession(session, version)) send({ op: 'text', text, sessionId: session, generation: version });
    });
    return;
  }
  const text = event.clipboardData?.getData('text/plain');
  if (text !== undefined) { event.preventDefault(); sendInput({ op: 'text', text }); input.value = ''; }
});
screen.addEventListener('pointerdown', event => {
  if (!bound || !live || parked) return;
  input.focus({ preventScroll: true });
  const range = document.caretRangeFromPoint(event.clientX, event.clientY);
  const point = range && sourcePosition(range.startContainer, range.startOffset);
  if (point !== null && point !== undefined) sendInput({ op: 'point', point });
});
screen.addEventListener('pointerup', () => {
  if (!bound || !live || parked) return;
  const selection = getSelection();
  if (selection && !selection.isCollapsed) {
    const mark = sourcePosition(selection.anchorNode, selection.anchorOffset);
    const point = sourcePosition(selection.focusNode, selection.focusOffset);
    if (mark !== null && point !== null) sendInput({ op: 'point', point, mark });
  }
  input.focus({ preventScroll: true });
});
window.addEventListener('pagehide', () => {
  for (const request of imageRequests.values()) { clearTimeout(request.timer); request.reject(new Error('Editor closed during image paste.')); }
  imageRequests.clear(); observer.disconnect(); cancelAnimationFrame(viewportFrame); cancelAnimationFrame(readyFrame); ws.close();
});
