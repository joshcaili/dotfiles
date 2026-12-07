const imagePools = new WeakMap();
let fontPixelScale = 1;
function applyStyle(element, values) {
  const style = element.style;
  if (!values) return;
  if (typeof values.family === 'string') style.fontFamily = values.family;
  if (typeof values.size === 'number') style.fontSize = values.size < 10 ? `${values.size}em` : `${values.size / 10 * fontPixelScale}px`;
  if (typeof values.color === 'string') style.color = values.color;
  if (typeof values.background === 'string') style.backgroundColor = values.background;
  if (['bold', 'semibold', 'extra-bold', 'ultra-bold', 'heavy'].includes(values.weight)) style.fontWeight = 'bold';
  if (values.weight === 'normal') style.fontWeight = 'normal';
  if (['italic', 'oblique'].includes(values.slant)) style.fontStyle = 'italic';
  if (values.slant === 'normal') style.fontStyle = 'normal';
  if (typeof values.raise === 'number') style.verticalAlign = `${values.raise}em`;
  const decoration = [];
  if (values.underline) decoration.push('underline');
  if (values.strike) decoration.push('line-through');
  style.textDecoration = decoration.join(' ');
}
function paintRuns(root, snapshot) {
  const document = root.ownerDocument, fragment = document.createDocumentFragment();
  const point = snapshot.point, mark = snapshot.mark;
  const pool = snapshot.imagePool || imagePools.get(root) || new Map(); imagePools.set(root, pool);
  let caret = false, cursor;
  for (const run of snapshot.runs) {
    if (!caret && !snapshot.hideCaret && !run.decoration && (run.start === point || run.cursor)) {
      cursor = document.createElement('span'); cursor.className = 'caret'; cursor.dataset.sourceStart = String(point);
      paintCursor(cursor, snapshot, run.style, [...run.text][0]);
      fragment.append(cursor); caret = true;
    }
    const element = document.createElement('span');
    element.dataset.sourceStart = String(run.start); element.dataset.sourceEnd = String(run.end);
    if (run.decoration) element.dataset.decoration = 'true';
    if (run.sourceMap) element.dataset.sourceMap = JSON.stringify(run.sourceMap);
    if (run.overlayKind) element.dataset.overlayKind = run.overlayKind;
    if (run.image?.src) {
      const slot = `${run.start}:${run.end}:${run.image.src}`;
      let img = pool.get(slot);
      if (!img) {
        img = document.createElement('img'); img.className = 'emacs-image';
        img.src = run.image.src; pool.set(slot, img);
        img.addEventListener('load', () => document.defaultView.dispatchEvent(new document.defaultView.Event('canvas-emacs-layout')));
        img.addEventListener('error', () => { img.alt = 'Image failed to load'; });
      }
      img.alt = run.alt || ''; img.style.width = run.image.width > 0 ? `${run.image.width}px` : '';
      img.style.height = run.image.height > 0 ? `${run.image.height}px` : '';
      img.style.maxWidth = run.image.maxWidth > 0 ? `min(100%, ${run.image.maxWidth}px)` : '100%';
      img.style.maxHeight = run.image.maxHeight > 0 ? `${run.image.maxHeight}px` : '';
      element.append(img);
    } else element.textContent = run.text;
    applyStyle(element, run.style);
    if (cursor && !cursor.target) cursor.target = element;
    if (mark !== null && run.start >= Math.min(mark, point) && run.end <= Math.max(mark, point)) element.classList.add('selected');
    fragment.append(element);
  }
  if (!caret && !snapshot.hideCaret && point != null && (!snapshot.runs.length || snapshot.runs.at(-1).end === point)) {
    const cursor = document.createElement('span'); cursor.className = 'caret'; cursor.dataset.sourceStart = String(point);
    paintCursor(cursor, snapshot, snapshot.runs.at(-1)?.style || snapshot.palette?.default); fragment.append(cursor);
  }
  root.replaceChildren(fragment);
}

