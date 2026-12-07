import { App, Notice, Plugin, PluginSettingTab, Setting, Platform } from 'obsidian';
import type { KeymapEventHandler, KeymapEventListener } from 'obsidian';
import { AdditiveSelectionController } from './additive-selection';
import { NativeMarqueeScrollController } from './native-marquee-scroll';
import { enclosesNode } from './selection-geometry';
import { hookWheelZoomOut, type CanvasWheelZoom } from './wheel-zoom-out';
import { resizeSelectedNodesToFit, type CanvasForNodeResizing } from './resize-selected-nodes';

interface CanvasZoomSettings {
	defaultZoom: number;
	enforceOnOpen: boolean;
	zoomOutAroundCursor: boolean;
}

const DEFAULT_SETTINGS: CanvasZoomSettings = {
	defaultZoom: 0, // 0 is 100% in base-2 log
	enforceOnOpen: false,
	zoomOutAroundCursor: true
}

export default class CanvasZoomController extends Plugin {
	settings: CanvasZoomSettings;
	statusBarItemEl: HTMLElement;
	activeCanvasView: any | null = null;
	lastKnownZoom: number | null = null;
	private lastPercentage: number | null = null;
	private monitorCanvas: any | null = null;
	private monitorCleanups: Array<() => void> = [];
	private zoomFrame: number | null = null;
	private frameWindow: Window | null = null;
	private defaultZoomTimer: ReturnType<typeof setTimeout> | null = null;
	private unloaded = false;
	private waitingForCanvas: MutationObserver | null = null;
	private selectionController: AdditiveSelectionController | null = null;
	private selectionFile: string | undefined;
	private nativeMarqueeScrollController: NativeMarqueeScrollController | null = null;
	private wheelZoomCleanups = new Map<CanvasWheelZoom, () => void>();

