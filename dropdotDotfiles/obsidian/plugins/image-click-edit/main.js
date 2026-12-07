const { Plugin, MarkdownView } = require('obsidian');

module.exports = class ImageClickEditPlugin extends Plugin {
  async onload() {
    console.log('Loading Image Click Edit Plugin');

    const isImageTarget = (target) => {
      const img = target.tagName === 'IMG' ? target : target.querySelector?.('img');
      const embed = target?.closest?.('.internal-embed.image-embed, .image-embed, .cm-widgetBuffer');
      if (img || embed || target?.classList?.contains('cm-widgetBuffer')) return true;

      // Check CodeMirror 6 state selection
      const cmEditor = target?.closest?.('.cm-editor');
      if (cmEditor && cmEditor.cmView && cmEditor.cmView.view) {
        const view = cmEditor.cmView.view;
        const state = view.state;
        if (state && state.selection && state.selection.main) {
          const mainSel = state.selection.main;
          if (!mainSel.empty) {
            const selectedText = state.sliceDoc(mainSel.from, mainSel.to);
            if (selectedText.includes('![[') || selectedText.includes('![')) {
              return true;
            }
          }
        }
      }

      // Check if it's text selection of an image markdown
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
        const text = selection.toString();
        if (text.includes('![[') || text.includes('![')) {
          // Verify if the target is within the selection
          if (selection.containsNode(target, true)) {
            return true;
          }
        }
      }
      return false;
    };

    const handleImageClick = (evt) => {
      if (!isImageTarget(evt.target)) return;

      // We allow mousedown/pointerdown to bubble so Obsidian Canvas can drag the node,
      // relying on the dragstart listener to prevent image duplication.

      // Ensure we are in a markdown view and in Live Preview
      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!activeView || activeView.getMode() !== 'source') return;

      // Check if the click is inside the editor content
      const cmContent = activeView.contentEl.querySelector('.cm-content');
      if (!cmContent || !cmContent.contains(evt.target)) return;

      const editor = activeView.editor;
      const cm = editor.cm;
      
      if (cm && typeof cm.posAtDOM === 'function') {
        try {
          const pos = cm.posAtDOM(evt.target);
          if (pos !== undefined) {
            // Stop Obsidian from doing its own thing
            if (evt.type === 'mousedown') {
              evt.preventDefault();
              evt.stopPropagation();
            }

            // Move cursor and select
            const offset = pos;
            const line = editor.getLine(editor.offsetToPos(offset).line);
            
            // Search around the offset for the link markers
            const cursorOffsetInLine = editor.offsetToPos(offset).ch;
            
            let startCh = -1;
            let endCh = -1;

            // Search backwards for ![[ or ![
            const textBefore = line.substring(0, cursorOffsetInLine + 5); // Add a bit of buffer
            const wikiStart = textBefore.lastIndexOf('![[');
            const mdStart = textBefore.lastIndexOf('![');
            startCh = Math.max(wikiStart, mdStart);

            if (startCh !== -1) {
              const textAfter = line.substring(startCh);
              const wikiEnd = textAfter.indexOf(']]');
              const mdEnd = textAfter.indexOf(')');
              
              if (wikiStart >= mdStart && wikiEnd !== -1) {
                endCh = startCh + wikiEnd + 2;
              } else if (mdEnd !== -1) {
                endCh = startCh + mdEnd + 1;
              }
            }

            if (startCh !== -1 && endCh !== -1) {
              const lineNum = editor.offsetToPos(offset).line;
              editor.setSelection(
                { line: lineNum, ch: startCh },
                { line: lineNum, ch: endCh }
              );
              // Focus the editor to ensure selection is visible
              editor.focus();
            } else {
              // Fallback: just move cursor
              editor.setCursor(editor.offsetToPos(offset));
              editor.focus();
            }
          }
        } catch (e) {
          // console.error('Image Click Edit: Error', e);
        }
      }
    };

    // Register both mousedown and pointerdown to catch Obsidian's internal canvas events
    this.registerDomEvent(document, 'mousedown', handleImageClick, true);
    this.registerDomEvent(document, 'pointerdown', handleImageClick, true);

    this.registerDomEvent(document, 'dragstart', (evt) => {
      if (!isImageTarget(evt.target)) return;

      const canvasNode = evt.target?.closest?.('.canvas-node');
      if (canvasNode) {
        evt.stopPropagation();
        evt.preventDefault();
      }
    }, true);

  }

  onunload() {
    console.log('Unloading Image Click Edit Plugin');
  }
};