function paintBuffer(root, snapshot) {
  if (!snapshot.lines) { paintRuns(root, snapshot); return; }
  const document = root.ownerDocument, fragment = document.createDocumentFragment();
  const imagePool = imagePools.get(root) || new Map(); imagePools.set(root, imagePool);
  const digits = String(snapshot.lines.at(-1)?.number || 1).length;
  // Source runs are sorted. Associate them with rows once; filtering the full
  // run list for every row made long documents quadratic to paint.
  let runIndex = 0;
  for (const line of snapshot.lines) {
    const row = document.createElement('div'); row.className = 'buffer-line';
    row.dataset.lineNumber = String(line.number); row.dataset.lineStart = String(line.start); row.dataset.lineEnd = String(line.end);
    if (line.highlight?.background) {
      row.classList.add('hl-line'); row.style.backgroundColor = line.highlight.background;
    }
    if (line.label != null) {
      const gutter = document.createElement('span'); gutter.className = 'line-number';
      gutter.textContent = String(line.label); gutter.style.width = `${digits + 1}ch`;
      if (line.current) gutter.classList.add('current');
      applyStyle(gutter, line.current ? snapshot.palette?.lineNumberCurrent : snapshot.palette?.lineNumber);
      row.append(gutter);
    }
    const text = document.createElement('div'); text.className = 'buffer-line-text';
    while (runIndex < snapshot.runs.length && snapshot.runs[runIndex].start < line.start) runIndex++;
    const runs = [];
    while (runIndex < snapshot.runs.length && snapshot.runs[runIndex].start <= line.end) {
      const run = snapshot.runs[runIndex++];
      runs.push(!run.display && !run.decoration && run.text.endsWith('\n') ? { ...run, text: run.text.slice(0, -1) } : run);
    }
    if (runs.some(run => run.overlayKind?.startsWith('table'))) text.classList.add('table-line');
    paintRuns(text, { ...snapshot, runs, hideCaret: !line.current, imagePool });
    row.append(text); fragment.append(row);
  }
  root.replaceChildren(fragment);
}

function paintCursor(element, snapshot, style = {}, char = ' ') {
  const cursor = snapshot.cursor;
  const kind = cursor?.type || (['normal', 'visual', 'motion', 'operator'].includes(snapshot.evil) ? 'box' : 'bar');
  applyStyle(element, { family: style.family, size: style.size, weight: style.weight, slant: style.slant });
  element.dataset.cursorType = kind;
  if (kind === 'none') { element.hidden = true; return; }
  if (cursor?.color) element.style.setProperty('--caret-color', cursor.color);
  element.style.setProperty('--caret-width', `${Math.max(1, Math.min(100, cursor?.width || 2))}px`);
  if (['box', 'hollow', 'hbar'].includes(kind)) {
    element.classList.add('block', kind);
    element.textContent = char === '\n' ? ' ' : (char || ' ');
    if (kind === 'box') element.style.color = style.background || snapshot.palette?.default?.background || 'Canvas';
  }
}

function paintUi(root, runs) {
  paintRuns(root, { runs: runs || [], point: null, mark: null });
}

function paintChrome(document, state) {
  fontPixelScale = state.fontPixelScale || 1;
  const palette = state.palette || {};
  applyStyle(document.body, palette.default);
  const root = document.documentElement.style;
  if (state.cursor?.color) root.setProperty('--caret-color', state.cursor.color);
  if (palette.region?.background) root.setProperty('--region-background', palette.region.background);
  if (palette.region?.color) root.setProperty('--region-color', palette.region.color);
  const header = document.getElementById('headerline');
  if (header) { applyStyle(header, palette.headerLine); paintUi(header, state.headerLine); header.hidden = !header.textContent; }
  const modeLine = document.getElementById('modeline');
  if (modeLine) {
    modeLine.dataset.evil = state.evil;
    applyStyle(modeLine, palette.modeLine);
    paintUi(document.getElementById('modeline-left'), state.modeLine?.left);
    paintUi(document.getElementById('modeline-right'), state.modeLine?.right);
  }
  const search = document.getElementById('search');
  if (search) {
    applyStyle(search, state.search?.success === false ? palette.searchFail : palette.search);
    search.hidden = !state.search;
    search.textContent = state.search?.prompt || (state.search ? `Search: ${state.search.pattern}` : '');
    search.classList.toggle('failing', state.search?.success === false);
  }
  const mini = document.getElementById('minibuffer');
  if (mini) {
    applyStyle(mini, palette.default);
    mini.hidden = !state.minibuffer;
    paintRuns(document.getElementById('minibuffer-input'), {
      runs: state.minibuffer?.runs || [], point: state.minibuffer?.point ?? null, mark: null,
      cursor: state.minibuffer?.cursor, palette,
    });
    paintUi(document.getElementById('minibuffer-count'), state.minibuffer?.count);
    paintUi(document.getElementById('minibuffer-candidates'), state.minibuffer?.candidates);
  }
  const echo = document.getElementById('echo');
  if (echo) {
    applyStyle(echo, palette.default);
    paintUi(echo, state.messageRuns);
    echo.hidden = !echo.textContent || !!state.minibuffer || !!state.search;
  }
}

