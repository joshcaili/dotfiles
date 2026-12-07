const controllers = new WeakMap();
const DRAG_TYPE = "application/x-tagstudio-sidebar-widget";

/** One delegated controller per widget root. Reordering must not remount its
 * graphs/editors, and drag feedback must not change their measured sizes. */
function installSidebarWidgetDrag(container, { getOrder, setOrder, restoreOrder, onError }) {
  if (controllers.has(container)) return;
  const win = container.ownerDocument.defaultView;
  const state = { dragged: null, target: null, after: false, pending: null, frame: null, saving: false };
  controllers.set(container, state);
  const widgets = () => [...container.children].filter(child => child.matches(".tagstudio-draggable-widget[data-widget-id]"));
  const widgetAt = event => {
    const section = event.target?.closest?.(".tagstudio-draggable-widget");
    return section?.parentElement === container ? section : null;
  };
  const clearIndicator = () => {
    state.target?.classList.remove("drag-over", "drag-after");
    state.target = null;
  };
  const clear = () => {
    if (state.frame !== null) win.cancelAnimationFrame(state.frame);
    state.frame = null;
    state.pending = null;
    state.dragged?.classList.remove("is-dragging");
    state.dragged = null;
    clearIndicator();
  };
  const destination = event => {
    const target = widgetAt(event) || (event.target === container ? widgets().at(-1) : null);
    if (!target || target === state.dragged) return null;
    const rect = target.getBoundingClientRect();
    return { target, after: event.clientY >= rect.top + rect.height / 2 };
  };
  container.addEventListener("dragstart", event => {
    const handle = event.target?.closest?.(".tagstudio-drag-handle");
    const section = widgetAt(event);
    if (!handle || !section) return;
    if (state.saving) { event.preventDefault(); return; }
    clear();
    state.dragged = section;
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_TYPE, section.dataset.widgetId);
    event.dataTransfer.setDragImage?.(section, 0, 0);
    section.classList.add("is-dragging");
  });
  container.addEventListener("dragover", event => {
    if (!state.dragged || state.dragged.parentElement !== container || !container.isConnected) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    state.pending = { target: event.target, clientY: event.clientY };
    if (state.frame !== null) return;
    state.frame = win.requestAnimationFrame(() => {
      state.frame = null;
      const next = container.isConnected && state.pending ? destination(state.pending) : null;
      state.pending = null;
      if (next?.target === state.target && next.after === state.after) return;
      clearIndicator();
      if (next) {
        state.target = next.target;
        state.after = next.after;
        next.target.classList.add("drag-over");
        next.target.classList.toggle("drag-after", next.after);
      }
    });
  });
  container.addEventListener("dragleave", event => {
    if (event.relatedTarget && container.contains(event.relatedTarget)) return;
    if (state.frame !== null) win.cancelAnimationFrame(state.frame);
    state.frame = null;
    state.pending = null;
    clearIndicator();
  });
  container.addEventListener("dragend", clear);
  container.addEventListener("drop", async event => {
    const dragged = state.dragged;
    if (!dragged || dragged.parentElement !== container || !container.isConnected) { clear(); return; }
    event.preventDefault();
    event.stopPropagation();
    const next = destination(event);
    const validPayload = event.dataTransfer?.getData(DRAG_TYPE) === dragged.dataset.widgetId;
    clear();
    if (!next || !validPayload) return;
    const previousOrder = getOrder().slice();
    const draggedId = dragged.dataset.widgetId, targetId = next.target.dataset.widgetId;
    if (!previousOrder.includes(draggedId) || !previousOrder.includes(targetId)) return;
    const order = previousOrder.filter(id => id !== draggedId);
    order.splice(order.indexOf(targetId) + Number(next.after), 0, draggedId);
    if (order.every((id, index) => id === previousOrder[index])) return;
    const move = ids => {
      const current = widgets();
      const reference = ids.slice(ids.indexOf(draggedId) + 1)
        .map(id => current.find(section => section.dataset.widgetId === id)).find(Boolean) || null;
      // moveBefore preserves iframe/media state on supporting Chromium builds.
      if (typeof container.moveBefore === "function") container.moveBefore(dragged, reference);
      else container.insertBefore(dragged, reference);
    };
    state.saving = true;
    try {
      move(order);
      await setOrder(order);
    } catch (error) {
      restoreOrder(previousOrder);
      if (dragged.parentElement === container) move(previousOrder);
      onError(error);
    } finally { state.saving = false; }
  });
}

module.exports = { installSidebarWidgetDrag };
