/** Remove old plugin sheets and dispose only the sheet owned by this instance. */
function registerTagStudioStyles(plugin) {
    for (const stale of document.querySelectorAll("#tagstudio-draggable-styles")) stale.remove();
    const styleEl = document.createElement("style");
    styleEl.id = "tagstudio-draggable-styles";
    styleEl.innerHTML = `
      .tagstudio-draggable-widget {
        border: 1px solid var(--background-modifier-border);
        border-radius: 8px;
        padding: 12px;
        margin-bottom: 16px;
        background-color: var(--background-primary);
        position: relative;
        height: auto !important;
        max-height: none !important;
        overflow: visible;
        transition: none !important;
      }
      .tagstudio-widget-header {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 20px;
        margin-bottom: 8px;
      }
      .tagstudio-drag-handle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        flex: 0 0 auto;
        cursor: grab;
        color: var(--text-muted);
        opacity: 0.65;
      }
      .tagstudio-widget-collapse-toggle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        padding: 0;
        flex: 0 0 auto;
        border: 0;
        border-radius: 3px;
        background: transparent;
        color: var(--text-muted);
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
      }
      .tagstudio-widget-collapse-toggle:hover {
        background: var(--background-modifier-hover);
        color: var(--text-normal);
      }
      .tagstudio-widget-title {
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        color: var(--text-muted);
      }
      .tagstudio-widget-content {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
      }
      .tagstudio-draggable-widget.is-collapsed {
        min-height: 0;
      }
      .tagstudio-draggable-widget.is-collapsed > .tagstudio-widget-header {
        margin-bottom: 0;
      }
      .tagstudio-draggable-widget.is-collapsed > .tagstudio-widget-content {
        max-height: 0 !important;
        min-height: 0 !important;
        overflow: hidden;
      }
      .tagstudio-widget-header--hierarchy {
        width: 100%;
        flex-wrap: wrap;
      }
      .tagstudio-draggable-widget.is-collapsed .tagstudio-hierarchy-mode-toggle {
        display: none !important;
      }
      .tagstudio-resize-handle {
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        height: 6px;
        cursor: ns-resize;
        z-index: 10;
      }
      .tagstudio-resize-handle:hover,
      .tagstudio-resize-handle:active {
        background: var(--interactive-accent);
      }
      .tagstudio-draggable-widget:active {
        cursor: grabbing;
      }
      .tagstudio-draggable-widget.is-dragging {
        opacity: 0.4;
        border-style: dashed;
      }
      .tagstudio-draggable-widget.drag-over {
        border-color: var(--interactive-accent);
        background-color: var(--background-modifier-hover);
      }
      .tagstudio-draggable-widget.drag-over::before {
        content: "";
        position: absolute;
        top: -9px;
        left: 0;
        right: 0;
        height: 2px;
        background: var(--interactive-accent);
        pointer-events: none;
      }
      .tagstudio-draggable-widget.drag-over.drag-after::before {
        top: auto;
        bottom: -9px;
      }
      .tagstudio-hotkey-badge {
        background-color: var(--background-modifier-border);
        color: var(--text-muted);
        font-size: 0.7em;
        padding: 1px 5px;
        border-radius: 4px;
        font-family: var(--font-monospace);
        opacity: 0.8;
      }
      .tagstudio-settings-title {
        color: var(--interactive-accent);
        margin-bottom: 24px;
        font-weight: 800;
        letter-spacing: -0.01em;
      }
      .tagstudio-settings-about {
        margin-top: 40px;
        padding-top: 16px;
        border-top: 1px solid var(--background-modifier-border);
        color: var(--text-muted);
        font-size: 0.85em;
        font-style: italic;
      }
      .tagstudio-autocomplete-menu {
        position: absolute;
        z-index: 1000;
        background: var(--background-primary);
        border: 1px solid var(--background-modifier-border);
        border-radius: 6px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        max-height: 300px;
        overflow-y: auto;
        min-width: 180px;
        margin-top: 4px;
      }
      .tagstudio-autocomplete-item {
        padding: 6px 10px;
        cursor: pointer;
        font-size: 0.9em;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .tagstudio-autocomplete-item.is-active {
        background-color: var(--background-modifier-hover);
        color: var(--text-normal);
      }
    `;
    document.head.appendChild(styleEl);
    plugin.register(() => styleEl.remove());
}

module.exports = { registerTagStudioStyles };
