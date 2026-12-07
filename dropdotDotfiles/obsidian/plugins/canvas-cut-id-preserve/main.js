const { Plugin, Notice } = require('obsidian');

module.exports = class CanvasCutIdPreservePlugin extends Plugin {
	async onload() {
		this.registerDomEvent(document, 'cut', this.handleCut.bind(this), { capture: true });
		this.registerDomEvent(document, 'paste', this.handlePaste.bind(this), { capture: true });
	}

	async handleCut(evt) {
		const view = this.app.workspace.getActiveViewOfType(require('obsidian').ItemView);
		if (!view || view.getViewType() !== 'canvas' || !view.canvas) {
			return;
		}

		// Let native cut handle if we are editing text inside a node
		if (document.activeElement && 
			(document.activeElement.tagName === 'TEXTAREA' || 
			 document.activeElement.tagName === 'INPUT' || 
			 document.activeElement.isContentEditable ||
			 document.activeElement.closest('.canvas-node-content.is-editing'))) {
			return;
		}

		const canvas = view.canvas;
		const selection = canvas.selection;
		if (!selection || selection.size === 0) {
			return;
		}

		evt.preventDefault();
		evt.stopPropagation();

		const nodesToCut = [];
		for (const item of selection) {
			const node = item.node ?? item;
			if (typeof node.getData === 'function') {
				nodesToCut.push(node.getData());
			}
		}

		const payload = {
			__tsCanvasCutIdPreserve: 1,
			nodes: nodesToCut
		};

		try {
			await navigator.clipboard.writeText(JSON.stringify(payload));
			new Notice(`Cut ${nodesToCut.length} nodes (IDs preserved).`);
			
			// Remove nodes from canvas
			for (const item of selection) {
				const node = item.node ?? item;
				if (typeof canvas.removeNode === 'function') {
					canvas.removeNode(node);
				}
			}
			
			if (typeof canvas.requestSave === 'function') {
				canvas.requestSave();
			}
		} catch (e) {
			console.error(e);
			new Notice('Failed to cut nodes to clipboard.');
		}
	}

	async handlePaste(evt) {
		const view = this.app.workspace.getActiveViewOfType(require('obsidian').ItemView);
		if (!view || view.getViewType() !== 'canvas' || !view.canvas) {
			return;
		}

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

		if (!payload || payload.__tsCanvasCutIdPreserve !== 1 || !Array.isArray(payload.nodes) || payload.nodes.length === 0) {
			return;
		}

		evt.preventDefault();
		evt.stopPropagation();

		const canvas = view.canvas;

		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const n of payload.nodes) {
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x + (n.width || 0) > maxX) maxX = n.x + (n.width || 0);
			if (n.y + (n.height || 0) > maxY) maxY = n.y + (n.height || 0);
		}
		
		let originX = 0, originY = 0;
		if (typeof canvas.getViewportBBox === 'function') {
			const bbox = canvas.getViewportBBox();
			originX = bbox.minX + (bbox.maxX - bbox.minX) / 2;
			originY = bbox.minY + (bbox.maxY - bbox.minY) / 2;
		} else {
			originX = -canvas.x + window.innerWidth / 2;
			originY = -canvas.y + window.innerHeight / 2;
		}

		const groupWidth = maxX - minX;
		const groupHeight = maxY - minY;
		
		const shiftX = originX - (minX + groupWidth / 2);
		const shiftY = originY - (minY + groupHeight / 2);

		const newNodes = payload.nodes.map(n => ({
			...n,
			x: n.x + shiftX,
			y: n.y + shiftY
		}));

		if (typeof canvas.importData === 'function') {
			canvas.importData({ nodes: newNodes, edges: [] }, false);
			
			if (typeof canvas.requestSave === 'function') {
				canvas.requestSave();
			}

			if (typeof canvas.select === 'function' && typeof canvas.deselectAll === 'function') {
				canvas.deselectAll();
				setTimeout(() => {
					for (const n of newNodes) {
						if (canvas.nodes.has(n.id)) {
							canvas.select(canvas.nodes.get(n.id));
						}
					}
				}, 50);
			}
		} else {
			new Notice('Canvas API missing importData.');
		}
	}
}
