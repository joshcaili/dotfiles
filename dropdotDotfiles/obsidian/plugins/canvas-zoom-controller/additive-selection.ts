import { Bounds, Point, edgeVelocity, enclosesNode, selectionBounds } from './selection-geometry';

interface Viewport {
	bounds: Bounds;
	rect: DOMRect;
	xScale: number;
	yScale: number;
}

interface Gesture {
	pointerId: number;
	down: PointerEvent;
	target: Element;
	start: Point;
	client: Point;
	dragging: boolean;
	lastTime: number | null;
}

/** One controller per active native Canvas. Selection previews never edit its data. */
export class AdditiveSelectionController {
	private readonly win: Window;
	private readonly cleanups: Array<() => void> = [];
	private gesture: Gesture | null = null;
	private frame: number | null = null;
	private overlay: HTMLElement | null = null;
	private marquee: HTMLElement | null = null;
	private previews = new Set<HTMLElement>();
	private spaceDown = false;
	private replaying = false;
	private suppressClick = false;
	private suppressMouseUp = false;
	private clickTimer: number | null = null;
	private cancelledPointer: number | null = null;
	private readonly path: string | undefined;

	constructor(private canvas: any, private root: HTMLElement) {
		this.win = root.ownerDocument.defaultView!;
		this.path = canvas.view?.file?.path;
		// Capture at the owner window before native wrapper handlers start a drag.
		this.listen('pointerdown', event => this.pointerDown(event as PointerEvent));
		this.listen('pointermove', event => this.pointerMove(event as PointerEvent));
		this.listen('pointerup', event => this.pointerUp(event as PointerEvent));
		this.listen('pointercancel', event => {
			if ((event as PointerEvent).pointerId === this.gesture?.pointerId) this.cancel();
		});
		this.listen('lostpointercapture', event => {
			if ((event as PointerEvent).pointerId === this.gesture?.pointerId) this.cancel();
		});
		for (const name of ['mousedown', 'mousemove', 'mouseup', 'click']) {
			this.listen(name, event => {
				if (this.replaying) return;
				if (this.gesture || (name === 'mouseup' && this.suppressMouseUp)
					|| (name === 'click' && this.suppressClick)) this.consume(event);
			});
		}
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (key.code === 'Space') this.spaceDown = true;
			if (key.key === 'Escape' && this.gesture) { this.consume(event); this.cancel(); }
		});
		this.listen('keyup', event => { if ((event as KeyboardEvent).code === 'Space') this.spaceDown = false; });
		this.listen('blur', event => {
			// Element focus changes also dispatch blur; only window blur cancels.
			if (event.target === this.win) { this.spaceDown = false; this.cancel(); }
		});
	}

	private listen(name: string, handler: EventListener) {
		this.win.addEventListener(name, handler, true);
		this.cleanups.push(() => this.win.removeEventListener(name, handler, true));
	}

	private consume(event: Event) {
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	private viewport(): Viewport | null {
		const rect = this.root.getBoundingClientRect();
		const bounds: Bounds | undefined = this.canvas.getViewportBBox?.();
		if (!bounds || rect.width <= 0 || rect.height <= 0
			|| ![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(Number.isFinite)
			|| bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY) return null;
		return { bounds, rect, xScale: rect.width / (bounds.maxX - bounds.minX),
			yScale: rect.height / (bounds.maxY - bounds.minY) };
	}

	private point(client: Point, viewport: Viewport): Point {
		return { x: viewport.bounds.minX + (client.x - viewport.rect.left) / viewport.xScale,
			y: viewport.bounds.minY + (client.y - viewport.rect.top) / viewport.yScale };
	}

	private pointerDown(event: PointerEvent) {
		if (this.replaying) return;
		this.cancelledPointer = null;
		this.clearClickGuard();
		if (this.gesture) { this.cancel(); return; }
		if (event.defaultPrevented || event.button !== 0 || !event.isPrimary
			|| event.pointerType !== 'mouse' || !event.shiftKey || event.metaKey || event.ctrlKey
			|| event.altKey || this.spaceDown) return;
		const target = event.target as Element | null;
		if (!target || !this.root.contains(target)) return;
		// A whitelist prevents drags on cards, edges, editors, menus and toolbars.
		if (target !== this.root && target !== this.canvas.canvasEl
			&& !target.matches('.canvas-background, .canvas-edges')) return;
		if (typeof this.canvas.select !== 'function' || !this.canvas.nodes?.values) return;
		const viewport = this.viewport();
		if (!viewport) return;
		const client = { x: event.clientX, y: event.clientY };
		this.gesture = { pointerId: event.pointerId, down: event, target,
			start: this.point(client, viewport), client, dragging: false, lastTime: null };
		// Defer default prevention until the threshold, allowing a native click.
		event.stopImmediatePropagation();
	}

	private pointerMove(event: PointerEvent) {
		if (event.pointerId === this.cancelledPointer) { this.consume(event); return; }
		const gesture = this.gesture;
		if (!gesture || event.pointerId !== gesture.pointerId) return;
		if (!(event.buttons & 1)) { this.cancel(); return; }
		gesture.client = { x: event.clientX, y: event.clientY };
		if (!gesture.dragging && Math.hypot(event.clientX - gesture.down.clientX,
			event.clientY - gesture.down.clientY) >= 4) {
			gesture.dragging = true;
			try { this.root.setPointerCapture(gesture.pointerId); } catch (_) { /* Window listeners still track the drag. */ }
			this.createOverlay();
			this.tick();
		}
		this.consume(event);
	}

	private createOverlay() {
		this.overlay = this.root.ownerDocument.createElement('div');
		this.overlay.className = 'canvas-additive-selection-overlay';
		this.overlay.setAttribute('aria-hidden', 'true');
		this.marquee = this.overlay.appendChild(this.root.ownerDocument.createElement('div'));
		this.marquee.className = 'canvas-additive-selection-marquee';
		this.root.appendChild(this.overlay);
	}

	private tick() {
		if (this.frame !== null || !this.gesture?.dragging) return;
		this.frame = this.win.requestAnimationFrame(time => {
			this.frame = null;
			const gesture = this.gesture;
			if (!gesture?.dragging) return;
			if (!this.isCurrentCanvas()) {
				this.cancel(); return;
			}
			let viewport = this.viewport();
			if (!viewport) { this.cancel(); return; }
			const elapsed = gesture.lastTime === null ? 0 : Math.min(50, Math.max(0, time - gesture.lastTime)) / 1000;
			gesture.lastTime = time;
			const dx = edgeVelocity(gesture.client.x - viewport.rect.left, viewport.rect.width) * elapsed / viewport.xScale;
			const dy = edgeVelocity(gesture.client.y - viewport.rect.top, viewport.rect.height) * elapsed / viewport.yScale;
			if ((dx || dy) && typeof this.canvas.setViewport === 'function'
				&& [this.canvas.x, this.canvas.y, this.canvas.zoom].every(Number.isFinite)) {
				this.canvas.setViewport(this.canvas.x + dx, this.canvas.y + dy, this.canvas.zoom);
				viewport = this.viewport();
			}
			if (!viewport) { this.cancel(); return; }
			this.draw(viewport);
			this.tick();
		});
	}

	private matches(viewport: Viewport): any[] {
		const gesture = this.gesture!;
		const bounds = selectionBounds(gesture.start, this.point(gesture.client, viewport));
		return [...this.canvas.nodes.values()].filter(node => {
			const data = node.getData?.();
			return data && enclosesNode(bounds, data);
		});
	}

	private draw(viewport: Viewport) {
		const bounds = selectionBounds(this.gesture!.start, this.point(this.gesture!.client, viewport));
		if (this.marquee) Object.assign(this.marquee.style, {
			left: `${(bounds.minX - viewport.bounds.minX) * viewport.xScale}px`,
			top: `${(bounds.minY - viewport.bounds.minY) * viewport.yScale}px`,
			width: `${(bounds.maxX - bounds.minX) * viewport.xScale}px`,
			height: `${(bounds.maxY - bounds.minY) * viewport.yScale}px`
		});
		const next = new Set<HTMLElement>();
		for (const node of this.matches(viewport)) {
			if (node.nodeEl && this.root.contains(node.nodeEl)) next.add(node.nodeEl);
		}
		for (const el of this.previews) if (!next.has(el)) el.classList.remove('canvas-additive-selection-preview');
		for (const el of next) if (!this.previews.has(el)) el.classList.add('canvas-additive-selection-preview');
		this.previews = next;
	}

	private pointerUp(event: PointerEvent) {
		if (this.replaying) return;
		if (event.pointerId === this.cancelledPointer) {
			this.cancelledPointer = null;
			this.consume(event);
			this.guardClick(true);
			return;
		}
		const gesture = this.gesture;
		if (!gesture || event.pointerId !== gesture.pointerId) return;
		if (!this.isCurrentCanvas()) { this.cancel(); this.pointerUp(event); return; }
		gesture.client = { x: event.clientX, y: event.clientY };
		const viewport = this.viewport();
		const matches = gesture.dragging && viewport ? this.matches(viewport) : [];
		this.consume(event);
		this.finish();
		this.guardClick(gesture.dragging);
		if (!gesture.dragging) {
			// Native Canvas never saw the intercepted down. Replay the click's
			// down/up sequence, then allow the browser's actual click through.
			this.replayClick(gesture, event);
			return;
		}
		for (const node of matches) {
			if (this.canvas.nodes.get(node.id) === node && !this.canvas.selection?.has(node)) this.canvas.select(node);
		}
	}

	private replayClick(gesture: Gesture, up: PointerEvent) {
		const owner = this.win as Window & typeof globalThis;
		this.replaying = true;
		try {
			for (const [event, down] of [[gesture.down, true], [up, false]] as const) {
				const init = { bubbles: true, cancelable: true, view: owner, clientX: event.clientX,
					clientY: event.clientY, button: event.button, buttons: down ? 1 : 0,
					shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey };
				const accepted = gesture.target.dispatchEvent(new owner.PointerEvent(down ? 'pointerdown' : 'pointerup', {
					...init, pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: true
				}));
				if (accepted) gesture.target.dispatchEvent(new owner.MouseEvent(down ? 'mousedown' : 'mouseup', init));
			}
		} finally { this.replaying = false; }
	}

	private guardClick(suppress: boolean) {
		this.clearClickGuard();
		this.suppressMouseUp = true;
		this.suppressClick = suppress;
		this.clickTimer = this.win.setTimeout(() => this.clearClickGuard(), 0);
	}

	private clearClickGuard() {
		if (this.clickTimer !== null) this.win.clearTimeout(this.clickTimer);
		this.clickTimer = null;
		this.suppressClick = this.suppressMouseUp = false;
	}

	private finish() {
		const gesture = this.gesture;
		this.gesture = null;
		if (this.frame !== null) this.win.cancelAnimationFrame(this.frame);
		this.frame = null;
		this.overlay?.remove();
		this.overlay = this.marquee = null;
		for (const el of this.previews) el.classList.remove('canvas-additive-selection-preview');
		this.previews.clear();
		if (gesture && this.root.hasPointerCapture?.(gesture.pointerId)) this.root.releasePointerCapture(gesture.pointerId);
	}

	private cancel() {
		if (!this.gesture) return;
		this.cancelledPointer = this.gesture.pointerId;
		this.finish();
		this.guardClick(true);
	}

	private isCurrentCanvas() {
		return this.root.isConnected && (!this.canvas.view?.canvas || this.canvas.view.canvas === this.canvas)
			&& this.canvas.view?.file?.path === this.path;
	}

	dispose() {
		this.finish();
		this.clearClickGuard();
		for (const cleanup of this.cleanups.splice(0)) cleanup();
	}
}
