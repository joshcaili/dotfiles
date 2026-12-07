type ZoomAnchor = { x: number; y: number };

export interface CanvasWheelZoom {
	wrapperEl?: HTMLElement;
	zoomBy?: (delta: number, anchor?: ZoomAnchor, ...extra: unknown[]) => unknown;
	domPosFromEvt?: (event: WheelEvent) => ZoomAnchor | undefined;
}

export function hookWheelZoomOut(canvas: CanvasWheelZoom, enabled: () => boolean): (() => void) | undefined {
	const { wrapperEl: root, zoomBy: original } = canvas;
	if (!root || typeof original !== 'function' || typeof canvas.domPosFromEvt !== 'function') return;
	const descriptor = Object.getOwnPropertyDescriptor(canvas, 'zoomBy');
	let wheel: WheelEvent | undefined;
	const capture = (event: WheelEvent) => { wheel = event; };
	const clear = (event: WheelEvent) => { if (wheel === event) wheel = undefined; };
	const zoomBy: NonNullable<CanvasWheelZoom['zoomBy']> = function (this: CanvasWheelZoom, ...args) {
		const [delta, anchor] = args;
		const event = wheel;
		// Canvas binds its wheel handler at construction. Let it choose the gesture and
		// zoom delta, then supply the missing anchor during that same native dispatch.
		if (this === canvas && event?.currentTarget === root && event.eventPhase !== event.CAPTURING_PHASE
			&& event.defaultPrevented && event.deltaY > 0 && enabled()
			&& Number.isFinite(delta) && delta < 0 && anchor === undefined) {
			let cursor: ZoomAnchor | undefined;
			try { cursor = canvas.domPosFromEvt?.(event); } catch (_) { /* Fall back to native zoom. */ }
			if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) args[1] = cursor;
		}
		return original.apply(this, args);
	};
	try {
		Object.defineProperty(canvas, 'zoomBy', {
			configurable: true, writable: true, enumerable: descriptor?.enumerable ?? false, value: zoomBy
		});
	} catch (_) { return; }
	root.addEventListener('wheel', capture, { capture: true, passive: true });
	root.addEventListener('wheel', clear, { passive: true });
	return () => {
		wheel = undefined;
		root.removeEventListener('wheel', capture, true);
		root.removeEventListener('wheel', clear);
		if (canvas.zoomBy !== zoomBy) return;
		try {
			if (descriptor) Object.defineProperty(canvas, 'zoomBy', descriptor);
			else delete canvas.zoomBy;
		} catch (_) { /* Another plugin may have frozen this instance. */ }
	};
}
