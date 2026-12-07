export interface Point { x: number; y: number; }
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number; }

export function selectionBounds(start: Point, end: Point): Bounds {
	return { minX: Math.min(start.x, end.x), minY: Math.min(start.y, end.y),
		maxX: Math.max(start.x, end.x), maxY: Math.max(start.y, end.y) };
}

export function enclosesNode(bounds: Bounds, data: { x: number; y: number; width: number; height: number }): boolean {
	return [data.x, data.y, data.width, data.height].every(Number.isFinite)
		&& data.width >= 0 && data.height >= 0
		&& data.x >= bounds.minX && data.y >= bounds.minY
		&& data.x + data.width <= bounds.maxX && data.y + data.height <= bounds.maxY;
}

/** Screen pixels per second; clamped outside the viewport as well. */
export function edgeVelocity(position: number, size: number): number {
	const band = Math.min(40, size / 2);
	if (band <= 0) return 0;
	if (position < band) return -600 * Math.min(1, (band - position) / band);
	if (position > size - band) return 600 * Math.min(1, (position - size + band) / band);
	return 0;
}
