const { setIcon } = require('obsidian');
const TAGGED_CLASS = 'tagstudio-canvas-tagged';
const IGNORE_ICON_CLASS = 'tagstudio-canvas-ignore-icon';

function renderCanvasTagStatus(host, tagged, ignored = false) {
  host.classList.toggle(TAGGED_CLASS, !!tagged && !ignored);
  const icon = host.querySelector(`:scope > .${IGNORE_ICON_CLASS}`);
  if (ignored && !icon) {
    const badge = host.ownerDocument.createElement('span');
    badge.className = IGNORE_ICON_CLASS;
    badge.setAttribute('aria-label', 'Tagged ignore: green border hidden');
    badge.setAttribute('title', 'Tagged ignore: green border hidden');
    setIcon(badge, 'tag');
    host.appendChild(badge);
  } else if (!ignored) icon?.remove();
}

function clearCanvasTagStatus(host) {
  host.classList.remove(TAGGED_CLASS);
  host.querySelector(`:scope > .${IGNORE_ICON_CLASS}`)?.remove();
}

module.exports = { BADGE_CLASS: TAGGED_CLASS, TAGGED_CLASS, IGNORE_ICON_CLASS, renderCanvasTagStatus, clearCanvasTagStatus };