	async onload() {
		await this.loadSettings();
		if (this.unloaded) return;

		this.addCommand({
			id: 'select-group-contents', name: 'Select contents of selected groups',
			checkCallback: (checking: boolean) => this.selectGroupContents(checking)
		});
		this.addCommand({
			id: 'resize-nodes-to-fit-content', name: 'Resize selected nodes to fit content',
			checkCallback: checking => {
				const view = this.app.workspace.activeLeaf?.view as { getViewType(): string; canvas?: CanvasForNodeResizing } | undefined;
				if (view?.getViewType() !== 'canvas') return false;
				return resizeSelectedNodesToFit(view.canvas, checking, count => {
					const subject = count === 1 ? 'A selected card is' : `${count} selected cards are`;
					new Notice(`${subject} still hidden or loading. Bring the content into view or zoom in, then run the command again.`);
				});
			}
		});

		// Add status bar item
		this.statusBarItemEl = this.addStatusBarItem();
		this.statusBarItemEl.setText('');
		this.statusBarItemEl.addClass('canvas-zoom-status-bar');
		this.statusBarItemEl.style.cursor = 'pointer';
		
		// Click to reset to default zoom
		this.registerDomEvent(this.statusBarItemEl, 'click', () => {
			if (this.activeCanvasView && this.activeCanvasView.canvas) {
				const canvas = this.activeCanvasView.canvas;
				canvas.setViewport(canvas.x, canvas.y, this.settings.defaultZoom);
				this.scheduleZoomUpdate();
			}
		});

		// Settings tab
		this.addSettingTab(new CanvasZoomSettingTab(this.app, this));

		// Monitor for active canvas views
		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				this.handleLayoutChange();
			})
		);

		// Also check on active-leaf-change as it's sometimes more reliable for switching tabs
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				this.handleLayoutChange();
			})
		);

		this.registerEvent(this.app.workspace.on('file-open', () => this.handleLayoutChange()));
		this.registerEvent(this.app.workspace.on('window-open', () => this.syncWheelZoomHooks()));
		this.registerEvent(this.app.workspace.on('window-close', () => this.syncWheelZoomHooks()));

		// Initial check in case it's loaded while a canvas is already open
		this.app.workspace.onLayoutReady(() => {
			this.handleLayoutChange();
		});

		// Obsidian gives embedded Canvas editors an Escape binding that leaves
		// Live Preview whenever Vim is not in Insert mode. Translate physical
		// Escape to Vim's equivalent Ctrl+[ before that binding can run.
		this.registerDomEvent(window, 'keydown', (event: KeyboardEvent) => {
			const relayedEvent = event as KeyboardEvent & {
				isRelayed?: boolean;
				targetNode?: EventTarget | null;
			};

			if (
				event.key !== 'Escape' ||
				event.defaultPrevented ||
				(!event.isTrusted && !relayedEvent.isRelayed)
			) return;

			// Text cards render CodeMirror in an iframe. Obsidian relays their key
			// events to this window while preserving the original iframe target.
			const target = (relayedEvent.targetNode ?? event.target) as Element | null;
			if (!target || typeof target.closest !== 'function') return;

			const editorEl = target.closest('.cm-content');
			if (!editorEl || !this.findEditingCanvasNode(editorEl)) return;

			const editorWindow = editorEl.ownerDocument.defaultView;
			if (!editorWindow) return;

			event.preventDefault();
			event.stopPropagation();
			event.stopImmediatePropagation();

			editorEl.dispatchEvent(new editorWindow.KeyboardEvent('keydown', {
				key: '[',
				code: 'BracketLeft',
				keyCode: 219,
				which: 219,
				ctrlKey: true,
				bubbles: true,
				cancelable: true,
				repeat: event.repeat,
				view: editorWindow
			}));
		}, { capture: true });
	}

	onunload() {
		this.unloaded = true;
		this.stopZoomMonitor();
		for (const cleanup of this.wheelZoomCleanups.values()) cleanup();
		this.wheelZoomCleanups.clear();
		this.activeCanvasView = null;
	}

	handleLayoutChange() {
		if (this.unloaded) return;
		this.syncWheelZoomHooks();
		const view = this.app.workspace.activeLeaf?.view;
		if (!view || view.getViewType() !== 'canvas') {
			this.stopZoomMonitor();
			this.activeCanvasView = null;
			this.lastKnownZoom = null;
			if (this.lastPercentage !== null) this.statusBarItemEl.setText('');
			this.lastPercentage = null;
			return;
		}

		const canvas = (view as any).canvas;
		const changed = this.activeCanvasView !== view || this.monitorCanvas !== canvas;
		if (changed) this.stopZoomMonitor();
		this.activeCanvasView = view;
		if (!canvas) {
			const root = (view as any).containerEl as HTMLElement | undefined;
			if (root && !this.waitingForCanvas) {
				const ownerWindow = root.ownerDocument.defaultView as Window & typeof globalThis;
				this.waitingForCanvas = new ownerWindow.MutationObserver(() => this.handleLayoutChange());
				this.waitingForCanvas.observe(root, { childList: true, subtree: true });
			}
			return;
		}
		this.waitingForCanvas?.disconnect();
		this.waitingForCanvas = null;
		this.startZoomMonitor();
		if (this.selectionController && this.selectionFile !== (view as any).file?.path) {
			this.selectionController.dispose();
			this.selectionController = null;
			this.nativeMarqueeScrollController?.dispose();
			this.nativeMarqueeScrollController = null;
		}
		if (!this.selectionController && canvas.wrapperEl?.ownerDocument.defaultView) {
			this.selectionController = new AdditiveSelectionController(canvas, canvas.wrapperEl);
			this.nativeMarqueeScrollController = new NativeMarqueeScrollController(canvas, canvas.wrapperEl);
			this.selectionFile = (view as any).file?.path;
		}
		if (!changed) return;
		this.readZoom();
		if (this.settings.enforceOnOpen) {
			this.defaultZoomTimer = setTimeout(() => {
				this.defaultZoomTimer = null;
				if (this.unloaded || this.activeCanvasView !== view || (view as any).canvas !== canvas) return;
				canvas.setViewport(canvas.x, canvas.y, this.settings.defaultZoom);
				this.scheduleZoomUpdate();
			}, 100);
		}
	}

	private syncWheelZoomHooks() {
		if (this.unloaded) return;
		const canvases = new Set<CanvasWheelZoom>();
		for (const { view } of this.app.workspace.getLeavesOfType('canvas')) {
			const canvas = (view as { canvas?: CanvasWheelZoom }).canvas;
			if (canvas) canvases.add(canvas);
		}
		for (const [canvas, cleanup] of this.wheelZoomCleanups) {
			if (canvases.has(canvas)) continue;
			cleanup();
			this.wheelZoomCleanups.delete(canvas);
		}
		for (const canvas of canvases) {
			if (this.wheelZoomCleanups.has(canvas)) continue;
			const cleanup = hookWheelZoomOut(canvas, () => this.settings.zoomOutAroundCursor);
			if (cleanup) this.wheelZoomCleanups.set(canvas, cleanup);
		}
	}

	selectGroupContents(checking: boolean): boolean {
		const view = this.app.workspace.activeLeaf?.view as any;
		const canvas = view?.getViewType?.() === 'canvas' ? view.canvas : null;
		if (!canvas?.nodes?.values || !canvas.selection || typeof canvas.selectAll !== 'function') return false;
		const groups = Array.from(canvas.selection as Set<any>).filter(node => node?.getData?.()?.type === 'group' && canvas.nodes.get(node.id) === node);
		if (!groups.length) return false;
		const bounds = groups.map(node => node.getData()).filter(data =>
			[data.x, data.y, data.width, data.height].every(Number.isFinite) && data.width >= 0 && data.height >= 0)
			.map(data => ({ minX: data.x, minY: data.y, maxX: data.x + data.width, maxY: data.y + data.height }));
		if (!bounds.length) return false;
		if (!checking) {
			const selected = new Set<any>(groups);
			for (const node of canvas.nodes.values()) {
				const data = node.getData?.();
				if (data && bounds.some(box => enclosesNode(box, data))) selected.add(node);
			}
			canvas.selectAll(selected);
		}
		return true;
	}

	findEditingCanvasNode(editorEl: Element): Element | null {
		let currentEl: Element | null = editorEl;

		while (currentEl) {
			const canvasNode = currentEl.closest('.canvas-node');
			if (canvasNode) {
				return canvasNode.classList.contains('is-editing') ? canvasNode : null;
			}

			// closest() cannot cross an iframe boundary, so continue from the
			// iframe element in its parent document when necessary.
			currentEl = currentEl.ownerDocument.defaultView?.frameElement ?? null;
		}

		return null;
	}

	private scheduleZoomUpdate() {
		if (this.unloaded || !this.monitorCanvas || this.zoomFrame !== null) return;
		const ownerWindow = this.monitorCanvas.wrapperEl?.ownerDocument?.defaultView || window;
		this.frameWindow = ownerWindow;
		this.zoomFrame = ownerWindow.requestAnimationFrame(() => {
			this.zoomFrame = null;
			this.frameWindow = null;
			if (!this.unloaded) this.readZoom();
		});
	}

	private readZoom() {
		const canvas = this.activeCanvasView?.canvas;
		if (!canvas || canvas !== this.monitorCanvas) return;
		const zoom = canvas.zoom;
		if (typeof zoom !== 'number' || !Number.isFinite(zoom)) return;
		this.lastKnownZoom = zoom;
		this.updateStatusBar(zoom);
	}

	private observeCanvasMethod(canvas: any, name: string): boolean {
		const original = canvas[name];
		if (typeof original !== 'function') return false;
		const descriptor = Object.getOwnPropertyDescriptor(canvas, name);
		const plugin = this;
		let active = true;
		const wrapper = function(this: any, ...args: any[]) {
			const result = original.apply(this, args);
			// Notification failures must never change native method behavior.
			if (active) { try { plugin.scheduleZoomUpdate(); } catch (_) {} }
			return result;
		};
		try {
			Object.defineProperty(canvas, name, {
				configurable: true, writable: true, enumerable: descriptor?.enumerable ?? false, value: wrapper
			});
		} catch (_) { return false; }
		this.monitorCleanups.push(() => {
			active = false;
			if (canvas[name] !== wrapper) return;
			try {
				if (descriptor) Object.defineProperty(canvas, name, descriptor);
				else delete canvas[name];
			} catch (_) { /* Another plugin may have frozen this instance. */ }
		});
		return true;
	}

	startZoomMonitor() {
		const view = this.activeCanvasView;
		const canvas = view?.canvas;
		if (!canvas || this.monitorCanvas === canvas || this.unloaded) return;
		this.monitorCanvas = canvas;
		const root = canvas.wrapperEl as HTMLElement | undefined;
		const win = root?.ownerDocument.defaultView;
		if (root && win) {
			const doc = root.ownerDocument;
			const pane = view.containerEl as HTMLElement | undefined;
			const onKey = (event: KeyboardEvent) => {
				const target = ((event as KeyboardEvent & {targetNode?: EventTarget}).targetNode || event.target) as Element | null;
				if (event.defaultPrevented || event.key?.toLowerCase() !== 'a' || event.shiftKey || event.altKey
					|| (Platform.isMacOS ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
					|| !target || typeof target.closest !== 'function'
					|| this.app.workspace.activeLeaf?.view !== view
					|| target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .cm-editor')
					|| doc.querySelector('.modal-container')) return false;
				const focused = doc.activeElement;
				const hasDocumentFocus = (target === doc.body || target === doc.documentElement)
					&& (!focused || focused === doc.body || focused === doc.documentElement);
				if (!hasDocumentFocus && !root.contains(target) && !pane?.contains(target)) return false;
				if (!this.selectGroupContents(false)) return false;
				event.preventDefault(); event.stopImmediatePropagation();
				return true;
			};
			// Obsidian's window capture handler dispatches its Canvas binding before plugin listeners run.
			const keys = view.scope?.keys as Array<KeymapEventHandler & { func: KeymapEventListener }> | undefined;
			const modifier = Platform.isMacOS ? 'Meta' : 'Ctrl';
			const binding = Array.isArray(keys) ? keys.find(key => key.key === 'A' && key.modifiers === modifier) : undefined;
			if (binding && typeof binding.func === 'function' && Object.getOwnPropertyDescriptor(binding, 'func')?.writable) {
				const nativeHandler = binding.func;
				let active = true;
				const wrapped: KeymapEventListener = (event, context) => {
					if (active && onKey(event)) return false;
					return nativeHandler.call(binding, event, context);
				};
				binding.func = wrapped;
				this.monitorCleanups.push(() => {
					active = false;
					if (binding.func === wrapped) binding.func = nativeHandler;
				});
			} else {
				win.addEventListener('keydown', onKey, true);
				this.monitorCleanups.push(() => win.removeEventListener('keydown', onKey, true));
			}
		}
		const hasViewportHook = this.observeCanvasMethod(canvas, 'markViewportChanged');
		this.observeCanvasMethod(canvas, 'setViewport');
		if (hasViewportHook) return;

		// Compatibility fallback: observe only this Canvas's viewport and inputs.
		const fallbackRoot: HTMLElement | undefined = canvas.wrapperEl || this.activeCanvasView?.containerEl;
		if (!fallbackRoot) return;
		const notify = () => this.scheduleZoomUpdate();
		for (const event of ['wheel', 'pointermove', 'pointerup', 'keydown', 'keyup', 'touchmove']) {
			fallbackRoot.addEventListener(event, notify, { capture: true, passive: true });
			this.monitorCleanups.push(() => fallbackRoot.removeEventListener(event, notify, true));
		}
		const ownerWindow = fallbackRoot.ownerDocument.defaultView as Window & typeof globalThis;
		const observer = new ownerWindow.MutationObserver(records => {
			if (records.some(record => record.type === 'childList' || record.target === canvas.canvasEl
				|| record.target === fallbackRoot || (record.target as Element).matches?.('.canvas'))) notify();
		});
		observer.observe(fallbackRoot, { subtree: true, attributes: true, attributeFilter: ['style'], childList: true });
		this.monitorCleanups.push(() => observer.disconnect());
	}

	stopZoomMonitor() {
		this.nativeMarqueeScrollController?.dispose();
		this.nativeMarqueeScrollController = null;
		this.selectionController?.dispose();
		this.selectionController = null;
		this.waitingForCanvas?.disconnect();
		this.waitingForCanvas = null;
		if (this.zoomFrame !== null) this.frameWindow?.cancelAnimationFrame(this.zoomFrame);
		this.zoomFrame = null;
		this.frameWindow = null;
		if (this.defaultZoomTimer !== null) clearTimeout(this.defaultZoomTimer);
		this.defaultZoomTimer = null;
		for (const cleanup of this.monitorCleanups.splice(0)) cleanup();
		this.monitorCanvas = null;
	}

	updateStatusBar(zoomLevel: number) {
		const percentage = Math.round(Math.pow(2, zoomLevel) * 100);
		if (percentage === this.lastPercentage) return;
		this.lastPercentage = percentage;
		this.statusBarItemEl.setText(`${percentage}%`);
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class CanvasZoomSettingTab extends PluginSettingTab {
	plugin: CanvasZoomController;

	constructor(app: App, plugin: CanvasZoomController) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const {containerEl} = this;
		containerEl.empty();

		containerEl.createEl('h2', {text: 'Canvas Zoom Controller Settings'});
		containerEl.createEl('p', {text: 'While holding a plain canvas selection drag, scroll the mouse wheel or trackpad to pan and extend the selection.'});
		containerEl.createEl('p', {text: 'Hold Shift and drag on empty canvas space to add fully enclosed nodes to your selection. Drag near an edge to pan, or release, pan normally, and repeat. Press Escape to cancel a selection drag.'});

		new Setting(containerEl)
			.setName('Zoom out around cursor')
			.setDesc('Keep the point under your cursor in place when scrolling to zoom out on a canvas.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.zoomOutAroundCursor)
				.onChange(async (value) => {
					this.plugin.settings.zoomOutAroundCursor = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Default Zoom Percentage')
			.setDesc('The default zoom level (e.g. 100 for 100%) when opening a canvas or clicking the reset button in the status bar.')
			.addText(text => text
				.setPlaceholder('100')
				.setValue(Math.round(Math.pow(2, this.plugin.settings.defaultZoom) * 100).toString())
				.onChange(async (value) => {
					const parsed = parseFloat(value);
					if (!isNaN(parsed) && parsed > 0) {
						// Convert percentage back to internal base-2 log zoom level
						this.plugin.settings.defaultZoom = Math.log2(parsed / 100.0);
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName('Enforce on Open')
			.setDesc('If enabled, opening ANY canvas will override its saved zoom level and set it to your default.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enforceOnOpen)
				.onChange(async (value) => {
					this.plugin.settings.enforceOnOpen = value;
					await this.plugin.saveSettings();
				}));
	}
}
