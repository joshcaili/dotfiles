function tagStudioSafeMediaSrc(url) {
  if (typeof url !== "string") {
    return null;
  }
  const s = url.trim();
  if (!s || s === "undefined" || s === "null" || s === "about:blank") {
    return null;
  }
  return s;
}
function tagStudioStripUnsafeMediaElements(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") {
    return;
  }
  for (const el of rootEl.querySelectorAll("img, iframe, video, audio, source, embed, object")) {
    const tag = el.tagName;
    const attrSrc =
      el.getAttribute("src") ||
      (tag === "EMBED" || tag === "OBJECT" ? el.getAttribute("data") : null) ||
      "";
    const propSrc = typeof el.src === "string" ? el.src : "";
    const src = tagStudioSafeMediaSrc(attrSrc) || tagStudioSafeMediaSrc(propSrc);
    if (!src) {
      el.remove();
    }
  }
}
function tagStudioScheduleMediaSanitize(rootEl) {
  const run = () => tagStudioStripUnsafeMediaElements(rootEl);
  run();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
  }
  if (typeof globalThis.setTimeout === "function") {
    globalThis.setTimeout(run, 0);
    globalThis.setTimeout(run, 120);
    globalThis.setTimeout(run, 400);
  }
}
function tagStudioAttachMediaSanitizeObserver(rootEl) {
  if (!rootEl || typeof MutationObserver === "undefined") {
    tagStudioScheduleMediaSanitize(rootEl);
    return () => { };
  }
  tagStudioScheduleMediaSanitize(rootEl);
  const obs = new MutationObserver(() => tagStudioStripUnsafeMediaElements(rootEl));
  obs.observe(rootEl, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "data"] });
  return () => obs.disconnect();
}
function tagStudioResourceUrl(vault, file) {
  if (!vault || !file || typeof vault.getResourcePath !== "function") {
    return null;
  }
  try {
    const url = vault.getResourcePath(file);
    return tagStudioSafeMediaSrc(typeof url === "string" ? url : "");
  } catch {
    return null;
  }
}
function tagStudioBindNodeGridCardInteractions(card, handlers) {
  const { onPrimaryClick, onContextMenu } = handlers;
  card.addEventListener(
    "click",
    async (event) => {
      if (event.button !== 0) {
        return;
      }
      const t = event.target;
      const blockInner =
        t &&
        t.closest &&
        (t.closest("a") ||
          t.closest(".internal-link") ||
          t.closest(".external-link") ||
          t.closest("[data-href]") ||
          t.tagName === "IFRAME" ||
          t.closest("iframe"));
      if (blockInner) {
        event.preventDefault();
        event.stopPropagation();
      }
      await onPrimaryClick(event);
    },
    true
  );
  card.addEventListener(
    "contextmenu",
    async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await onContextMenu(event);
    },
    true
  );
}

module.exports = { tagStudioSafeMediaSrc, tagStudioStripUnsafeMediaElements, tagStudioScheduleMediaSanitize, tagStudioAttachMediaSanitizeObserver, tagStudioResourceUrl, tagStudioBindNodeGridCardInteractions };
