const { Plugin, Notice } = require('obsidian');

module.exports = class CanvasEmbedCopyPlugin extends Plugin {
	async onload() {
		this.addCommand({
			id: 'copy-selected-as-embeds',
			name: 'Copy selected nodes as embeds',
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(require('obsidian').ItemView);
				if (view && view.getViewType() === 'canvas') {
					if (!checking) {
						this.copySelectedNodes(view);
					}
					return true;
				}
				return false;
			}
		});

		this.registerDomEvent(document, 'paste', this.handlePaste.bind(this), { capture: true });
	}

	async copySelectedNodes(view) {
		const canvas = view.canvas;
		if (!canvas) {
			new Notice('No canvas found.');
			return;
		}

		const selection = canvas.selection;
		if (!selection || selection.size === 0) {
			new Notice('No nodes selected.');
			return;
		}

		const canvasPath = view.file.path;
		const nodesData = [];

		let minX = Infinity;
		let minY = Infinity;

		const processedIds = new Set();

		for (const item of selection) {
			const id = item.id ?? item.node?.id;
			if (!id || processedIds.has(id)) continue;
			processedIds.add(id);

			const node = item.node ?? item;
			if (typeof node.x !== 'number' || typeof node.y !== 'number') continue;

			if (node.x < minX) minX = node.x;
			if (node.y < minY) minY = node.y;
			
			let embed = '';
			if (node.file) {
				embed = `![[${node.file.path}]]`;
			} else {
				// The user specifically requested block referencing the node id
				embed = `![[${canvasPath}#${id}]]`;
			}

			// Fallback sizes. Text nodes default to 380x90, others 400x300
			let defaultWidth = 400;
			let defaultHeight = 300;
			if (!node.file) {
				defaultWidth = 380;
				defaultHeight = 90;
			}

			nodesData.push({
				embed: embed,
				x: node.x,
				y: node.y,
				width: node.width ?? defaultWidth,
				height: node.height ?? defaultHeight
			});
		}

		if (nodesData.length === 0) {
			new Notice('No valid nodes selected with geometry.');
			return;
		}

		const payloadNodes = nodesData.map(n => ({
			embed: n.embed,
			dx: n.x - minX,
			dy: n.y - minY,
			width: n.width,
			height: n.height
		}));

		const payload = {
			__tsCanvasEmbedClip: 1,
			source: canvasPath,
			nodes: payloadNodes
		};

		try {
			await navigator.clipboard.writeText(JSON.stringify(payload));
			new Notice(`Copied ${payloadNodes.length} nodes as embeds.`);
		} catch (e) {
			console.error(e);
			new Notice('Failed to copy to clipboard.');
		}
	}

	async handlePaste(evt) {
		const view = this.app.workspace.getActiveViewOfType(require('obsidian').ItemView);
		if (!view || view.getViewType() !== 'canvas' || !view.canvas) {
			return; // Let native paste handle it
		}

		// Let native paste handle if we are editing a text node or some input
		if (document.activeElement && 
			(document.activeElement.tagName === 'TEXTAREA' || 
			 document.activeElement.tagName === 'INPUT' || 
			 document.activeElement.isContentEditable ||
			 document.activeElement.closest('.canvas-node-content.is-editing'))) {
			return;
		}

		const clipboardText = evt.clipboardData?.getData('text/plain');
		if (!clipboardText) return;

		let payload;
		try {
			payload = JSON.parse(clipboardText);
		} catch (e) {
			return;
		}

		if (!payload || payload.__tsCanvasEmbedClip !== 1 || !Array.isArray(payload.nodes) || payload.nodes.length === 0) {
			return;
		}

		evt.preventDefault();
		evt.stopPropagation();

		const canvas = view.canvas;
		
		let originX = 0, originY = 0;
		if (typeof canvas.getViewportBBox === 'function') {
			const bbox = canvas.getViewportBBox();
			originX = bbox.minX + (bbox.maxX - bbox.minX) / 2;
			originY = bbox.minY + (bbox.maxY - bbox.minY) / 2;
		} else {
			originX = -canvas.x + window.innerWidth / 2;
			originY = -canvas.y + window.innerHeight / 2;
		}

		let maxDx = 0, maxDy = 0;
		for (const n of payload.nodes) {
			if (n.dx + n.width > maxDx) maxDx = n.dx + n.width;
			if (n.dy + n.height > maxDy) maxDy = n.dy + n.height;
		}
		
		originX -= maxDx / 2;
		originY -= maxDy / 2;

		if (typeof canvas.createTextNode !== 'function') {
			new Notice('Canvas API missing createTextNode.');
			return;
		}

		const newNodes = [];
		for (const n of payload.nodes) {
			const node = canvas.createTextNode({
				pos: { x: originX + n.dx, y: originY + n.dy },
				size: { width: n.width, height: n.height },
				text: n.embed,
				focus: false
			});
			if (node) {
				if (typeof node.setText === 'function') {
					node.setText(n.embed);
				}
				newNodes.push(node);
			}
		}

		if (typeof canvas.requestSave === 'function') {
			canvas.requestSave();
		}

		if (newNodes.length > 0) {
			if (typeof canvas.deselectAll === 'function') {
				canvas.deselectAll();
			}
			for (const node of newNodes) {
				if (typeof canvas.select === 'function') {
					canvas.select(node);
				}
			}
		}
	}
}
