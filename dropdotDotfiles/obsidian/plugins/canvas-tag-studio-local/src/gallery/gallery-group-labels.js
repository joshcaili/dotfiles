const GROUP_LABEL_HOVER_AREA_DEFAULTS = Object.freeze({ width: 240, height: 96 });
const GROUP_LABEL_HOVER_AREA_MIN = 24;
const GROUP_LABEL_HOVER_AREA_MAX = 4096;

function normalizeGroupLabelHoverAreaDimension(value, fallback) {
  if (value == null || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(
    GROUP_LABEL_HOVER_AREA_MIN,
    Math.min(GROUP_LABEL_HOVER_AREA_MAX, Math.round(parsed))
  );
}

function resolveGroupLabelHoverArea(settings = {}) {
  return {
    width: normalizeGroupLabelHoverAreaDimension(
      settings.groupLabelHoverAreaWidth,
      GROUP_LABEL_HOVER_AREA_DEFAULTS.width
    ),
    height: normalizeGroupLabelHoverAreaDimension(
      settings.groupLabelHoverAreaHeight,
      GROUP_LABEL_HOVER_AREA_DEFAULTS.height
    )
  };
}

function normalizeCanvasGroupLabel(value) {
  return typeof value === "string" ? value.trim() : "";
}

function intersectRects(a, b) {
  const rect = {
    left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom)
  };
  return rect.right > rect.left && rect.bottom > rect.top ? rect : null;
}

// One gallery-level controller lets a single pointer hide multiple labels,
// including cards across gaps. All geometry stays in viewport CSS pixels.
function bindGalleryGroupLabelHover(root, getSize) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  let pointer = null;
  let frame = null;
  let destroyed = false;
  let hovered = new Set();

  const update = () => {
    frame = null;
    const next = new Set();
    let viewport = intersectRects(root.getBoundingClientRect(), {
      left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight
    });
    // Account for the scrolling pane and any other clipping ancestors.
    for (let el = root.parentElement; viewport && el; el = el.parentElement) {
      const style = win.getComputedStyle(el);
      if (/(auto|scroll|hidden|clip)/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) {
        viewport = intersectRects(viewport, el.getBoundingClientRect());
      }
    }
    if (pointer && viewport && pointer.x >= viewport.left && pointer.x < viewport.right
        && pointer.y >= viewport.top && pointer.y < viewport.bottom) {
      const size = getSize();
      const region = intersectRects(viewport, {
        left: pointer.x - size.width / 2, right: pointer.x + size.width / 2,
        top: pointer.y - size.height / 2, bottom: pointer.y + size.height / 2
      });
      if (region) {
        for (const overlay of root.querySelectorAll(".tagstudio-group-label-overlay")) {
          const body = overlay.parentElement;
          if (intersectRects(region, body.getBoundingClientRect())) next.add(body);
        }
      }
    }
    for (const body of hovered) if (!next.has(body)) body.classList.remove("is-group-label-hovered");
    for (const body of next) if (!hovered.has(body)) body.classList.add("is-group-label-hovered");
    hovered = next;
  };
  const refresh = () => {
    if (!destroyed && frame === null) frame = win.requestAnimationFrame(update);
  };
  const move = (event) => {
    if (event.pointerType === "touch") return;
    pointer = { x: event.clientX, y: event.clientY };
    refresh();
  };
  const leave = () => { pointer = null; refresh(); };
  // Capture so nested Markdown and the selection handlers cannot swallow moves.
  root.addEventListener("pointermove", move, true);
  root.addEventListener("pointerenter", move);
  root.addEventListener("pointerleave", leave);
  root.addEventListener("pointercancel", leave);
  doc.addEventListener("scroll", refresh, true);
  win.addEventListener("resize", refresh);
  win.addEventListener("blur", leave);
  const mutations = new win.MutationObserver(refresh);
  mutations.observe(root, { childList: true, subtree: true });
  const resize = win.ResizeObserver ? new win.ResizeObserver(refresh) : null;
  resize?.observe(root);

  return {
    refresh,
    destroy() {
      destroyed = true;
      if (frame !== null) win.cancelAnimationFrame(frame);
      root.removeEventListener("pointermove", move, true);
      root.removeEventListener("pointerenter", move);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointercancel", leave);
      doc.removeEventListener("scroll", refresh, true);
      win.removeEventListener("resize", refresh);
      win.removeEventListener("blur", leave);
      mutations.disconnect();
      resize?.disconnect();
      for (const body of hovered) body.classList.remove("is-group-label-hovered");
      hovered.clear();
    }
  };
}

module.exports = {
  GROUP_LABEL_HOVER_AREA_DEFAULTS,
  GROUP_LABEL_HOVER_AREA_MIN,
  GROUP_LABEL_HOVER_AREA_MAX,
  normalizeGroupLabelHoverAreaDimension,
  resolveGroupLabelHoverArea,
  normalizeCanvasGroupLabel,
  intersectRects,
  bindGalleryGroupLabelHover
};
