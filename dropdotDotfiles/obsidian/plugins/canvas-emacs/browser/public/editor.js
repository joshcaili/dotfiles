(() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));

  // browser/keys.js
  var require_keys = __commonJS({
    "browser/keys.js"(exports, module) {
      var named = {
        Enter: "RET",
        Tab: "TAB",
        Backspace: "DEL",
        Delete: "<delete>",
        Escape: "<escape>",
        ArrowLeft: "<left>",
        ArrowRight: "<right>",
        ArrowUp: "<up>",
        ArrowDown: "<down>",
        Home: "<home>",
        End: "<end>",
        PageUp: "<prior>",
        PageDown: "<next>",
        " ": "SPC"
      };
      function emacsKey(event) {
        let key = named[event.key] || (/^F\d+$/.test(event.key) ? `<${event.key.toLowerCase()}>` : null);
        if (!key && [...event.key].length === 1) key = event.key;
        if (!key) return null;
        let prefix = "";
        if (event.ctrlKey) prefix += "C-";
        if (event.altKey) prefix += "M-";
        if (event.metaKey) prefix += "s-";
        if (event.shiftKey && (named[event.key] || /^F\d+$/.test(event.key))) prefix += "S-";
        return prefix + key;
      }
      module.exports = { emacsKey };
    }
  });

  // browser/render.js
  var require_render = __commonJS({
    "browser/render.js"(exports, module) {
      var imagePools = /* @__PURE__ */ new WeakMap();
      var fontPixelScale = 1;
      function applyStyle(element, values) {
        const style = element.style;
        if (!values) return;
        if (typeof values.family === "string") style.fontFamily = values.family;
        if (typeof values.size === "number") style.fontSize = values.size < 10 ? `${values.size}em` : `${values.size / 10 * fontPixelScale}px`;
        if (typeof values.color === "string") style.color = values.color;
        if (typeof values.background === "string") style.backgroundColor = values.background;
        if (["bold", "semibold", "extra-bold", "ultra-bold", "heavy"].includes(values.weight)) style.fontWeight = "bold";
        if (values.weight === "normal") style.fontWeight = "normal";
        if (["italic", "oblique"].includes(values.slant)) style.fontStyle = "italic";
        if (values.slant === "normal") style.fontStyle = "normal";
        if (typeof values.raise === "number") style.verticalAlign = `${values.raise}em`;
        const decoration = [];
        if (values.underline) decoration.push("underline");
        if (values.strike) decoration.push("line-through");
        style.textDecoration = decoration.join(" ");
      }
      function paintRuns(root, snapshot) {
        const document2 = root.ownerDocument, fragment = document2.createDocumentFragment();
        const point = snapshot.point, mark = snapshot.mark;
        const pool = snapshot.imagePool || imagePools.get(root) || /* @__PURE__ */ new Map();
        imagePools.set(root, pool);
        let caret = false, cursor;
        for (const run of snapshot.runs) {
          if (!caret && !snapshot.hideCaret && !run.decoration && (run.start === point || run.cursor)) {
            cursor = document2.createElement("span");
            cursor.className = "caret";
            cursor.dataset.sourceStart = String(point);
            paintCursor(cursor, snapshot, run.style, [...run.text][0]);
            fragment.append(cursor);
            caret = true;
          }
          const element = document2.createElement("span");
          element.dataset.sourceStart = String(run.start);
          element.dataset.sourceEnd = String(run.end);
          if (run.decoration) element.dataset.decoration = "true";
          if (run.sourceMap) element.dataset.sourceMap = JSON.stringify(run.sourceMap);
          if (run.overlayKind) element.dataset.overlayKind = run.overlayKind;
          if (run.image?.src) {
            const slot = `${run.start}:${run.end}:${run.image.src}`;
            let img = pool.get(slot);
            if (!img) {
              img = document2.createElement("img");
              img.className = "emacs-image";
              img.src = run.image.src;
              pool.set(slot, img);
              img.addEventListener("load", () => document2.defaultView.dispatchEvent(new document2.defaultView.Event("canvas-emacs-layout")));
              img.addEventListener("error", () => {
                img.alt = "Image failed to load";
              });
            }
            img.alt = run.alt || "";
            img.style.width = run.image.width > 0 ? `${run.image.width}px` : "";
            img.style.height = run.image.height > 0 ? `${run.image.height}px` : "";
            img.style.maxWidth = run.image.maxWidth > 0 ? `min(100%, ${run.image.maxWidth}px)` : "100%";
            img.style.maxHeight = run.image.maxHeight > 0 ? `${run.image.maxHeight}px` : "";
            element.append(img);
          } else element.textContent = run.text;
          applyStyle(element, run.style);
          if (cursor && !cursor.target) cursor.target = element;
          if (mark !== null && run.start >= Math.min(mark, point) && run.end <= Math.max(mark, point)) element.classList.add("selected");
          fragment.append(element);
        }
        if (!caret && !snapshot.hideCaret && point != null && (!snapshot.runs.length || snapshot.runs.at(-1).end === point)) {
          const cursor2 = document2.createElement("span");
          cursor2.className = "caret";
          cursor2.dataset.sourceStart = String(point);
          paintCursor(cursor2, snapshot, snapshot.runs.at(-1)?.style || snapshot.palette?.default);
          fragment.append(cursor2);
        }
        root.replaceChildren(fragment);
      }
      function paintBuffer(root, snapshot) {
        if (!snapshot.lines) {
          paintRuns(root, snapshot);
          return;
        }
        const document2 = root.ownerDocument, fragment = document2.createDocumentFragment();
        const imagePool = imagePools.get(root) || /* @__PURE__ */ new Map();
        imagePools.set(root, imagePool);
        const digits = String(snapshot.lines.at(-1)?.number || 1).length;
        let runIndex = 0;
        for (const line of snapshot.lines) {
          const row = document2.createElement("div");
          row.className = "buffer-line";
          row.dataset.lineNumber = String(line.number);
          row.dataset.lineStart = String(line.start);
          row.dataset.lineEnd = String(line.end);
          if (line.highlight?.background) {
            row.classList.add("hl-line");
            row.style.backgroundColor = line.highlight.background;
          }
          if (line.label != null) {
            const gutter = document2.createElement("span");
            gutter.className = "line-number";
            gutter.textContent = String(line.label);
            gutter.style.width = `${digits + 1}ch`;
            if (line.current) gutter.classList.add("current");
            applyStyle(gutter, line.current ? snapshot.palette?.lineNumberCurrent : snapshot.palette?.lineNumber);
            row.append(gutter);
          }
          const text = document2.createElement("div");
          text.className = "buffer-line-text";
          while (runIndex < snapshot.runs.length && snapshot.runs[runIndex].start < line.start) runIndex++;
          const runs = [];
          while (runIndex < snapshot.runs.length && snapshot.runs[runIndex].start <= line.end) {
            const run = snapshot.runs[runIndex++];
            runs.push(!run.display && !run.decoration && run.text.endsWith("\n") ? { ...run, text: run.text.slice(0, -1) } : run);
          }
          if (runs.some((run) => run.overlayKind?.startsWith("table"))) text.classList.add("table-line");
          paintRuns(text, { ...snapshot, runs, hideCaret: !line.current, imagePool });
          row.append(text);
          fragment.append(row);
        }
        root.replaceChildren(fragment);
      }
      function paintCursor(element, snapshot, style = {}, char = " ") {
        const cursor = snapshot.cursor;
        const kind = cursor?.type || (["normal", "visual", "motion", "operator"].includes(snapshot.evil) ? "box" : "bar");
        applyStyle(element, { family: style.family, size: style.size, weight: style.weight, slant: style.slant });
        element.dataset.cursorType = kind;
        if (kind === "none") {
          element.hidden = true;
          return;
        }
        if (cursor?.color) element.style.setProperty("--caret-color", cursor.color);
        element.style.setProperty("--caret-width", `${Math.max(1, Math.min(100, cursor?.width || 2))}px`);
        if (["box", "hollow", "hbar"].includes(kind)) {
          element.classList.add("block", kind);
          element.textContent = char === "\n" ? " " : char || " ";
          if (kind === "box") element.style.color = style.background || snapshot.palette?.default?.background || "Canvas";
        }
      }
      function paintUi(root, runs) {
        paintRuns(root, { runs: runs || [], point: null, mark: null });
      }
      function paintChrome(document2, state) {
        fontPixelScale = state.fontPixelScale || 1;
        const palette = state.palette || {};
        applyStyle(document2.body, palette.default);
        const root = document2.documentElement.style;
        if (state.cursor?.color) root.setProperty("--caret-color", state.cursor.color);
        if (palette.region?.background) root.setProperty("--region-background", palette.region.background);
        if (palette.region?.color) root.setProperty("--region-color", palette.region.color);
        const header = document2.getElementById("headerline");
        if (header) {
          applyStyle(header, palette.headerLine);
          paintUi(header, state.headerLine);
          header.hidden = !header.textContent;
        }
        const modeLine = document2.getElementById("modeline");
        if (modeLine) {
          modeLine.dataset.evil = state.evil;
          applyStyle(modeLine, palette.modeLine);
          paintUi(document2.getElementById("modeline-left"), state.modeLine?.left);
          paintUi(document2.getElementById("modeline-right"), state.modeLine?.right);
        }
        const search = document2.getElementById("search");
        if (search) {
          applyStyle(search, state.search?.success === false ? palette.searchFail : palette.search);
          search.hidden = !state.search;
          search.textContent = state.search?.prompt || (state.search ? `Search: ${state.search.pattern}` : "");
          search.classList.toggle("failing", state.search?.success === false);
        }
        const mini = document2.getElementById("minibuffer");
        if (mini) {
          applyStyle(mini, palette.default);
          mini.hidden = !state.minibuffer;
          paintRuns(document2.getElementById("minibuffer-input"), {
            runs: state.minibuffer?.runs || [],
            point: state.minibuffer?.point ?? null,
            mark: null,
            cursor: state.minibuffer?.cursor,
            palette
          });
          paintUi(document2.getElementById("minibuffer-count"), state.minibuffer?.count);
          paintUi(document2.getElementById("minibuffer-candidates"), state.minibuffer?.candidates);
        }
        const echo = document2.getElementById("echo");
        if (echo) {
          applyStyle(echo, palette.default);
          paintUi(echo, state.messageRuns);
          echo.hidden = !echo.textContent || !!state.minibuffer || !!state.search;
        }
      }
      function layoutBuffer(root, state) {
        const document2 = root.ownerDocument;
        if (!document2.createRange || !root.getBoundingClientRect().height) return;
        const probe = document2.createElement("span");
        probe.textContent = "M";
        Object.assign(probe.style, { position: "absolute", visibility: "hidden", lineHeight: "normal", whiteSpace: "pre" });
        applyStyle(probe, state.palette?.default);
        document2.body.append(probe);
        const base = probe.getBoundingClientRect();
        probe.remove();
        const gap = typeof state.lineSpacing === "number" ? Number.isInteger(state.lineSpacing) ? state.lineSpacing : base.height * state.lineSpacing : 0;
        for (const row of root.querySelectorAll(".buffer-line")) {
          const text = row.querySelector(".buffer-line-text");
          text.style.minHeight = `${base.height}px`;
          row.style.marginBottom = `${Math.max(0, gap)}px`;
        }
        for (const cursor of root.querySelectorAll(".caret")) {
          if (cursor.hidden) continue;
          const container = cursor.closest(".buffer-line-text") || cursor.parentElement;
          const box = container.getBoundingClientRect();
          const range = document2.createRange(), target = cursor.target;
          let rect;
          if (target?.firstChild?.nodeType === 3 && target.textContent) {
            range.setStart(target.firstChild, 0);
            range.setEnd(target.firstChild, [...target.textContent][0].length);
            rect = range.getBoundingClientRect();
          } else if (target?.querySelector("img")) rect = target.querySelector("img").getBoundingClientRect();
          else {
            const previous = cursor.previousElementSibling;
            if (previous?.firstChild?.nodeType === 3 && previous.textContent) {
              range.setStart(previous.firstChild, previous.textContent.length);
              range.collapse(true);
              rect = range.getBoundingClientRect();
            }
          }
          if (!rect?.height) rect = { left: box.left, top: box.top, right: box.left, bottom: box.top + base.height, width: base.width, height: base.height };
          let top = rect.top, bottom = rect.bottom;
          for (const span of container.querySelectorAll("[data-source-end]")) {
            range.selectNodeContents(span);
            for (const item of range.getClientRects()) {
              if (item.height && item.bottom > rect.top + 1 && item.top < rect.bottom - 1) {
                top = Math.min(top, item.top);
                bottom = Math.max(bottom, item.bottom);
              }
            }
          }
          const gutter = cursor.closest(".buffer-line")?.querySelector(".line-number")?.getBoundingClientRect();
          if (gutter?.height && gutter.bottom > rect.top + 1 && gutter.top < rect.bottom - 1) {
            top = Math.min(top, gutter.top);
            bottom = Math.max(bottom, gutter.bottom);
          }
          const height = Math.max(base.height, bottom - top), kind = cursor.dataset.cursorType;
          const thickness = parseFloat(cursor.style.getPropertyValue("--caret-width")) || 2;
          cursor.style.left = `${rect.left - box.left}px`;
          cursor.style.top = `${top - box.top}px`;
          cursor.style.height = `${kind === "hbar" ? thickness : height}px`;
          cursor.style.width = `${kind === "bar" ? thickness : rect.width || base.width}px`;
          cursor.style.lineHeight = `${height}px`;
          if (kind === "hbar") cursor.style.top = `${bottom - box.top - thickness}px`;
          cursor.dataset.measuredHeight = String(height);
        }
      }
      function sourcePosition(node, offset) {
        const element = node?.nodeType === 3 ? node.parentElement : node;
        const span = element?.closest?.("[data-source-start]");
        if (!span || span.dataset.decoration === "true") return null;
        const start = Number(span.dataset.sourceStart), end = Number(span.dataset.sourceEnd || start);
        const text = span.textContent || "";
        let boundary = Math.max(0, Math.min(text.length, offset));
        if (text.charCodeAt(boundary - 1) >= 55296 && text.charCodeAt(boundary - 1) <= 56319 && text.charCodeAt(boundary) >= 56320 && text.charCodeAt(boundary) <= 57343) boundary--;
        const textOffset = [...text.slice(0, boundary)].length;
        if (span.dataset.sourceMap) {
          const positions = JSON.parse(span.dataset.sourceMap);
          const mapped = positions[Math.min(textOffset, positions.length - 1)];
          if (Number.isInteger(mapped)) return mapped;
        }
        return Math.min(end, start + textOffset);
      }
      function resetImages(root) {
        imagePools.delete(root);
      }
      module.exports = { paintRuns, paintBuffer, paintUi, paintChrome, layoutBuffer, sourcePosition, resetImages };
    }
  });

  // browser/editor.js
  var require_editor = __commonJS({
    "browser/editor.js"() {
      var import_keys = __toESM(require_keys());
      var import_render = __toESM(require_render());
      var parameters = new URLSearchParams(location.hash.slice(1));
      var token = parameters.get("token");
      history.replaceState(null, "", location.pathname);
      var screen = document.getElementById("document");
      var echo = document.getElementById("echo");
      var input = document.querySelector("textarea");
      var instance = crypto.randomUUID();
      var ws = new WebSocket(`ws://${location.host}/editor?token=${encodeURIComponent(token)}`);
      var id = null;
      var generation = 0;
      var bound = false;
      var live = false;
      var parked = true;
      var state;
      var composing = false;
      var lastDimensions = "";
      var lastResize = "";
      var lastBody = "";
      var lastPoint = null;
      var lastViewport = "";
      var viewportFrame;
      var readyFrame;
      var bindingSequence = 0;
      var pending = /* @__PURE__ */ new Map();
      var imageRequests = /* @__PURE__ */ new Map();
      var inputTail = null;
      var imageRequestId = 0;
      var post = (message) => window.parent.postMessage({ ...message, instance }, "*");
      var send = (message) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      var sameSession = (session, version) => session === id && version === generation;
      function queueInput(work) {
        const task = (inputTail || Promise.resolve()).then(work).catch((error) => {
          echo.hidden = false;
          echo.textContent = error.message;
        });
        inputTail = task;
        void task.then(() => {
          if (inputTail === task) inputTail = null;
        });
      }
      var sendInput = (message) => {
        if (!bound || !live || parked || !id) return;
        const session = id, version = generation;
        const transmit = () => {
          if (sameSession(session, version)) send({ ...message, sessionId: session, generation: version });
        };
        if (inputTail) queueInput(transmit);
        else transmit();
      };
      function resetInput() {
        composing = false;
        input.value = "";
        cancelAnimationFrame(viewportFrame);
      }
      function control(data) {
        if (data.action === "suspend") {
          parked = true;
          cancelAnimationFrame(viewportFrame);
          return;
        }
        if (data.action === "park") {
          parked = true;
          bound = false;
          live = false;
          id = null;
          state = null;
          bindingSequence++;
          resetInput();
          cancelAnimationFrame(readyFrame);
          return;
        }
        if (data.action === "focus") {
          if (bound && !parked) input.focus({ preventScroll: true });
          return;
        }
        if (data.action === "bind") {
          resetInput();
          bindingSequence++;
          cancelAnimationFrame(readyFrame);
          id = data.id;
          generation = data.generation;
          bound = false;
          live = false;
          parked = false;
          state = null;
          lastDimensions = "";
          lastResize = "";
          lastBody = "";
          lastPoint = null;
          lastViewport = "";
          screen.replaceChildren();
          screen.scrollTop = 0;
          screen.scrollLeft = 0;
          (0, import_render.resetImages)(screen);
          (0, import_render.paintChrome)(document, { palette: {}, runs: [], modeLine: {} });
          echo.hidden = false;
          echo.textContent = "Opening Emacs\u2026";
        } else if (data.action === "quiesce") {
          if (composing && input.value && bound && id) {
            const message = { op: "text", text: input.value, sessionId: id, generation };
            const transmit2 = () => {
              if (sameSession(message.sessionId, message.generation)) send(message);
            };
            if (inputTail) queueInput(transmit2);
            else transmit2();
          }
          bindingSequence++;
          cancelAnimationFrame(readyFrame);
          bound = false;
          resetInput();
        } else return;
        const transmit = () => {
          if (!sameSession(data.id, data.generation)) return;
          pending.set(data.requestId, { ...data, sequence: bindingSequence });
          send({ op: data.action, requestId: data.requestId, sessionId: data.id, generation: data.generation });
        };
        if (data.action === "quiesce" && inputTail) void inputTail.then(transmit);
        else transmit();
      }
      window.addEventListener("message", (event) => {
        if (event.source !== window.parent) return;
        if (event.data?.type === "canvas-emacs-paste-image-result") {
          const data = event.data, request = imageRequests.get(data.requestId);
          if (!request || data.id !== request.id || data.generation !== request.generation) return;
          imageRequests.delete(data.requestId);
          clearTimeout(request.timer);
          data.error ? request.reject(new Error(data.error)) : request.resolve(data.text);
          return;
        }
        if (event.data?.type !== "canvas-emacs-control") return;
        if (ws.readyState !== WebSocket.OPEN) {
          post({ type: "canvas-emacs-control-result", requestId: event.data.requestId, error: "Emacs viewer is disconnected." });
          return;
        }
        control(event.data);
      });
      function updateGeometry() {
        if (!state || parked) return;
        (0, import_render.layoutBuffer)(screen, state);
        (0, import_render.layoutBuffer)(document.getElementById("minibuffer-input"), state);
        publishViewport();
      }
      window.addEventListener("canvas-emacs-layout", updateGeometry);
      document.fonts?.ready.then(updateGeometry);
      function publishViewport() {
        if (!state || parked || !bound) return;
        const rect = screen.getBoundingClientRect();
        if (!rect.height) return;
        const rows = [...screen.querySelectorAll(".buffer-line")].filter((row) => {
          const box = row.getBoundingClientRect();
          return box.bottom > rect.top && box.top < rect.bottom;
        });
        if (!rows.length) return;
        const start = Number(rows[0].dataset.lineStart), end = Number(rows.at(-1).dataset.lineEnd) + 1;
        const range = `${start}:${end}`;
        if (range !== lastViewport) {
          lastViewport = range;
          sendInput({ op: "viewport", start, end });
        }
      }
      screen.addEventListener("scroll", () => {
        if (parked) return;
        cancelAnimationFrame(viewportFrame);
        viewportFrame = requestAnimationFrame(publishViewport);
      }, { passive: true });
      function announceReady() {
        if (!state || parked) return;
        const width = screen.clientWidth, height = screen.clientHeight, size = `${width}x${height}`;
        if (size !== lastDimensions) {
          lastDimensions = size;
          const sequence = bindingSequence, sessionId = id, version = generation, nativeWindows = state.nativeWindows;
          cancelAnimationFrame(readyFrame);
          readyFrame = requestAnimationFrame(() => {
            if (sequence !== bindingSequence || parked || sessionId !== id || version !== generation) return;
            post({ type: "canvas-emacs-ready", id, generation, width, height, backend: "browser", nativeWindows });
            if (bound) input.focus({ preventScroll: true });
          });
        }
        if (!bound || !width || !height) return;
        const face = state.palette?.table || state.palette?.default || {};
        const probe = document.createElement("span");
        probe.textContent = "MMMMMMMMMM";
        Object.assign(probe.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre", fontFamily: face.family || "monospace", fontSize: `${(face.size || 130) / 10 * (state.fontPixelScale || 1)}px` });
        document.body.append(probe);
        const cellWidth = probe.getBoundingClientRect().width / 10 || (face.size || 130) / 10 * (state.fontPixelScale || 1) * 0.6;
        probe.remove();
        const gutter = screen.querySelector(".line-number")?.getBoundingClientRect().width || 0;
        const tableColumns = Math.max(20, Math.min(1e3, Math.floor((width - gutter - 16) / cellWidth) - 1));
        const dimensions = `${width}:${height}:${tableColumns}`;
        if (dimensions === lastResize) return;
        lastResize = dimensions;
        sendInput({ op: "resize", width: Math.max(40, Math.min(4096, width)), height: Math.max(40, Math.min(4096, height)), tableColumns });
      }
      var observer = new ResizeObserver(announceReady);
      observer.observe(screen);
      ws.addEventListener("open", () => {
        post({ type: "canvas-emacs-viewer-ready", backend: "browser" });
      });
      ws.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        const request = pending.get(message.requestId);
        if (request) {
          pending.delete(message.requestId);
          if (!message.error && message.op === "bound" && request.sequence === bindingSequence && !parked && request.id === id && request.generation === generation) {
            bound = true;
            announceReady();
            publishViewport();
            if (live) input.focus({ preventScroll: true });
          }
          post({ type: "canvas-emacs-control-result", requestId: message.requestId, error: message.error });
          return;
        }
        if (message.op === "clipboard") {
          if (!parked && id && message.sessionId === id && message.generation === generation && typeof message.text === "string")
            post({ type: "canvas-emacs-copy", id, generation, text: message.text });
          return;
        }
        if (message.op === "error") {
          if (parked || message.sessionId !== void 0 && message.sessionId !== id || message.generation !== void 0 && message.generation !== generation) return;
          echo.hidden = false;
          echo.textContent = message.error;
          return;
        }
        if (message.op !== "render" || parked || !id || message.sessionId && message.sessionId !== id) return;
        if (message.generation !== void 0 && message.generation !== generation) return;
        state = message;
        const body = JSON.stringify([state.runs, state.lines, state.point, state.mark, state.evil, state.cursor, state.palette, state.lineSpacing]);
        (0, import_render.paintChrome)(document, state);
        if (body !== lastBody) {
          (0, import_render.paintBuffer)(screen, state);
          lastBody = body;
        }
        live = true;
        updateGeometry();
        if (state.point !== lastPoint) {
          const cursor = screen.querySelector(".caret");
          cursor?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          lastPoint = state.point;
        }
        announceReady();
        publishViewport();
      });
      ws.addEventListener("close", () => {
        bound = false;
        live = false;
        for (const requestId of pending.keys()) post({ type: "canvas-emacs-control-result", requestId, error: "Emacs disconnected." });
        pending.clear();
        echo.hidden = false;
        echo.textContent = "Emacs disconnected. Your draft remains in recovery.";
        post({ type: "canvas-emacs-viewer-disconnected" });
      });
      document.addEventListener("keydown", (event) => {
        if (bound && live && !parked && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === "g") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) post({ type: "canvas-emacs-close", id, generation });
          return;
        }
        if (composing || event.isComposing || !bound || !live || parked) return;
        const systemCopy = !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c" && (event.metaKey || event.ctrlKey && !/Mac|iPhone|iPad/.test(navigator.platform));
        if (systemCopy) {
          event.preventDefault();
          event.stopPropagation();
          copySelection();
          return;
        }
        const systemPaste = !event.altKey && !event.shiftKey && event.key.toLowerCase() === "v" && (event.metaKey || event.ctrlKey && !/Mac|iPhone|iPad/.test(navigator.platform)) || event.key === "Insert" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (systemPaste) {
          input.focus({ preventScroll: true });
          event.stopPropagation();
          return;
        }
        const key = (0, import_keys.emacsKey)(event);
        if (key) {
          event.preventDefault();
          event.stopPropagation();
          sendInput({ op: "key", key });
        }
      });
      function copySelection() {
        const selection = getSelection();
        if (selection && !selection.isCollapsed && screen.contains(selection.anchorNode) && screen.contains(selection.focusNode)) {
          const mark = (0, import_render.sourcePosition)(selection.anchorNode, selection.anchorOffset);
          const point = (0, import_render.sourcePosition)(selection.focusNode, selection.focusOffset);
          if (mark !== null && point !== null && mark !== point) {
            sendInput({ op: "copy", point, mark });
            return;
          }
        }
        sendInput({ op: "copy" });
      }
      document.addEventListener("copy", (event) => {
        if (!bound || !live || parked) return;
        event.preventDefault();
        event.stopPropagation();
        copySelection();
      });
      input.addEventListener("compositionstart", () => {
        composing = true;
      });
      input.addEventListener("compositionend", (event) => {
        if (composing && event.data) sendInput({ op: "text", text: event.data });
        composing = false;
        input.value = "";
      });
      input.addEventListener("paste", (event) => {
        const clipboard = event.clipboardData;
        const files = [...clipboard?.items || []].filter((item) => item.kind === "file" && item.type.startsWith("image/")).map((item) => item.getAsFile()).filter(Boolean);
        if (!files.length) files.push(...[...clipboard?.files || []].filter((file) => file.type.startsWith("image/")));
        if (files.length) {
          event.preventDefault();
          input.value = "";
          if (!bound || !live || parked || !id) return;
          const session = id, version = generation;
          for (const file of files) queueInput(async () => {
            if (!sameSession(session, version)) return;
            if (!file.size || file.size > 20 * 1024 * 1024) throw new Error("Paste an image smaller than 20 MiB.");
            const bytes = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result);
              reader.onerror = () => reject(new Error("Could not read the clipboard image."));
              reader.readAsArrayBuffer(file);
            });
            if (!sameSession(session, version)) return;
            const text2 = await new Promise((resolve, reject) => {
              const requestId = `image-${++imageRequestId}`;
              const timer = setTimeout(() => {
                imageRequests.delete(requestId);
                reject(new Error("Clipboard image import timed out."));
              }, 1e4);
              imageRequests.set(requestId, { id: session, generation: version, resolve, reject, timer });
              post({ type: "canvas-emacs-paste-image", requestId, id: session, generation: version, mime: file.type, bytes });
            });
            if (typeof text2 !== "string") throw new Error("Image import did not return a Markdown embed.");
            if (sameSession(session, version)) send({ op: "text", text: text2, sessionId: session, generation: version });
          });
          return;
        }
        const text = event.clipboardData?.getData("text/plain");
        if (text !== void 0) {
          event.preventDefault();
          sendInput({ op: "text", text });
          input.value = "";
        }
      });
      screen.addEventListener("pointerdown", (event) => {
        if (!bound || !live || parked) return;
        input.focus({ preventScroll: true });
        const range = document.caretRangeFromPoint(event.clientX, event.clientY);
        const point = range && (0, import_render.sourcePosition)(range.startContainer, range.startOffset);
        if (point !== null && point !== void 0) sendInput({ op: "point", point });
      });
      screen.addEventListener("pointerup", () => {
        if (!bound || !live || parked) return;
        const selection = getSelection();
        if (selection && !selection.isCollapsed) {
          const mark = (0, import_render.sourcePosition)(selection.anchorNode, selection.anchorOffset);
          const point = (0, import_render.sourcePosition)(selection.focusNode, selection.focusOffset);
          if (mark !== null && point !== null) sendInput({ op: "point", point, mark });
        }
        input.focus({ preventScroll: true });
      });
      window.addEventListener("pagehide", () => {
        for (const request of imageRequests.values()) {
          clearTimeout(request.timer);
          request.reject(new Error("Editor closed during image paste."));
        }
        imageRequests.clear();
        observer.disconnect();
        cancelAnimationFrame(viewportFrame);
        cancelAnimationFrame(readyFrame);
        ws.close();
      });
    }
  });
  require_editor();
})();
