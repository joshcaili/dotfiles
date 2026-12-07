interface NodeData {
	type: string;
	height: number;
	file?: string;
}

interface CanvasNode {
	id: string;
	isEditing?: boolean;
	nodeEl?: HTMLElement;
	child?: { editMode?: { cm?: { dom?: HTMLElement } } };
	getData(): NodeData;
	setData(data: NodeData): void;
}

export interface CanvasForNodeResizing {
	readonly?: boolean;
	config?: { minContainerDimension?: number };
	nodes?: Map<string, CanvasNode>;
	selection?: Set<{ id: string }>;
	requestPushHistory?: { run?: () => void };
	requestSave(): void;
}

const FIT_BOTTOM_MARGIN = 12;

function measureWithStyles(element: HTMLElement, values: Record<string, string>, measure: () => number): number {
	const { style } = element;
	const previousStyles = Object.keys(values).map(name =>
		[name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const);
	try {
		for (const [name, , priority] of previousStyles) style.setProperty(name, values[name], priority);
		return measure();
	} finally {
		for (const [name, value, priority] of previousStyles) style.setProperty(name, value, priority);
	}
}

function measureFittedHeight(node: CanvasNode): number {
	const card = node.nodeEl;
	// The editor can live in an iframe, so search its own DOM first.
	const content = node.isEditing
		? (node.child?.editMode?.cm?.dom ?? card)?.querySelector<HTMLElement>('.cm-scroller')
		: card?.querySelector<HTMLElement>('.markdown-preview-view.markdown-rendered');
	if (!card?.isConnected || !content?.isConnected) return 0;

	// In the normal layout, the difference between the card and its scrollport
	// includes the borders, padding, and margins supplied by Canvas and the theme.
	const viewportHeight = content.clientHeight;
	const inset = Math.max(0, card.offsetHeight - viewportHeight);
	const scrollHeight = content.scrollHeight;
	const overflowHeight = scrollHeight > viewportHeight ? scrollHeight : 0;
	const intrinsicHeight = measureWithStyles(content, { height: 'min-content' }, () => content.scrollHeight);
	const contentHeight = Math.max(intrinsicHeight, overflowHeight);
	if (contentHeight <= 0) return 0;

	const fittedHeight = contentHeight + inset + FIT_BOTTOM_MARGIN;
	// Canvas can change the preview's spacing in response to its card height.
	// Check the proposed layout before changing the node or its undo history.
	const proposedHeight = `${fittedHeight}px`;
	const remainingOverflow = measureWithStyles(card, { height: proposedHeight, '--canvas-node-height': proposedHeight },
		() => content.scrollHeight - content.clientHeight);
	return remainingOverflow > 0 ? fittedHeight + remainingOverflow + FIT_BOTTOM_MARGIN : fittedHeight;
}

export function resizeSelectedNodesToFit(
	canvas: CanvasForNodeResizing | undefined,
	checking: boolean,
	reportUnmeasured: (count: number) => void
): boolean {
	if (!canvas || canvas.readonly || !canvas.nodes || !canvas.selection || typeof canvas.requestSave !== 'function') return false;

	const minimumHeight = canvas.config?.minContainerDimension ?? 0;
	const changes: Array<{ node: CanvasNode; height: number }> = [];
	let eligible = false;
	let unmeasured = 0;
	for (const selected of canvas.selection) {
		const node = canvas.nodes.get(selected.id);
		if (node !== selected || typeof node.getData !== 'function' || typeof node.setData !== 'function') continue;
		const data = node.getData();
		if (data.type !== 'text' && !(data.type === 'file' && /\.md$/i.test(data.file ?? ''))) continue;
		if (checking) return true;

		eligible = true;
		const fittedHeight = measureFittedHeight(node);
		if (!Number.isFinite(fittedHeight) || fittedHeight <= 0) {
			unmeasured++;
			continue;
		}
		const height = Math.max(fittedHeight, minimumHeight);
		if (height !== data.height) changes.push({ node, height });
	}

	if (changes.length) {
		// Keep any pending edit and the resize in separate undo steps.
		canvas.requestPushHistory?.run?.();
		for (const { node, height } of changes) node.setData({ ...node.getData(), height });
		canvas.requestSave();
		canvas.requestPushHistory?.run?.();
	}
	if (unmeasured) reportUnmeasured(unmeasured);
	return eligible;
}
