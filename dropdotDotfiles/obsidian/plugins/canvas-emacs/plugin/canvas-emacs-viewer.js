// Keep iframe browsing contexts connected across Canvas node lifetimes.
function createCanvasViewerPool(getBridge, callbacks = {}, options = {}) {
  const viewers = new Map();
  let sequence = 0;
  function dispose(viewer) {
    if (!viewer) return;
    clearTimeout(viewer.readyTimer); viewer.failed = true;
    viewer.document.defaultView.removeEventListener('message', viewer.onMessage);
    for (const item of viewer.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Emacs viewer closed.')); }
    viewer.pending.clear(); viewer.overlay.remove(); viewer.parking.remove(); viewers.delete(viewer.document);
  }
  function create(document, destination) {
    const bridge = getBridge();
    const parking = document.createElement('div');
    parking.className = 'canvas-emacs-parking';
    Object.assign(parking.style, { position: 'fixed', left: '-10000px', top: '0', width: '640px', height: '430px', visibility: 'hidden', pointerEvents: 'none' });
    document.body.append(parking);
    const overlay = document.createElement('div');
    overlay.className = 'canvas-emacs-editor'; overlay.dataset.parked = 'true';
    Object.assign(overlay.style, { position: 'absolute', inset: '0', zIndex: '20', display: 'flex', flexDirection: 'column', background: '#1e1e1e' });
    // Keep lifecycle/error state internal; the editor occupies the full node.
    const status = document.createElement('span');
    const frame = document.createElement('iframe');
    frame.title = options.title || 'Emacs Markdown Modern editor';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    Object.assign(frame.style, { width: '100%', flex: '1 1 0', minHeight: '0', border: '0' });
    overlay.append(frame); (destination || parking).append(overlay);
    const viewer = { document, parking, overlay, status, frame, pending: new Map(), current: null, connected: false, origin: `http://127.0.0.1:${bridge.port}`, port: bridge.port };
    let resolveReady, rejectReady;
    viewer.ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    // Preload failure must not become an unhandled rejection at app startup.
    viewer.ready.catch(() => {});
    viewer.readyTimer = setTimeout(() => { viewer.failed = true; rejectReady(new Error('Emacs viewer startup timed out.')); }, 15000);
    viewer.onMessage = event => {
      if (event.source !== frame.contentWindow || event.origin !== viewer.origin) return;
      const data = event.data;
      if (data?.type === 'canvas-emacs-viewer-ready') {
        viewer.connected = true; viewer.overlay.dataset.viewerInstance = data.instance;
        clearTimeout(viewer.readyTimer); resolveReady(viewer);
      } else if (data?.type === 'canvas-emacs-viewer-disconnected') viewer.connected = false;
      else if (data?.type === 'canvas-emacs-control-result') {
        const item = viewer.pending.get(data.requestId);
        if (item) { clearTimeout(item.timer); viewer.pending.delete(data.requestId); data.error ? item.reject(new Error(data.error)) : item.resolve(); }
      } else if (data?.type === 'canvas-emacs-copy') {
        const current = viewer.current;
        if (!current || current.closed || data.id !== current.id || data.generation !== current.generation ||
            typeof data.text !== 'string' || data.text.length > 4 * 1024 * 1024) return;
        callbacks.copy?.(current, data.text);
      } else if (data?.type === 'canvas-emacs-close') {
        const current = viewer.current;
        if (!current || current.closed || data.id !== current.id || data.generation !== current.generation) return;
        void callbacks.close?.(current);
      } else if (data?.type === 'canvas-emacs-paste-image') {
        const current = viewer.current;
        if (!current || current.closed || data.id !== current.id || data.generation !== current.generation) return;
        const reply = value => {
          if (!viewer.failed) frame.contentWindow?.postMessage({ type: 'canvas-emacs-paste-image-result',
            requestId: data.requestId, id: current.id, generation: current.generation, ...value }, viewer.origin);
        };
        Promise.resolve().then(() => {
          if (!callbacks.pasteImage) throw new Error('Image paste is unavailable in this editor.');
          return callbacks.pasteImage(current, { mime: data.mime, bytes: data.bytes });
        }).then(text => reply({ text }), error => reply({ error: error.message }));
      } else if (data?.type === 'canvas-emacs-ready') {
        const current = viewer.current;
        if (!current || current.closed || data.id !== current.id || data.generation !== current.generation) return;
        overlay.dataset.displayLive = 'true';
        overlay.dataset.editorBackend = 'browser';
        if (Number.isInteger(data.nativeWindows) && data.nativeWindows >= 0)
          overlay.dataset.nativeWindows = String(data.nativeWindows);
        overlay.dataset.displayWidth = String(data.width); overlay.dataset.displayHeight = String(data.height);
        if (!overlay.dataset.switchRenderMs) overlay.dataset.switchRenderMs = String(Date.now() - current.openedAt);
        callbacks.frame?.(current, data);
      }
    };
    document.defaultView.addEventListener('message', viewer.onMessage);
    for (const name of ['pointerdown', 'mousedown', 'dblclick', 'keydown']) overlay.addEventListener(name, event => event.stopPropagation());
    frame.src = `${viewer.origin}/editor.html#token=${bridge.token}`;
    viewers.set(document, viewer);
    return viewer;
  }
  function ensure(document) {
    const viewer = viewers.get(document), bridge = getBridge();
    if (viewer && viewer.port === bridge.port && !viewer.failed && viewer.frame.isConnected && (viewer.connected || !viewer.overlay.dataset.viewerInstance)) return viewer;
    if (viewer) dispose(viewer);
    return create(document);
  }
  function move(viewer, destination) {
    if (!viewer.frame.isConnected || !destination.isConnected) throw new Error('Canvas editor content was removed.');
    if (typeof destination.moveBefore === 'function') { destination.moveBefore(viewer.overlay, null); return viewer; }
    // Ordinary iframe reparenting reloads it: explicitly rebuild instead.
    const current = viewer.current, document = viewer.document;
    dispose(viewer); viewer = create(document, destination); viewer.current = current;
    return viewer;
  }
  async function command(viewer, action, current) {
    await viewer.ready;
    if (action === 'park' || action === 'suspend' || action === 'focus') {
      viewer.frame.contentWindow?.postMessage({ type: 'canvas-emacs-control', action }, viewer.origin); return;
    }
    if (!viewer.connected) throw new Error('Emacs viewer is disconnected.');
    const requestId = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { viewer.pending.delete(requestId); reject(new Error('Emacs viewer control timed out.')); }, 15000);
      viewer.pending.set(requestId, { resolve, reject, timer });
      viewer.frame.contentWindow.postMessage({ type: 'canvas-emacs-control', action, requestId, id: current.id, generation: current.generation }, viewer.origin);
    });
  }
  function park(current, suspended = true) {
    let viewer = current.viewer;
    if (!viewer || viewer.current !== current) return;
    const width = viewer.overlay.clientWidth, height = viewer.overlay.clientHeight;
    if (width && height) { viewer.parking.style.width = `${width}px`; viewer.parking.style.height = `${height}px`; }
    viewer.frame.contentWindow?.postMessage({ type: 'canvas-emacs-control', action: 'suspend' }, viewer.origin);
    if (viewer.overlay.isConnected && typeof viewer.parking.moveBefore === 'function') {
      viewer = move(viewer, viewer.parking); current.viewer = viewer;
    } else {
      dispose(viewer); current.viewer = null; return;
    }
    viewer.overlay.dataset.parked = 'true';
    if (suspended) { viewer.current = null; void command(viewer, 'park').catch(() => {}); }
  }
  function mount(current) {
    let viewer = ensure(current.content.ownerDocument);
    viewer.current = current; viewer = move(viewer, current.content); viewer.current = current;
    viewer.overlay.dataset.parked = 'false'; current.viewer = viewer;
    current.overlay = viewer.overlay; current.status = viewer.status;
    return viewer;
  }
  return { ensure, mount, park, command, dispose: () => { for (const viewer of [...viewers.values()]) { clearTimeout(viewer.readyTimer); dispose(viewer); } } };
}
module.exports = { createCanvasViewerPool, createNativeViewerPool: createCanvasViewerPool };