function layoutBuffer(root, state) {
  const document = root.ownerDocument;
  if (!document.createRange || !root.getBoundingClientRect().height) return;
  const probe = document.createElement('span'); probe.textContent = 'M';
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', lineHeight: 'normal', whiteSpace: 'pre' });
  applyStyle(probe, state.palette?.default); document.body.append(probe);
  const base = probe.getBoundingClientRect(); probe.remove();
  const gap = typeof state.lineSpacing === 'number' ? (Number.isInteger(state.lineSpacing) ? state.lineSpacing : base.height * state.lineSpacing) : 0;
  for (const row of root.querySelectorAll('.buffer-line')) {
    const text = row.querySelector('.buffer-line-text');
    text.style.minHeight = `${base.height}px`; row.style.marginBottom = `${Math.max(0, gap)}px`;
  }
  for (const cursor of root.querySelectorAll('.caret')) {
    if (cursor.hidden) continue;
    const container = cursor.closest('.buffer-line-text') || cursor.parentElement;
    const box = container.getBoundingClientRect();
    const range = document.createRange(), target = cursor.target;
    let rect;
    if (target?.firstChild?.nodeType === 3 && target.textContent) {
      range.setStart(target.firstChild, 0); range.setEnd(target.firstChild, [...target.textContent][0].length);
      rect = range.getBoundingClientRect();
    } else if (target?.querySelector('img')) rect = target.querySelector('img').getBoundingClientRect();
    else {
      const previous = cursor.previousElementSibling;
      if (previous?.firstChild?.nodeType === 3 && previous.textContent) {
        range.setStart(previous.firstChild, previous.textContent.length); range.collapse(true);
        rect = range.getBoundingClientRect();
      }
    }
    if (!rect?.height) rect = { left: box.left, top: box.top, right: box.left, bottom: box.top + base.height, width: base.width, height: base.height };
    let top = rect.top, bottom = rect.bottom;
    // Mixed heading/body faces can share one visual row. Use that row's
    // glyph extents for both the beam and the row highlight, not fixed ems.
    for (const span of container.querySelectorAll('[data-source-end]')) {
      range.selectNodeContents(span);
      for (const item of range.getClientRects()) {
        if (item.height && item.bottom > rect.top + 1 && item.top < rect.bottom - 1) {
          top = Math.min(top, item.top); bottom = Math.max(bottom, item.bottom);
        }
      }
    }
    const gutter = cursor.closest('.buffer-line')?.querySelector('.line-number')?.getBoundingClientRect();
    if (gutter?.height && gutter.bottom > rect.top + 1 && gutter.top < rect.bottom - 1) {
      top = Math.min(top, gutter.top); bottom = Math.max(bottom, gutter.bottom);
    }
    const height = Math.max(base.height, bottom - top), kind = cursor.dataset.cursorType;
    const thickness = parseFloat(cursor.style.getPropertyValue('--caret-width')) || 2;
    cursor.style.left = `${rect.left - box.left}px`; cursor.style.top = `${top - box.top}px`;
    cursor.style.height = `${kind === 'hbar' ? thickness : height}px`;
    cursor.style.width = `${kind === 'bar' ? thickness : (rect.width || base.width)}px`;
    cursor.style.lineHeight = `${height}px`;
    if (kind === 'hbar') cursor.style.top = `${bottom - box.top - thickness}px`;
    cursor.dataset.measuredHeight = String(height);
  }
}
function sourcePosition(node, offset) {
  const element = node?.nodeType === 3 ? node.parentElement : node;
  const span = element?.closest?.('[data-source-start]');
  if (!span || span.dataset.decoration === 'true') return null;
  const start = Number(span.dataset.sourceStart), end = Number(span.dataset.sourceEnd || start);
  // Emacs counts Unicode characters; DOM text offsets count UTF-16 units.
  const text = span.textContent || '';
  let boundary = Math.max(0, Math.min(text.length, offset));
  // A DOM caret may land inside a UTF-16 surrogate pair. Keep it on the
  // corresponding Emacs character, rather than advancing to the next cell.
  if (text.charCodeAt(boundary - 1) >= 0xd800 && text.charCodeAt(boundary - 1) <= 0xdbff &&
      text.charCodeAt(boundary) >= 0xdc00 && text.charCodeAt(boundary) <= 0xdfff) boundary--;
  const textOffset = [...text.slice(0, boundary)].length;
  if (span.dataset.sourceMap) {
    const positions = JSON.parse(span.dataset.sourceMap);
    const mapped = positions[Math.min(textOffset, positions.length - 1)];
    if (Number.isInteger(mapped)) return mapped;
  }
  return Math.min(end, start + textOffset);
}
function resetImages(root) { imagePools.delete(root); }
module.exports = { paintRuns, paintBuffer, paintUi, paintChrome, layoutBuffer, sourcePosition, resetImages };
