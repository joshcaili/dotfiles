/** Compare against the last text we wrote, never overwrite an external edit. */
function nextCanvasEmacsText(current, lastSynced, incoming) {
  if (incoming === lastSynced) return { changed: false, text: current };
  if (current !== lastSynced && current !== incoming)
    throw new Error('This node changed outside Emacs. Copy your Emacs text before closing; the Canvas version was kept.');
  return { changed: current !== incoming, text: incoming };
}
module.exports = { nextCanvasEmacsText };
