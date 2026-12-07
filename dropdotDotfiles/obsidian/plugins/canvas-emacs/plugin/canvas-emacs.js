const { Notice } = require('obsidian');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { nextCanvasEmacsText } = require('./canvas-emacs-sync');
const { createCanvasViewerPool } = require('./canvas-emacs-viewer');
const { createCanvasTypographyReader } = require('./canvas-emacs-typography');
const { registerCanvasEmacsCreation, registerCanvasEmacsEditing } = require('./canvas-emacs-create');
const { importClipboardImage } = require('./canvas-emacs-images');
function registerCanvasEmacs(plugin) {
  if (typeof plugin.app.vault.adapter.getBasePath !== 'function') return;
  const directory = plugin.manifest.dir || `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`;
  const root = path.join(plugin.app.vault.adapter.getBasePath(), directory, 'emacs-canvas');
  let bridge = null, child = null, starting = null, session = null, opening = false, pendingSelection = null, disposed = false;
  const typographyReader = createCanvasTypographyReader();
  let enabled = true;
  let prewarmTimer = null;
  const viewers = createCanvasViewerPool(() => bridge, {
    frame: current => current.updateTypography?.(),
    copy: (_current, text) => {
      try { require('electron').clipboard.writeText(text); }
      catch (error) { new Notice(`Copy failed: ${error.message}`, 12000); }
    },
    finish: current => finishSession(current).catch(error => { current.status.textContent = error.message; }),
    close: current => (current.conflicted ? endSession(current) : finishSession(current)).catch(error => { new Notice(error.message); }),
    pasteImage: async (current, image) => {
      try { return await importClipboardImage(plugin.app, current, image); }
      catch (error) { new Notice(`Image paste: ${error.message}`, 12000); throw error; }
    },
  }, { title: 'Emacs Markdown Modern windowless editor' });

  function startBridge(quiet = false) {
    if (bridge) return Promise.resolve(bridge);
    if (starting) return starting;
    if (!quiet) new Notice('Starting the Canvas Emacs display…');
    starting = new Promise((resolve, reject) => {
      const processHandle = spawn(process.env.CANVAS_EMACS_NODE || '/opt/homebrew/bin/node', [path.join(root, 'browser/bridge.cjs')], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      child = processHandle;
      let output = '', errors = '', settled = false;
      const timeout = setTimeout(() => {
        if (!settled) { settled = true; processHandle.kill(); reject(new Error('Canvas Emacs startup timed out.')); }
      }, 110000);
      processHandle.stdout.on('data', chunk => {
        output += chunk.toString();
        if (!output.includes('\n') || settled) return;
        try {
          const info = JSON.parse(output.split('\n')[0]);
          if (!Number.isInteger(info.port) || !/^[a-f0-9]{64}$/.test(info.token)) throw new Error('Invalid bridge response');
          settled = true; clearTimeout(timeout); bridge = info; resolve(info);
        } catch (error) { settled = true; clearTimeout(timeout); processHandle.kill(); reject(error); }
      });
      processHandle.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-4000); });
      processHandle.on('error', error => { if (!settled) { settled = true; clearTimeout(timeout); reject(error); } });
      processHandle.on('exit', () => {
        clearTimeout(timeout);
        if (child !== processHandle) return;
        bridge = null; child = null;
        viewers?.dispose();
        if (!settled) { settled = true; reject(new Error(errors.trim() || 'Canvas Emacs bridge exited.')); }
        if (session) {
          session.closed = true;
          clearInterval(session.timer); clearInterval(session.typographyTimer);
          session.restoreDetachHooks?.(); session.content.style.position = session.position;
          if (!disposed) new Notice(`Emacs stopped. Draft recovery: ${session.recovery}`, 12000);
          session = null;
        }
      });
    }).finally(() => { starting = null; });
    return starting;
  }

  function api(method, suffix, body) {
    if (!bridge) return Promise.reject(new Error('Emacs bridge is unavailable.'));
    return new Promise((resolve, reject) => {
      const request = http.request({ hostname: '127.0.0.1', port: bridge.port, path: `/api/${suffix}`, method,
        headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' } }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => {
          try {
            const value = JSON.parse(text);
            if (response.statusCode !== 200) reject(new Error(value.error || 'Emacs bridge request failed.'));
            else resolve(value);
          } catch (error) { reject(error); }
        });
        response.on('error', reject);
      });
      request.on('error', reject);
      request.setTimeout(15000, () => request.destroy(new Error('Emacs bridge request timed out.')));
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  function activeNode(target) {
    const candidates = [];
    for (const leaf of plugin.app.workspace.getLeavesOfType('canvas')) {
      const canvas = leaf.view.canvas;
      if (!canvas?.nodes) continue;
      const el = target?.closest?.('.canvas-node');
      let node;
      if (el) node = [...canvas.nodes.values()].find(candidate => candidate.nodeEl === el || candidate.nodeEl?.contains(el));
      else if (canvas.selection?.size === 1) node = [...canvas.selection][0];
      if (node && (target || plugin.app.workspace.activeLeaf === leaf)) return { node, canvas };
      if (node) candidates.push({ node, canvas, leaf });
    }
    const recent = plugin.app.workspace.getMostRecentLeaf?.();
    return candidates.find(candidate => candidate.leaf === recent) || (candidates.length === 1 ? candidates[0] : null);
  }

  async function openEditor(selection) {
    if (disposed) return;
    if (opening) { pendingSelection = selection; return; }
    if (session?.node === selection?.node && !session.closed && !session.detaching) {
      if (viewers && (!session.viewer?.connected || !session.viewer.frame.isConnected)) {
        try {
          const viewer = viewers.mount(session);
          delete session.overlay.dataset.displayLive;
          await viewers.command(viewer, 'bind', session);
        } catch (error) { new Notice(error.message); }
      } else if (session.viewer) await viewers.command(session.viewer, 'focus', session);
      else session.overlay.querySelector('iframe')?.focus();
      return;
    }
    if (!selection) { new Notice('Select a Canvas text or Markdown file node.'); return; }
    const { node, canvas } = selection;
    const data = node.getData?.();
    if (!data || (data.type !== 'text' && !(data.type === 'file' && /\.md$/i.test(data.file || '')))) {
      new Notice('Emacs supports text nodes and Markdown file nodes.'); return;
    }
    if (data.subpath) { new Notice('Open the whole Markdown file node to edit it in Emacs.'); return; }
    let content = node.nodeEl?.querySelector('.canvas-node-content');
    if (!content || (data.type === 'text' && typeof node.setData !== 'function')) {
      new Notice('This Canvas node does not expose the editing hooks Emacs needs.'); return;
    }
    if (!session && content.ownerDocument.querySelector('.canvas-emacs-editor:not([data-parked="true"])')) {
      new Notice('Finish the open Emacs node before editing another.'); return;
    }
    opening = true;
    const startedAt = Date.now();
    try {
      if (session) await finishSession(session);
      const savedAt = Date.now();
      if (disposed) return;
      const file = data.type === 'file' ? plugin.app.vault.getAbstractFileByPath(data.file) : null;
      if (data.type === 'file' && !file) throw new Error('The node’s Markdown file is missing.');
      const original = file ? await plugin.app.vault.read(file) : data.text || '';
      await startBridge();
      if (disposed) return;
      const sourcePath = file?.path || canvas.view?.file?.path;
      const vaultDirectory = plugin.app.vault.adapter.getBasePath();
      const baseDirectory = sourcePath ? path.dirname(path.join(vaultDirectory, sourcePath)) : vaultDirectory;
      const resources = {};
      if (plugin.app.metadataCache?.getFirstLinkpathDest) {
        for (const match of original.matchAll(/!\[[^\]]*\]\(([^)\n]+)\)|!\[\[([^\]\n]+)\]\]/g)) {
          const reference = (match[1] || match[2]).split('|')[0];
          let decoded = reference;
          try { decoded = decodeURIComponent(reference); } catch {}
          const resource = plugin.app.metadataCache.getFirstLinkpathDest(decoded, sourcePath || '');
          if (resource) resources[reference] = path.join(vaultDirectory, resource.path);
        }
      }
      const preparedViewer = viewers?.ensure(content.ownerDocument);
      if (preparedViewer) await preparedViewer.ready;
      const width = Math.max(40, Math.min(4096, Math.round(content.clientWidth || data.width || 640)));
      const height = Math.max(40, Math.min(4096, Math.round(content.clientHeight || data.height || 430)));
      const typography = typographyReader?.read(content.ownerDocument);
      const { id, generation = 0, pid, displayReused, bufferMs, recovery } = await api('POST', 'session', { text: original, baseDirectory, resources, width, height, ...(typography ? { typography } : {}) });
      const openedAt = Date.now();
      // Creation can pan/zoom Canvas while Emacs starts, replacing node content.
      content = node.nodeEl?.querySelector('.canvas-node-content') || content;
      if (disposed || !content.isConnected || canvas.nodes.get(node.id) !== node) {
        await api('DELETE', `session?id=${id}`); return;
      }
      const document = content.ownerDocument;
      const position = content.style.position;
      content.style.position = 'relative';
      const current = { id, generation, node, canvas, file, recovery, lastSynced: original, content, position, openedAt,
        syncing: false, closed: false, conflicted: false };
      let overlay, frame, status;
      if (viewers) {
        const viewer = viewers.mount(current);
        ({ overlay, frame, status } = viewer);
        for (const name of ['displayLive', 'switchRenderMs', 'displayWidth', 'displayHeight', 'nativeWindows', 'emacsPid']) delete overlay.dataset[name];
        overlay.dataset.sessionId = id; overlay.dataset.generation = String(generation);
        overlay.dataset.editorBackend = 'browser';
        if (pid) overlay.dataset.emacsPid = String(pid);
      }
      status.textContent = 'Autosave on · Double-click another node to switch';
      overlay.dataset.switchSaveMs = String(savedAt - startedAt);
      overlay.dataset.switchOpenMs = String(openedAt - savedAt);
      if (displayReused !== undefined) overlay.dataset.displayReused = String(displayReused);
      if (bufferMs !== undefined) overlay.dataset.switchBufferMs = String(bufferMs);
      current.updateTypography = () => {
        const viewerFrame = current.viewer?.frame || frame;
        if (current.closed || current.detaching || !viewerFrame.clientWidth) return;
        if (Date.now() - (current.lastTypographyCheck || 0) < 1000 || current.typographyUpdating) return;
        current.lastTypographyCheck = Date.now();
        const next = typographyReader.read(current.content.ownerDocument), signature = JSON.stringify(next);
        if (!next || signature === current.typographySignature) return;
        current.typographyUpdating = true;
        void api('POST', 'typography', next).then(result => {
          if (!result.deferred) current.typographySignature = signature;
        }).catch(error => { console.warn('Canvas Emacs typography:', error.message); })
          .finally(() => { current.typographyUpdating = false; });
      };
      current.typographySignature = JSON.stringify(typography);
      session = current;
      if (viewers) {
        installDetachHooks(current);
        await viewers.command(current.viewer, 'bind', current);
        current.typographyTimer = setInterval(current.updateTypography, 200);
      }
      current.timer = setInterval(() => { void sync(current); }, 700);
    } catch (error) { console.error('Canvas Emacs:', error); new Notice(`Canvas Emacs: ${error.message}`, 12000); }
    finally {
      opening = false;
      const next = pendingSelection; pendingSelection = null;
      if (next && !disposed) void openEditor(next);
    }
  }

  async function finishSession(current) {
    if (current.finishing) return current.finishing;
    current.finishing = (async () => {
      while (current.syncing || current.closed && session === current)
        await new Promise(resolve => setTimeout(resolve, 25));
      if (current.closed) return;
      if (current.conflicted) throw new Error('Resolve the outside edit before switching nodes. Your Emacs draft remains recoverable.');
      // Stop the poll while saving, synchronizing, and releasing the old editor.
      clearInterval(current.timer);
      try {
        if (current.viewer) await viewers.command(current.viewer, 'quiesce', current);
        await api('POST', `finish?id=${current.id}`);
        await sync(current);
        if (current.conflicted) throw new Error(current.status.textContent);
      } finally {
        // A failed flush must leave the original editor usable. Successful
        // finishes close it through sync; any retained session needs input back.
        if (!current.closed && current.viewer?.connected && !current.detaching) await viewers.command(current.viewer, 'bind', current).catch(() => {});
        if (!current.closed) current.timer = setInterval(() => { void sync(current); }, 700);
      }
    })();
    try { await current.finishing; }
    finally { current.finishing = null; }
  }

  async function sync(current) {
    if (current.closed || current.syncing || current.conflicted) return;
    current.syncing = true;
    try {
      if (current.canvas.nodes.get(current.node.id) !== current.node) {
        await endSession(current); return;
      }
      // Canvas virtualizes nodes outside the viewport. Flush before releasing
      // a detached overlay so its last keystrokes still reach the node.
      if (!current.overlay.isConnected || current.detaching) await api('POST', `finish?id=${current.id}`);
      const snapshot = await api('GET', `session?id=${current.id}`);
      if (current.closed) return;
      if (snapshot.text !== current.lastSynced) {
        if (current.file) {
          await plugin.app.vault.process(current.file, value => nextCanvasEmacsText(value, current.lastSynced, snapshot.text).text);
        } else {
          const data = current.node.getData();
          if (data.type !== 'text') throw new Error('The Canvas node type changed during editing.');
          const update = nextCanvasEmacsText(data.text || '', current.lastSynced, snapshot.text);
          if (update.changed) { current.node.setData({ ...data, text: update.text }); current.canvas.requestSave(); }
        }
        current.lastSynced = snapshot.text;
        current.status.textContent = 'Autosaved · Double-click another node to switch';
      }
      if (snapshot.result === 'done' || snapshot.result === 'cancel') await endSession(current);
    } catch (error) {
      current.conflicted = true; current.status.textContent = error.message;
      new Notice(`${error.message} Recovery: ${current.recovery || bridge?.recovery || 'temporary Canvas Emacs folder'}`, 15000);
    } finally { current.syncing = false; }
  }

  async function endSession(current) {
    if (current.closed) return;
    current.closed = true; clearInterval(current.timer); clearInterval(current.typographyTimer);
    if (current.onMessage) current.content.ownerDocument.defaultView.removeEventListener('message', current.onMessage);
    current.restoreDetachHooks?.();
    current.status.textContent = 'Closing Emacs…';
    try {
      if (current.viewer?.connected) await viewers.command(current.viewer, 'quiesce', current).catch(() => {});
      if (bridge) {
        const released = await api('DELETE', `session?id=${current.id}`);
        if (current.conflicted && released.recovery) new Notice(`Emacs draft retained: ${released.recovery}`, 12000);
      }
    } finally {
      // Keep the editor occupied until Emacs has released its session.
      if (viewers) viewers.park(current); else current.overlay.remove();
      current.content.style.position = current.position;
      if (session === current) session = null;
      current.canvas.wrapperEl?.focus?.();
    }
  }

  function installDetachHooks(current) {
    const originals = [];
    for (const name of ['preDetach', 'detach', 'unmountContent']) {
      if (typeof current.node[name] !== 'function') continue;
      const original = current.node[name], own = Object.hasOwn(current.node, name);
      const wrapper = function(...args) {
        if (!current.closed && !current.detaching && current.viewer) {
          current.detaching = true; viewers.park(current, false);
          void finishSession(current).catch(error => { current.status.textContent = error.message; });
        }
        return original.apply(this, args);
      };
      current.node[name] = wrapper; originals.push({ name, original, own, wrapper });
    }
    current.restoreDetachHooks = () => {
      for (const { name, original, own, wrapper } of originals) if (current.node[name] === wrapper) {
        if (own) current.node[name] = original; else delete current.node[name];
      }
    };
  }

  async function preload() {
    if (disposed || session) return;
    try {
      await startBridge(true);
      if (disposed || session) return;
      const typography = typographyReader.read(document);
      if (typography) await api('POST', 'typography', typography);
      const prepared = await api('POST', 'prewarm');
      if (disposed) return;
      if (prepared.deferred) { prewarmTimer = setTimeout(() => { void preload(); }, 1000); return; }
      const viewer = viewers.ensure(document);
      await viewer.ready;
      viewer.overlay.dataset.prewarmMs = String(prepared.timings?.prewarmMs || 0);
      viewer.overlay.dataset.prewarmed = 'true';
    } catch (error) { if (!disposed) console.warn('Canvas Emacs preload:', error.message); }
  }
  plugin.app.workspace.onLayoutReady?.(() => { prewarmTimer = setTimeout(() => { void preload(); }, 0); });

  const edit = () => { void openEditor(activeNode()); };
  plugin.addCommand({ id: 'canvas-emacs-edit-node', name: 'Edit selected Canvas node in Emacs (windowless)', callback: edit });
  registerCanvasEmacsCreation(plugin, { isEnabled: () => enabled && !disposed, openEditor });
  registerCanvasEmacsEditing(plugin, { isEnabled: () => enabled && !disposed, openEditor });
  plugin.addCommand({ id: 'canvas-emacs-toggle-opening', name: 'Toggle opening Canvas nodes in Emacs', callback: () => {
    enabled = !enabled; new Notice(`Canvas Emacs on double-click: ${enabled ? 'on' : 'off'}`);
  } });
  plugin.registerDomEvent(document, 'dblclick', event => {
    if (!enabled || event.target.closest?.('.canvas-emacs-editor') || !event.target.closest?.('.canvas-node')) return;
    const selected = activeNode(event.target);
    const data = selected?.node.getData?.();
    if (data?.type !== 'text' && !(data?.type === 'file' && /\.md$/i.test(data.file || '') && !data.subpath)) return;
    event.preventDefault(); event.stopImmediatePropagation(); void openEditor(selected);
  }, true);
  plugin.registerDomEvent(document, 'keydown', event => {
    if (!enabled || event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey ||
        !event.target.closest?.('.canvas-wrapper,.canvas-node') ||
        event.target.closest?.('input,textarea,[contenteditable="true"],.cm-editor,.canvas-emacs-editor')) return;
    const selected = activeNode();
    const data = selected?.node.getData?.();
    if (data?.type !== 'text' && !(data?.type === 'file' && /\.md$/i.test(data.file || '') && !data.subpath)) return;
    event.preventDefault(); event.stopImmediatePropagation(); void openEditor(selected);
  }, true);
  plugin.register(() => {
    disposed = true;
    if (session) { clearInterval(session.timer); clearInterval(session.typographyTimer); if (session.onMessage) session.content.ownerDocument.defaultView.removeEventListener('message', session.onMessage); session.restoreDetachHooks?.(); if (!viewers) session.overlay.remove(); session.content.style.position = session.position; session.closed = true; session = null; }
    clearTimeout(prewarmTimer); viewers?.dispose(); typographyReader?.dispose();
    child?.kill();
  });
}
module.exports = { registerCanvasEmacs };
