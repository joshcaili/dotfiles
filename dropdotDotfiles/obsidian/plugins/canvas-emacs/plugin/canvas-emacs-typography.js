// Resolve actual CSS sizes, including em/rem/calc and independent heading levels.
function createCanvasTypographyReader() {
  const probes = new Map();
  function read(document) {
    let probe = probes.get(document);
    if (!probe?.root.isConnected) {
      const root = document.createElement('div');
      root.className = 'markdown-preview-view markdown-rendered canvas-emacs-typography-probe';
      root.setAttribute('aria-hidden', 'true');
      Object.assign(root.style, { position: 'fixed', left: '-10000px', visibility: 'hidden',
        pointerEvents: 'none', fontSize: 'var(--font-text-size, 16px)' });
      const sizer = document.createElement('div'); sizer.className = 'markdown-preview-sizer';
      const body = document.createElement('p'); body.textContent = 'Ag';
      const headings = Array.from({ length: 6 }, (_, i) => {
        const heading = document.createElement(`h${i + 1}`); heading.textContent = 'Ag'; return heading;
      });
      sizer.append(body, ...headings); root.append(sizer); document.body.append(root);
      probe = { root, body, headings }; probes.set(document, probe);
    }
    const pixels = element => parseFloat(document.defaultView.getComputedStyle(element).fontSize);
    const bodyPx = pixels(probe.body), headingPx = probe.headings.map(pixels);
    if (!Number.isFinite(bodyPx) || bodyPx < 4 || bodyPx > 256 ||
        headingPx.some(size => !Number.isFinite(size) || size < 4 || size > 512)) return null;
    return { bodyPx, headingPx };
  }
  return { read, dispose() { for (const probe of probes.values()) probe.root.remove(); probes.clear(); } };
}
module.exports = { createCanvasTypographyReader };
