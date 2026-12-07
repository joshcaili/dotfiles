;;; headless.el --- Export Emacs buffer display state to a browser -*- lexical-binding: t; -*-
(require 'json)
(require 'cl-lib)
(load (expand-file-name "../autosave.el" (file-name-directory load-file-name)) nil t)
(defvar canvas-browser-client nil)
(defvar canvas-browser-buffer nil)
(defvar canvas-browser-directory nil)
(defvar canvas-browser-last-snapshot nil)
(defvar canvas-browser-publishing nil)
(defvar canvas-browser-timer nil)
(defvar canvas-browser-ui-error nil)
(defvar canvas-browser-character-input nil)
(defvar canvas-browser-table-columns 60)
(defvar canvas-browser-session-id nil)
(defvar canvas-browser-generation 0)
(defvar canvas-browser-attached nil)
(defvar canvas-browser-text-queue nil)
(defvar canvas-browser-copy-queue nil)
(defvar canvas-browser-style-cache nil)
(defvar canvas-browser-face-overrides (make-hash-table :test #'eq))
(defvar-local canvas-browser-fontify-stamp nil)
(defvar-local canvas-browser-viewport-start nil)
(defvar-local canvas-browser-viewport-end nil)
(load (expand-file-name "../resources.el" (file-name-directory load-file-name)) nil t)

(defun canvas-browser--clipboard-write (text &optional _push)
  "Forward Emacs yanks/kills to the embedding app's system clipboard."
  (when (and canvas-browser-attached (process-live-p canvas-browser-client))
    (process-send-string canvas-browser-client
                         (concat (json-serialize
                                  `((op . "clipboard") (sessionId . ,canvas-browser-session-id)
                                    (generation . ,canvas-browser-generation)
                                    (text . ,(substring-no-properties text)))) "\n"))))
;; This process is private to the embed. TTY Emacs has no native clipboard
;; provider; use Emacs's standard integration hook so Evil y/yy and M-w work too.
(setq interprogram-cut-function #'canvas-browser--clipboard-write)

(defun canvas-browser--copy-selection ()
  "Copy source text selected by the browser or by Emacs/Evil."
  (interactive)
  (let ((range (pop canvas-browser-copy-queue)))
    (cond
     ((alist-get 'point range)
      (with-current-buffer canvas-browser-buffer
        (let ((begin (max (point-min) (min (alist-get 'point range) (alist-get 'mark range))))
              (end (min (point-max) (max (alist-get 'point range) (alist-get 'mark range)))))
          (when (< begin end) (kill-new (filter-buffer-substring begin end))))))
     ((and (fboundp 'evil-visual-state-p) (evil-visual-state-p))
      (let ((selection (evil-visual-range)))
        (evil-yank (nth 0 selection) (nth 1 selection) (nth 2 selection))))
     ((use-region-p) (kill-ring-save (region-beginning) (region-end))))))
(define-key special-event-map [canvas-browser-copy] #'canvas-browser--copy-selection)

(defun canvas-browser--faces (value)
  (cond ((null value) nil) ((symbolp value) (list value))
        ((keywordp (car-safe value)) (list value)) (t (copy-sequence value))))

(defun canvas-browser--string-runs (string &optional base-face)
  "Export a propertized UI string, preserving Emacs faces and replacements."
  (let ((pos 0) (length (length (or string ""))) runs)
    (while (< pos length)
      (let* ((end (next-property-change pos string length))
             (display (get-text-property pos 'display string))
             (faces (append (canvas-browser--faces (or (get-text-property pos 'face string)
                                                       (get-text-property pos 'font-lock-face string)))
                            (canvas-browser--faces (or base-face 'default))))
             (text (cond ((get-text-property pos 'invisible string) "")
                         ((stringp display) display)
                         ((and (consp display) (eq (car display) 'space)) " ")
                         (t (substring-no-properties string pos end)))))
        (push (append `((start . ,pos) (end . ,end) (text . ,(if (eq (car-safe display) 'image) "" text))
                        (style . ,(canvas-browser--display-style faces display)))
                      (when (eq (car-safe display) 'image) `((image . ,(canvas-browser--image display))))) runs)
        (setq pos end)))
    (vconcat (nreverse runs))))

(defun canvas-browser--priority (overlay)
  (let ((value (overlay-get overlay 'priority)))
    (cond ((numberp value) value)
          ((consp value) (+ (* 100000 (or (car value) 0)) (or (cdr value) 0)))
          (t 0))))

(defun canvas-browser--attribute (face attr &optional depth ignore-remapping)
  "Resolve face inheritance without the TTY's fixed font metrics."
  (let ((depth (or depth 0)))
    (when (< depth 12)
      (let* ((anonymous (and (listp face) (keywordp (car-safe face))))
             (remaps (unless (or anonymous ignore-remapping) (cdr (assq face face-remapping-alist))))
             (remap (cl-find-if (lambda (value) (and (listp value) (plist-member value attr))) remaps))
             (override (if anonymous face
                         (and (boundp 'canvas-browser-face-overrides)
                              (gethash face canvas-browser-face-overrides))))
             (raw (or (plist-get remap attr) (plist-get override attr)
                      (unless anonymous (condition-case nil (face-attribute face attr nil) (error nil)))))
             (inherit (or (plist-get override :inherit)
                          (unless anonymous (condition-case nil (face-attribute face :inherit nil) (error nil)))))
             (parents (cond ((and (symbolp inherit) (facep inherit)) (list inherit))
                            ((listp inherit) inherit)))
             inherited)
        (dolist (parent parents)
          (unless inherited (setq inherited (canvas-browser--attribute parent attr (1+ depth)))))
        (cond
         ((or (null raw) (eq raw 'unspecified)
              (and (eq attr :family) (equal raw "tty"))
              ;; Terminal faces report a one-cell height, not a font size.
              ;; Preserve explicit user settings and inherit browser metrics
              ;; for faces (mode-line, Vertico, prompts) without such settings.
              (and (eq attr :height) (equal raw 1)
                   (not (plist-member remap attr))
                   (not (plist-member override attr)))
              (member raw '("default" "unspecified-fg" "unspecified-bg"))) inherited)
         ((and (eq attr :height) (floatp raw))
          ;; A default-face text scale remaps the face relative to its original
          ;; height. Looking up the remapped default again would compound the
          ;; scale recursively instead of applying it once.
          (* raw (or (and (plist-member remap attr)
                          (canvas-browser--attribute face attr (1+ depth) t))
                     inherited
                     (unless (eq face 'default)
                       (canvas-browser--attribute 'default :height (1+ depth))) 130)))
         (t raw))))))

(defun canvas-browser--style-uncached (faces)
  (let ((faces (if (or (symbolp faces) (keywordp (car-safe faces))) (list faces) faces)) style)
    (unless (memq 'default faces) (setq faces (append faces '(default))))
    ;; Face lists put the highest-priority face first.
    (dolist (face (reverse faces))
      (when (or (facep face) (and (listp face) (keywordp (car-safe face))))
        (dolist (pair '((:family . family) (:height . size) (:foreground . color)
                        (:background . background) (:weight . weight) (:slant . slant)
                        (:underline . underline) (:strike-through . strike)))
          (let ((value (canvas-browser--attribute face (car pair))))
            (when (and value (not (eq value 'unspecified)))
              (when (symbolp value) (setq value (symbol-name value)))
              (setf (alist-get (cdr pair) style) value))))))
    style))

(defun canvas-browser--style (faces)
  "Resolve each repeated face combination once per display snapshot."
  (if canvas-browser-style-cache
      (or (gethash faces canvas-browser-style-cache)
          (let ((style (canvas-browser--style-uncached faces)))
            (puthash faces style canvas-browser-style-cache) style))
    (canvas-browser--style-uncached faces)))

(defun canvas-browser--display-style (faces display)
  "Retain inline vertical offsets, including Markdown footnotes and math."
  (let ((style (canvas-browser--style faces)))
    (if (and (eq (car-safe display) 'raise) (numberp (cadr display)))
        (cons (cons 'raise (cadr display)) style)
      style)))

(defun canvas-browser--overlays ()
  ;; Include zero-length before/after strings at BOL and EOF.
  ;; Newer Emacs omits empty overlays from `overlay-lists', but includes them
  ;; in `overlays-in' (including point-max).
  (let ((lists (overlay-lists)))
    (delete-dups (append (car lists) (cdr lists) (overlays-in (point-min) (point-max))))))

(defun canvas-browser--overlay-kind (overlay)
  (cond ((overlay-get overlay 'flash-kind)
         (concat "flash-" (symbol-name (overlay-get overlay 'flash-kind))))
        ((overlay-get overlay 'markdown-modern-type)
         (symbol-name (overlay-get overlay 'markdown-modern-type)))))

(defun canvas-browser--display-runs (string start end faces &optional decoration kind)
  "Keep display-string faces, source mappings, and the replacement cursor."
  (let (result)
    (dolist (run (append (canvas-browser--string-runs string faces) nil))
      (let* ((offset (alist-get 'start run)) (finish (alist-get 'end run))
             (mapped (get-text-property offset 'markdown-modern-source-position string))
             (cursor (and (not decoration) (<= start (point)) (< (point) end)
                          (get-text-property offset 'cursor string))))
        (setf (alist-get 'start run) (if (integerp mapped) mapped start)
              (alist-get 'end run) (if (integerp mapped) (min end (+ mapped (- finish offset))) end)
              (alist-get 'display run) t)
        (when decoration (setf (alist-get 'decoration run) t))
        (when kind (setf (alist-get 'overlayKind run) kind))
        (when cursor (setf (alist-get 'cursor run) t))
        (when (integerp mapped)
          (setf (alist-get 'sourceMap run)
                (vconcat (cl-loop for i from offset below finish
                                  collect (or (get-text-property i 'markdown-modern-source-position string) mapped)))))
        (push run result)))
    (nreverse result)))

(defun canvas-browser--image (spec)
  "Export the image object made by Markdown Modern, with its sizing limits."
  (let ((properties (cdr spec)))
    `((file . ,(or (plist-get properties :file) :null))
      (data . ,(if (stringp (plist-get properties :data))
                   (base64-encode-string (if (multibyte-string-p (plist-get properties :data))
                                             (encode-coding-string (plist-get properties :data) 'utf-8)
                                           (plist-get properties :data)) t) :null))
      (type . ,(symbol-name (or (plist-get properties :type) 'png)))
      (width . ,(or (plist-get properties :width) :null))
      (height . ,(or (plist-get properties :height) :null))
      (maxWidth . ,(or (plist-get properties :max-width) :null))
      (maxHeight . ,(or (plist-get properties :max-height) :null)))))

(defun canvas-browser--decorations (overlays position property)
  (cl-mapcan
   (lambda (overlay)
     (when (and (= position (if (eq property 'before-string) (overlay-start overlay) (overlay-end overlay)))
                (stringp (overlay-get overlay property)))
       (canvas-browser--display-runs (overlay-get overlay property) position position 'default t
                                     (canvas-browser--overlay-kind overlay))))
   overlays))

(defun canvas-browser--runs (buffer)
  "Serialize the actual display properties, with overlay face precedence."
  (with-current-buffer buffer
    (when (derived-mode-p 'markdown-modern-mode)
      (let* ((start (or canvas-browser-viewport-start (point-min)))
             (end (or canvas-browser-viewport-end
                      (save-excursion (goto-char start) (forward-line 60) (point))))
             (stamp (list (buffer-chars-modified-tick) (point) start end canvas-browser-table-columns)))
        (unless (equal stamp canvas-browser-fontify-stamp)
          (markdown-modern--update-reveal)
          ;; The browser reports the visible source bounds. Markdown Modern's
          ;; JIT callback expands these to complete tables, fences and images;
          ;; resource advice uses its returned bounds for Wiki image embeds.
          (markdown-modern--jit-fontify start end)
          (unless (<= start (point) end)
            (markdown-modern--jit-fontify (line-beginning-position) (line-end-position)))
          (setq canvas-browser-fontify-stamp stamp))))
    (let* ((limit (point-max))
           (canvas-browser-style-cache (or canvas-browser-style-cache (make-hash-table :test #'equal)))
           (all (sort (cl-remove-if
                       (lambda (o) (and (minibufferp)
                                        (or (eq o (bound-and-true-p vertico--candidates-ov))
                                            (eq o (bound-and-true-p vertico--count-ov)))))
                       (canvas-browser--overlays))
                      (lambda (a b) (> (canvas-browser--priority a) (canvas-browser--priority b)))))
           (boundaries (list (point-min) limit (min limit (point)) (min limit (1+ (point)))))
           (pos (point-min))
           (runs (list nil)) (tail runs))
      (cl-labels ((emit (&rest lists)
                    ;; Keep a tail pointer: repeatedly nconc'ing the full run
                    ;; list made serialization quadratic in document length.
                    (dolist (items lists)
                      (when items (setcdr tail items) (setq tail (last items))))))
	(when (and (mark t) (<= (mark t) limit)) (push (mark t) boundaries))
	(while (< pos limit)
          (setq pos (next-property-change pos nil limit)) (push pos boundaries))
	(save-excursion
          (goto-char (point-min))
          (while (< (point) limit) (forward-line 1) (push (min limit (point)) boundaries)))
	(dolist (overlay all)
          (when (and (<= (overlay-start overlay) limit) (>= (overlay-end overlay) (point-min)))
            (push (max (point-min) (overlay-start overlay)) boundaries)
            (push (min limit (overlay-end overlay)) boundaries)))
	(setq boundaries
              (let (previous unique)
		(dolist (position (sort boundaries #'<))
                  (unless (equal position previous) (push position unique))
                  (setq previous position))
		(nreverse unique)))
	(while boundaries
          (let* ((start (car boundaries)) (end (cadr boundaries))
		 (overlays (cl-remove-if-not (lambda (o) (and (<= (overlay-start o) start) (< start (overlay-end o)))) all))
		 (replacement (cl-find-if (lambda (o) (overlay-get o 'display)) overlays))
		 (display (if replacement (overlay-get replacement 'display) (get-text-property start 'display)))
		 (faces (append (cl-mapcan (lambda (o) (canvas-browser--faces (overlay-get o 'face))) overlays)
				(canvas-browser--faces (get-text-property start 'face))
				(canvas-browser--faces (get-text-property start 'font-lock-face)) '(default))))
            ;; An after-string belongs after the preceding range, before the
            ;; source character at this boundary, including zero-length labels.
            (emit (canvas-browser--decorations all start 'after-string)
                  (canvas-browser--decorations all start 'before-string))
            (when end
              (cond
               ((eq (car-safe display) 'image)
		(when (or (null replacement) (= start (overlay-start replacement)))
                  (emit (list `((start . ,start)
				(end . ,(if replacement (overlay-end replacement) end)) (text . "")
				(image . ,(canvas-browser--image display))
				(alt . ,(or (and replacement (overlay-get replacement 'help-echo)) ""))
				(display . t) (overlayKind . "image") (style . ,(canvas-browser--style faces)))))))
               ((stringp display)
		(when (or (null replacement) (= start (overlay-start replacement)))
                  (emit (canvas-browser--display-runs display start
						      (if replacement (overlay-end replacement) end) faces nil
						      (and replacement (canvas-browser--overlay-kind replacement))))))
               (t
		(emit (list `((start . ,start) (end . ,end)
                              (text . ,(if (get-char-property start 'invisible) "" (buffer-substring-no-properties start end)))
                              (overlayKind . ,(or (cl-some #'canvas-browser--overlay-kind overlays) :null))
                              (style . ,(canvas-browser--display-style faces display)))))))))
          (setq boundaries (cdr boundaries)))
	(vconcat (cdr runs))))))

(defun canvas-browser--lines (buffer)
  "Export source rows, real line-number settings, and full-width Hl-Line."
  (with-current-buffer buffer
    (let* ((limit (point-max))
           (current (line-number-at-pos (point) t))
           (number (line-number-at-pos (point-min) t))
           (numbers (and (bound-and-true-p display-line-numbers-mode) display-line-numbers))
           (highlight (or (and (bound-and-true-p hl-line-overlay) hl-line-overlay)
                          (and (bound-and-true-p global-hl-line-overlay) global-hl-line-overlay)))
           rows)
      (save-excursion
        (goto-char (point-min))
        (let ((more t))
          (while more
            (let* ((start (point)) (end (min limit (line-end-position)))
                   (lit (and (overlayp highlight) (eq (overlay-buffer highlight) buffer)
                             (<= (overlay-start highlight) start) (<= end (overlay-end highlight))
                             (or (< start (overlay-end highlight))
                                 (= start end (overlay-start highlight) (overlay-end highlight))))))
              (push `((start . ,start) (end . ,end) (number . ,number)
                      (label . ,(cond ((not numbers) :null)
                                      ((and (memq numbers '(relative visual)) (/= number current)) (abs (- number current)))
                                      (t number)))
                      (current . ,(if (= number current) t :false))
                      (highlight . ,(if lit (canvas-browser--style (overlay-get highlight 'face)) :null))) rows)
              (setq more (and (< end limit) (= (forward-line 1) 0)) number (1+ number))))))
      (vconcat (nreverse rows)))))

(defun canvas-browser--mode-line (buffer window)
  (with-current-buffer buffer
    (let* ((format mode-line-format)
           (tail (and (listp format) (memq 'mode-line-format-right-align format)))
           (left (if tail (cl-subseq format 0 (- (length format) (length tail))) format))
           (right (cdr tail)))
      ;; Formatting from a timer/minibuffer must retain the editing window's
      ;; active Evil badge, rather than treating every mode line as inactive.
      (cl-letf (((symbol-function 'mode-line-window-selected-p) (lambda () t)))
        `((left . ,(canvas-browser--string-runs (format-mode-line left nil window buffer) 'mode-line))
          (right . ,(canvas-browser--string-runs (format-mode-line right nil window buffer) 'mode-line)))))))

(defun canvas-browser--minibuffer (buffer)
  (with-current-buffer buffer
    (let* ((candidates (and (boundp 'vertico--candidates-ov) (overlayp vertico--candidates-ov)
                            (or (overlay-get vertico--candidates-ov 'before-string)
                                (overlay-get vertico--candidates-ov 'after-string))))
           (count (and (boundp 'vertico--count-ov) (overlayp vertico--count-ov)
                       (or (overlay-get vertico--count-ov 'before-string)
                           (overlay-get vertico--count-ov 'after-string)))))
      `((text . ,(buffer-substring-no-properties (point-min) (point-max)))
        (runs . ,(canvas-browser--runs buffer)) (point . ,(point))
        (promptEnd . ,(minibuffer-prompt-end))
        (count . ,(canvas-browser--string-runs count))
        (candidates . ,(canvas-browser--string-runs candidates))
        (total . ,(or (bound-and-true-p vertico--total) 0))
        (index . ,(if (boundp 'vertico--index) vertico--index -1))))))

(defun canvas-browser--search (buffer minibuffer)
  (with-current-buffer buffer
    (cond
     ((bound-and-true-p isearch-mode)
      `((kind . "isearch") (pattern . ,isearch-string)
        (forward . ,(if isearch-forward t :false))
        (regexp . ,(if isearch-regexp t :false))
        (success . ,(if isearch-success t :false))
        (prompt . ,(concat (if isearch-success "" "Failing ")
                           (if isearch-forward "I-search" "I-search backward")
                           (if isearch-regexp " regexp" "") ": " isearch-string))))
     ((and minibuffer (with-current-buffer minibuffer
                        (memq #'evil-ex-search-stop-session minibuffer-exit-hook)))
      `((kind . "evil") (pattern . ,(with-current-buffer minibuffer (minibuffer-contents-no-properties)))))
     (t :null))))

(defun canvas-browser--cursor (buffer)
  "Export the cursor Emacs/Evil actually selected, including its theme color."
  (with-current-buffer buffer
    (let* ((kind (if (consp cursor-type) (car cursor-type) cursor-type))
           (width (and (consp cursor-type) (numberp (cdr cursor-type)) (cdr cursor-type)))
           (color (or (frame-parameter nil 'cursor-color)
                      (canvas-browser--attribute 'cursor :background)
                      (canvas-browser--attribute 'default :foreground))))
      `((type . ,(cond ((null kind) "none") ((eq kind t) "box") (t (symbol-name kind))))
        (width . ,(or width 2)) (color . ,color)))))

(defun canvas-browser--palette ()
  "Provide colors for the whole browser surface, not just individual glyphs."
  `((default . ,(canvas-browser--style 'default))
    (modeLine . ,(canvas-browser--style 'mode-line))
    (headerLine . ,(canvas-browser--style 'header-line))
    (region . ,(canvas-browser--style 'region))
    (search . ,(canvas-browser--style 'minibuffer-prompt))
    (searchFail . ,(canvas-browser--style 'error))
    (lineNumber . ,(canvas-browser--style 'line-number))
    (lineNumberCurrent . ,(canvas-browser--style 'line-number-current-line))
    (table . ,(canvas-browser--style 'markdown-modern-table))))

(defun canvas-browser--snapshot ()
  (when (buffer-live-p canvas-browser-buffer)
    (let* ((canvas-browser-style-cache (make-hash-table :test #'equal))
           (mini (active-minibuffer-window))
           (active (and mini (window-buffer mini)))
           (window (or (get-buffer-window canvas-browser-buffer t) (selected-window)))
           (display-buffer (window-buffer (if (minibufferp (window-buffer (selected-window))) window (selected-window)))))
      (with-current-buffer canvas-browser-buffer
        `((op . "render") (sessionId . ,canvas-browser-session-id)
          (generation . ,canvas-browser-generation)
          (runs . ,(canvas-browser--runs display-buffer))
          (lines . ,(canvas-browser--lines display-buffer))
          (tableMode . ,(if (with-current-buffer display-buffer (bound-and-true-p markdown-modern-table-mode)) t :false))
          (point . ,(with-current-buffer display-buffer (point)))
          (mark . ,(with-current-buffer display-buffer (if (region-active-p) (mark) :null)))
          (mode . ,(symbol-name major-mode)) (evil . ,(symbol-name (or (bound-and-true-p evil-state) 'none)))
          (modified . ,(if (buffer-modified-p) t :false))
          (nativeWindows . ,(cl-count-if #'display-graphic-p (frame-list)))
          (configured . ,(if (and (featurep 'prot-modeline) (featurep 'general)) t :false))
          (themes . ,(vconcat (mapcar #'symbol-name custom-enabled-themes)))
          (palette . ,(canvas-browser--palette))
          (lineSpacing . ,(or line-spacing 0))
          (fontPixelScale . ,(if (eq system-type 'darwin) 1 (/ 96.0 72.0)))
          (cursor . ,(canvas-browser--cursor display-buffer))
          (modeLine . ,(canvas-browser--mode-line display-buffer window))
          (headerLine . ,(with-current-buffer display-buffer
                           (canvas-browser--string-runs (format-mode-line header-line-format nil window display-buffer) 'header-line)))
          (search . ,(canvas-browser--search display-buffer active))
          (message . ,(or canvas-browser-ui-error (current-message) ""))
          (messageRuns . ,(canvas-browser--string-runs (or canvas-browser-ui-error (current-message) "")))
          (minibuffer . ,(if active
                             (append (canvas-browser--minibuffer active)
                                     `((cursor . ,(canvas-browser--cursor active)))) :null)))))))

(defun canvas-browser--publish ()
  (when (and (not canvas-browser-publishing) canvas-browser-attached
             (process-live-p canvas-browser-client) (buffer-live-p canvas-browser-buffer))
    ;; Sending a large snapshot may wait for the Unix socket and service
    ;; timers. Nested 80ms publications could then starve the original send.
    (let ((canvas-browser-publishing t))
      (condition-case error
        (let ((snapshot (json-serialize (canvas-browser--snapshot))))
          (unless (equal snapshot canvas-browser-last-snapshot)
            (setq canvas-browser-last-snapshot snapshot)
            (process-send-string canvas-browser-client (concat snapshot "\n"))))
      (error (process-send-string canvas-browser-client
                                 (concat (json-serialize `((op . "error")
                                                          (sessionId . ,canvas-browser-session-id)
                                                          (generation . ,canvas-browser-generation)
                                                          (error . ,(error-message-string error)))) "\n")))))))

(defun canvas-browser--display-tick ()
  "Schedule the next snapshot after this one has finished.
Repeating timers try to catch up missed intervals. A large document taking
longer than 80ms to serialize must still leave time for Emacs input and IPC."
  (unwind-protect
      (canvas-browser--publish)
    (setq canvas-browser-timer (run-at-time 0.08 nil #'canvas-browser--display-tick))))

(defun canvas-browser--draft (&rest _)
  (when (and canvas-browser-directory (eq (current-buffer) canvas-browser-buffer))
    (write-region (point-min) (point-max) (expand-file-name "draft.md" canvas-browser-directory) nil 'silent)))
(defun canvas-browser-finish ()
  (interactive)
  (with-current-buffer canvas-browser-buffer (save-buffer))
  (with-temp-file (expand-file-name "result" canvas-browser-directory) (insert "done")))
(defun canvas-browser-cancel ()
  (interactive)
  (with-current-buffer canvas-browser-buffer (canvas-browser--draft))
  (with-temp-file (expand-file-name "result" canvas-browser-directory) (insert "cancel")))
(defun canvas-browser-confirm ()
  "Retain the table minor mode's C-c C-c binding inside table rows."
  (interactive)
  (if (and (bound-and-true-p markdown-modern-table-mode) (markdown-modern-table--at-point-p))
      (markdown-modern-table-align)
    (canvas-browser-finish)))
(define-minor-mode canvas-browser-mode "Browser-owned Emacs display."
  :keymap (let ((map (make-sparse-keymap)))
            (define-key map (kbd "C-c C-c") #'canvas-browser-confirm)
            (define-key map (kbd "C-c C-k") #'canvas-browser-cancel) map)
  (when (fboundp 'evil-make-intercept-map) (evil-make-intercept-map canvas-browser-mode-map)))

(defun canvas-browser--pause-buffer ()
  (when (buffer-live-p canvas-browser-buffer)
    (with-current-buffer canvas-browser-buffer
      (canvas-emacs-autosave-mode -1)
      (canvas-browser-mode -1)
      (remove-hook 'after-change-functions #'canvas-browser--draft t))))

(defun canvas-browser--apply-typography (typography)
  "Match Canvas text heights while preserving the user's fonts and theme.
This dedicated terminal process has no native font metrics. On macOS, Emacs
face heights use tenths of logical pixels, which is also the browser scale."
  (let ((body (alist-get 'bodyPx typography))
        (headings (append (alist-get 'headingPx typography) nil)))
    (unless (and (numberp body) (<= 4 body 256) (= (length headings) 6)
                 (cl-every (lambda (size) (and (numberp size) (<= 4 size 512))) headings))
      (error "Invalid Canvas typography"))
    (let ((scale (if (eq system-type 'darwin) 10.0 (/ 10.0 (/ 96.0 72.0)))))
      (dolist (face '(default variable-pitch fixed-pitch))
        (set-face-attribute face nil :height (max 1 (round (* body scale)))))
      (cl-loop for size in headings for level from 1 do
               (set-face-attribute (intern (format "markdown-modern-heading-%d" level))
                                   nil :height (max 1 (round (* size scale))))))
    (when (buffer-live-p canvas-browser-buffer)
      (with-current-buffer canvas-browser-buffer
        (setq canvas-browser-fontify-stamp nil)
        (markdown-modern-render--clear-all)
        (jit-lock-refontify)))))

(defun canvas-browser--open (message &optional preparing)
  "Load a node into the retained buffer, or prepare it detached and empty."
  (let* ((started (float-time))
         (directory (alist-get 'directory message))
         (file (expand-file-name "node.md" directory))
         (reused (and (buffer-live-p canvas-browser-buffer)
                      (equal (buffer-file-name canvas-browser-buffer) file)
                      (with-current-buffer canvas-browser-buffer
                        (and (derived-mode-p 'markdown-modern-mode)
                             (not (buffer-live-p markdown-modern--code-edit-buffer)))))))
    (when preparing
      (make-directory directory t)
      (unless (file-exists-p file) (with-temp-file file)))
    (canvas-browser--pause-buffer)
    (unless reused
      (when (buffer-live-p canvas-browser-buffer)
        (with-current-buffer canvas-browser-buffer (set-buffer-modified-p nil))
        (kill-buffer canvas-browser-buffer))
      (setq canvas-browser-buffer (find-file-noselect file)))
    (setq canvas-browser-directory directory
          canvas-browser-session-id (unless preparing (alist-get 'sessionId message))
          canvas-browser-generation (or (alist-get 'generation message) 0)
          canvas-browser-attached (not preparing)
          canvas-browser-last-snapshot nil
          canvas-browser-ui-error nil)
    (switch-to-buffer canvas-browser-buffer)
    (delete-other-windows)
    (with-current-buffer canvas-browser-buffer
      (if reused
          (let ((canvas-emacs-autosaving t) (inhibit-read-only t)
                (inhibit-modification-hooks t) (buffer-undo-list t))
            (markdown-modern-render--clear-all)
            (remove-overlays)
            (setq markdown-modern--revealed-region nil)
            ;; The runtime replaced its own snapshot, not a vault document.
            ;; Accept its mtime before editing to avoid a supersession prompt.
            (set-visited-file-modtime)
            (erase-buffer)
            (insert-file-contents file))
        (unless (derived-mode-p 'markdown-modern-mode) (markdown-modern-mode)))
      (setq-local canvas-emacs-resource-directory (or (alist-get 'baseDirectory message) directory)
                  canvas-emacs-resource-map (alist-get 'resources message)
                  markdown-modern-render--image-cache-dir (expand-file-name "images" directory)
                  canvas-browser-viewport-start nil canvas-browser-viewport-end nil
                  canvas-browser-fontify-stamp nil
                  backup-inhibited t auto-save-default nil
                  buffer-undo-list nil mark-ring nil mark-active nil)
      (set-marker (mark-marker) nil)
      (goto-char (point-min))
      (set-visited-file-modtime)
      (set-buffer-modified-p nil)
      (when (fboundp 'evil-normal-state) (evil-normal-state))
      (when (listp (alist-get 'typography message))
        (when (alist-get 'typography message)
          (canvas-browser--apply-typography (alist-get 'typography message)))
        )
      (jit-lock-refontify)
      (unless preparing
        (canvas-browser-mode 1)
        (canvas-emacs-autosave-mode 1)
        (add-hook 'after-change-functions #'canvas-browser--draft nil t)
        (canvas-browser--draft)))
    (let ((loaded (float-time)))
      (unless preparing (canvas-browser--publish))
      `((pid . ,(emacs-pid)) (nativeWindows . ,(cl-count-if #'display-graphic-p (frame-list)))
        (prepared . t) (reused . ,(if reused t :false))
        (timings . ((bufferMs . ,(* 1000 (- loaded started)))
                    (renderMs . ,(* 1000 (- (float-time) loaded)))
                    (totalMs . ,(* 1000 (- (float-time) started)))))))))

(defun canvas-browser--drain-request (client id &optional attempt)
  "Return to the command loop until already accepted keys have run."
  (if (and unread-command-events (< (or attempt 0) 80))
      (run-at-time 0.025 nil #'canvas-browser--drain-request client id (1+ (or attempt 0)))
    (let ((blocked (or unread-command-events (active-minibuffer-window) canvas-browser-character-input
                       (and (buffer-live-p canvas-browser-buffer)
                            (with-current-buffer canvas-browser-buffer (bound-and-true-p isearch-mode))))))
      (when (process-live-p client)
        (process-send-string client
                             (concat (json-serialize
                                      (if blocked
                                          `((id . ,id) (error . "Finish or cancel the active Emacs prompt before switching Canvas nodes"))
                                        `((id . ,id) (value . t)))) "\n"))))))

(defun canvas-browser--insert-text ()
  (interactive)
  (let ((text (pop canvas-browser-text-queue)))
    (when text
      (undo-boundary)
      (if (bound-and-true-p isearch-mode) (isearch-yank-string text) (insert-for-yank text))
      (undo-boundary))))
(define-key special-event-map [canvas-browser-insert-text] #'canvas-browser--insert-text)

(defun canvas-browser--prompt-active-p ()
  "Preloading must never replace an active command reader or editing session."
  (or (active-minibuffer-window) canvas-browser-character-input unread-command-events
      (and (buffer-live-p canvas-browser-buffer)
           (with-current-buffer canvas-browser-buffer (bound-and-true-p isearch-mode)))))

(defun canvas-browser--dispatch (message &optional client)
  (pcase (alist-get 'op message)
    ("prepare"
     (if (or canvas-browser-attached (canvas-browser--prompt-active-p))
         '((deferred . t))
       (canvas-browser--open message t)))
    ("open" (canvas-browser--open message))
    ("typography"
     (if (canvas-browser--prompt-active-p)
         '((deferred . t))
       (canvas-browser--apply-typography (alist-get 'typography message))
       (setq canvas-browser-last-snapshot nil)
       (canvas-browser--publish)
       '((applied . t))))
    ("refresh" (setq canvas-browser-last-snapshot nil) (canvas-browser--publish) t)
    ("drain"
     (canvas-browser--drain-request client (alist-get 'id message))
     'canvas-browser-deferred)
    ("detach"
     (when (buffer-live-p canvas-browser-buffer)
       (with-current-buffer canvas-browser-buffer (canvas-browser--draft)))
     (canvas-browser--pause-buffer)
     (setq canvas-browser-attached nil canvas-browser-session-id nil canvas-browser-last-snapshot nil)
     t)
    ("close"
     (when (buffer-live-p canvas-browser-buffer)
       (with-current-buffer canvas-browser-buffer
         (canvas-browser--draft) (set-buffer-modified-p nil))
       (kill-buffer canvas-browser-buffer))
     (canvas-browser--pause-buffer)
     (setq canvas-browser-buffer nil canvas-browser-directory nil canvas-browser-attached nil
           canvas-browser-session-id nil canvas-browser-last-snapshot nil)
     t)
    ("finish" (canvas-browser-finish) t)
    ("copy"
     (setq canvas-browser-copy-queue (append canvas-browser-copy-queue (list message))
           unread-command-events (append unread-command-events (list 'canvas-browser-copy))) t)
    ("key"
     (setq canvas-browser-ui-error nil)
     (setq unread-command-events
           (append unread-command-events
                   (if (and canvas-browser-character-input (equal (alist-get 'key message) "<escape>"))
                       (list 27) (append (read-kbd-macro (alist-get 'key message) t) nil)))) t)
    ("text"
     (setq canvas-browser-ui-error nil)
     (cond
      (canvas-browser-character-input
       (setq unread-command-events (append unread-command-events (string-to-list (alist-get 'text message)))))
      ((bound-and-true-p isearch-mode)
       (isearch-yank-string (alist-get 'text message)))
      (t (setq canvas-browser-text-queue (append canvas-browser-text-queue (list (alist-get 'text message)))
               unread-command-events (append unread-command-events (list 'canvas-browser-insert-text))))) t)
    ("point"
     (with-current-buffer canvas-browser-buffer
       (goto-char (min (point-max) (max (point-min) (alist-get 'point message))))
       (when (alist-get 'mark message)
         (set-mark (min (point-max) (max (point-min) (alist-get 'mark message))))
         (setq mark-active t deactivate-mark nil))
       (when (bound-and-true-p hl-line-mode) (hl-line-highlight))
       (when (bound-and-true-p global-hl-line-mode) (global-hl-line-highlight))) t)
    ("resize"
     (setq canvas-browser-table-columns (or (alist-get 'tableColumns message) canvas-browser-table-columns)) t)
    ("viewport"
     (with-current-buffer canvas-browser-buffer
       (setq canvas-browser-viewport-start (min (point-max) (max (point-min) (alist-get 'start message)))
             canvas-browser-viewport-end (min (point-max) (max canvas-browser-viewport-start (alist-get 'end message))))) t)
    (_ (error "Unsupported browser input operation"))))

(defun canvas-browser--filter (client chunk)
  (let ((pending (concat (or (process-get client :pending) "") chunk)))
    (while (string-match "\n" pending)
      (let* ((end (match-beginning 0)) (line (substring pending 0 end))
             (message (json-parse-string line :object-type 'alist))
             (response (condition-case error
                           `((id . ,(alist-get 'id message)) (value . ,(canvas-browser--dispatch message client)))
                         (error `((id . ,(alist-get 'id message)) (error . ,(error-message-string error)))))))
        (setq pending (substring pending (1+ end)))
        (unless (eq (alist-get 'value response) 'canvas-browser-deferred)
          (process-send-string client (concat (json-serialize response) "\n")))))
    (process-put client :pending pending)))

(when (getenv "CANVAS_BROWSER_SOCKET")
  (let* ((socket (getenv "CANVAS_BROWSER_SOCKET"))
	 (server (make-network-process
                  :name "canvas-browser" :family 'local :service socket :server t :noquery t
                  :coding 'utf-8-unix
                  :log (lambda (_server client _message)
			 (set-process-coding-system client 'utf-8-unix 'utf-8-unix)
			 (set-process-query-on-exit-flag client nil)
			 (setq canvas-browser-client client)
			 (set-process-filter client #'canvas-browser--filter)))))
    (set-file-modes socket #o600)
    (setq canvas-browser-timer (run-at-time 0.1 nil #'canvas-browser--display-tick))))
(provide 'canvas-browser)

(defun canvas-browser--read-character (original &rest args)
  (let ((canvas-browser-character-input t)) (apply original args)))
(dolist (reader '(read-char read-char-exclusive))
  (advice-add reader :around #'canvas-browser--read-character))
(advice-add 'markdown-modern-render--table-display-width :override
            (lambda () (max 20 canvas-browser-table-columns)))

(defun canvas-browser--flash-viewport (original &rest args)
  "Let Flash use the browser's visible source range, rather than the PTY page."
  (let ((start-function (symbol-function 'window-start))
        (end-function (symbol-function 'window-end)))
    (cl-letf (((symbol-function 'window-start)
               (lambda (&optional window)
                 (let ((buffer (window-buffer window)))
                   (or (and (eq buffer canvas-browser-buffer)
                            (buffer-local-value 'canvas-browser-viewport-start buffer))
                       (funcall start-function window)))))
              ((symbol-function 'window-end)
               (lambda (&optional window update)
                 (let ((buffer (window-buffer window)))
                   (or (and (eq buffer canvas-browser-buffer)
                            (buffer-local-value 'canvas-browser-viewport-end buffer))
                       (funcall end-function window update))))))
      (apply original args))))
(with-eval-after-load 'flash
  (dolist (function '(flash-search flash-highlight-update))
    (advice-add function :around #'canvas-browser--flash-viewport)))
