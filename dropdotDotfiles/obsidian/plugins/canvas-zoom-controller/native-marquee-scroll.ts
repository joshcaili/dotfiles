interface DragHandlers {
	move?: (event: PointerEvent, ...args: any[]) => any;
	cleanup?: (...args: any[]) => any;
	[key: string]: any;
}

interface MarqueeSession {
	pointerId: number;
	receiver: DragHandlers;
	move: NonNullable<DragHandlers['move']>;
	args: [PointerEvent, ...any[]];
}

/** Match Canvas's normal wheel pan units and sensitivity, without changing zoom. */
export function wheelPanDelta(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey'>, scale: number) {
	if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(event.deltaX) || !Number.isFinite(event.deltaY)) return null;
	const units = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
	let x = event.deltaX * units, y = event.deltaY * units;
	if (event.shiftKey && x === 0) { x = y; y = 0; }
	return { x: x * 0.93 / scale, y: y * 0.93 / scale };
}

/** Let native Canvas own selection; supply wheel pan only while its marquee is active. */
export class NativeMarqueeScrollController {
	private readonly win: Window;
	private readonly path: string | undefined;
	private cleanups: Array<() => void> = [];
	private session: MarqueeSession | null = null;
	private disposed = false;

	constructor(private canvas: any, private root: HTMLElement) {
		this.win = root.ownerDocument.defaultView!;
		this.path = canvas.view?.file?.path;
		if (!this.hookMarquee()) return;
		this.listen('wheel', event => this.onWheel(event as WheelEvent), { capture: true, passive: false });
		for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
			this.listen(name, event => {
				if ((event as PointerEvent).pointerId === this.session?.pointerId) this.session = null;
			});
		}
		this.listen('blur', event => { if (event.target === this.win) this.session = null; });
		this.listen('keydown', event => { if ((event as KeyboardEvent).key === 'Escape') this.session = null; });
	}

	private listen(name: string, handler: EventListener, options: AddEventListenerOptions = { capture: true }) {
		this.win.addEventListener(name, handler, options);
		this.cleanups.push(() => this.win.removeEventListener(name, handler, options));
	}

	private hookMarquee(): boolean {
		const canvas = this.canvas, original = canvas.handleDragToSelect;
		if (typeof original !== 'function' || typeof canvas.panBy !== 'function') return false;
		const descriptor = Object.getOwnPropertyDescriptor(canvas, 'handleDragToSelect');
		const controller = this;
		const wrapper = function(this: any, ...args: any[]) {
			const handlers: DragHandlers | undefined = original.apply(this, args);
			const down: PointerEvent | undefined = args[0];
			if (controller.disposed || this !== canvas || !handlers || typeof handlers.move !== 'function'
				|| !down || down.pointerType !== 'mouse' || !down.isPrimary || down.button !== 0
				|| down.shiftKey || down.ctrlKey || down.metaKey || down.altKey || args[1]
				|| canvas.isHoldingSpace) return handlers;
			const move = handlers.move, cleanup = handlers.cleanup;
			// The host invokes these callbacks normally. Wheel input repeats that
			// same native move callback after panBy has updated the coordinates.
			const wrapped: DragHandlers = {
				...handlers,
				move(this: DragHandlers, event: PointerEvent, ...rest: any[]) {
					if (!controller.disposed && controller.session === session) {
						session.receiver = this;
						session.args = [event, ...rest];
					}
					return move.call(this, event, ...rest);
				},
				cleanup(this: DragHandlers, ...rest: any[]) {
					try { return cleanup?.apply(this, rest); }
					finally { if (controller.session === session) controller.session = null; }
				}
			};
			const session: MarqueeSession = { pointerId: down.pointerId, receiver: wrapped, move, args: [down] };
			controller.session = session;
			return wrapped;
		};
		try {
			Object.defineProperty(canvas, 'handleDragToSelect', {
				configurable: true, writable: true, enumerable: descriptor?.enumerable ?? false, value: wrapper
			});
		} catch (_) { return false; }
		this.cleanups.push(() => {
			if (canvas.handleDragToSelect !== wrapper) return;
			try {
				if (descriptor) Object.defineProperty(canvas, 'handleDragToSelect', descriptor);
				else delete canvas.handleDragToSelect;
			} catch (_) { /* Preserve a later plugin's changes or a frozen instance. */ }
		});
		return true;
	}

	private onWheel(event: WheelEvent) {
		const session = this.session;
		if (!session || this.disposed) return;
		if (!this.root.isConnected || this.canvas.view?.file?.path !== this.path
			|| this.canvas.view?.canvas && this.canvas.view.canvas !== this.canvas || !this.canvas.isDragging) {
			this.session = null;
			return;
		}
		// Ctrl includes trackpad pinch. Keep zoom gestures and input elsewhere native.
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey
			|| !event.target || !this.root.contains(event.target as Node)) return;
		const delta = wheelPanDelta(event, this.canvas.scale);
		if (!delta || (!delta.x && !delta.y)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		this.canvas.panBy(delta.x, delta.y);
		if (this.session === session && !this.disposed) session.move.apply(session.receiver, session.args);
	}

	dispose() {
		this.disposed = true;
		this.session = null;
		for (const cleanup of this.cleanups.splice(0)) cleanup();
	}
}
