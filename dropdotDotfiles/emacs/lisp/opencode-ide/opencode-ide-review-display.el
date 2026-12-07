;;; opencode-ide-review-display.el --- Aligned editable review panes -*- lexical-binding: t; -*-

(require 'cl-lib)
(require 'ediff)
(require 'pixel-scroll)
(require 'face-remap)
(require 'opencode-ide-core)
(require 'opencode-ide-diff-colors)
(declare-function evil--get-scroll-count "evil-commands" (count))
(declare-function evil-visual-contract-region "evil-states" ())
(declare-function evil-visual-refresh "evil-states" (&optional mark point type &rest properties))
(declare-function evil-visual-highlight "evil-states" (&optional arg))

(defgroup opencode-ide-review-display nil
  "Presentation of OpenCode-owned Ediff reviews."
  :group 'opencode-ide)
(defcustom opencode-ide-review-display-enabled t
  "Enable aligned, synchronized panes for newly opened OpenCode reviews."
  :type 'boolean :group 'opencode-ide-review-display)
(defface opencode-ide-review-filler
  '((t (:inherit shadow)))
  "Face used for the empty side of a reviewed change."
  :group 'opencode-ide-review-display)

(cl-defstruct (opencode-ide-review-display-state
               (:constructor opencode-ide-review-display--make))
  control buffers windows saved overlays blocks heights stamps geometry
  timer scroll-timer dirty generation busy enabled images)
(defvar opencode-ide-review-display--reviews nil)
(defvar opencode-ide-review-display--refreshing nil)
(defvar opencode-ide-review-display--scaling nil)
(defvar-local opencode-ide-review-display--state nil)
(defvar-local opencode-ide-review-display--states nil)
(defvar-local opencode-ide-review-display--owned nil)
(defvar-local opencode-ide-review-display--controls nil)

(defvar opencode-ide-review-display--filler-map
  (let ((map (make-sparse-keymap)))
    (dolist (event '(down-mouse-1 mouse-1 drag-mouse-1
                     double-down-mouse-1 double-mouse-1
                     triple-down-mouse-1 triple-mouse-1))
      (define-key map (vector event) #'opencode-ide-review-display--click-filler))
    map)
  "Mouse bindings for display-only padding, which has no text position.")

(defun opencode-ide-review-display--click-filler (event)
  "Focus EVENT's review pane at its filler anchor or nearby real text.
An image in a before-string can have a nil `posn-point'.  Do not pass that
position to Evil's text-drag handler or treat it as a click in the echo area.
Fringe clicks use their associated text position; unidentified areas without
an anchor select the pane while preserving its point."
  (interactive "e")
  (let* ((posn (event-start event))
         (window (posn-window posn))
         (string (posn-string posn))
         (anchor (and (consp string) (stringp (car string))
                      (integerp (cdr string)) (<= 0 (cdr string))
                      (< (cdr string) (length (car string)))
                      (get-text-property (cdr string) 'opencode-review-position (car string)))))
    (when (and (window-live-p window)
               (cl-some
                (lambda (control)
                  (and (buffer-live-p control)
                       (with-current-buffer control
                         (memq (window-buffer window) (list ediff-buffer-A ediff-buffer-B)))))
                (buffer-local-value 'opencode-ide-review-display--controls (window-buffer window))))
      (select-window window)
      (deactivate-mark)
      (let ((position (or anchor (posn-point posn))))
        (when (integer-or-marker-p position)
          (goto-char (max (point-min) (min position (point-max)))))))))

(defun opencode-ide-review-display--echo-messages (original &rest arguments)
  "Keep echo-area mouse clicks from replacing visible comparison panes.
Keyboard and programmatic requests for the message log still call ORIGINAL
with ARGUMENTS.  Only an inactive echo-area click in a frame with a visible
owned comparison is ignored."
  (let* ((event (and (eq this-command 'view-echo-area-messages)
                     (mouse-event-p last-input-event) last-input-event))
         (window (and event (posn-window (event-start event)))))
    (unless (and (window-live-p window) (window-minibuffer-p window)
                 (not (active-minibuffer-window))
                 (cl-some
                  (lambda (state)
                    (let ((control (opencode-ide-review-display-state-control state)))
                      (and (buffer-live-p control)
                           (get-buffer-window control (window-frame window))
                           (opencode-ide-review-display--windows state))))
                  opencode-ide-review-display--reviews))
      (apply original arguments))))

(defun opencode-ide-review-display--sync-zoom (&rest _)
  "Match text zoom across this buffer's owned comparison panes.
Follow shared source buffers transitively, without touching control panels
or unrelated Ediff sessions.  Ownership persists while alignment is disabled."
  (when (and opencode-ide-review-display--controls
             (not opencode-ide-review-display--scaling))
    (let ((opencode-ide-review-display--scaling t)
          (source (current-buffer))
          (amount (if text-scale-mode text-scale-mode-amount 0))
          (step text-scale-mode-step)
          (pending (list (current-buffer))) seen states)
      (while pending
        (let ((buffer (pop pending)))
          (unless (memq buffer seen)
            (push buffer seen)
            (with-current-buffer buffer
              (dolist (control opencode-ide-review-display--controls)
                (when (buffer-live-p control)
                  (with-current-buffer control
                    (when (and opencode-ide-review-display--owned
                               (memq buffer (list ediff-buffer-A ediff-buffer-B)))
                      (dolist (peer (list ediff-buffer-A ediff-buffer-B))
                        (when (and (buffer-live-p peer) (not (memq peer seen)))
                          (push peer pending)))))))
              (setq states (append opencode-ide-review-display--states states))))))
      ;; A control buffer also has ownership references, but is not a pane.
      (when (cdr seen)
        (dolist (buffer (delq source seen))
          (with-current-buffer buffer
            ;; Preserve a buffer's configured zoom step while matching its
            ;; actual scale factor, including fractional pinch zoom levels.
            (text-scale-set (* amount (/ (log step) (log text-scale-mode-step))))))
        (dolist (state (delete-dups states))
          (opencode-ide-review-display--schedule state))))))

(define-minor-mode opencode-ide-review-display--keys-mode
  "Keep review commands available even when alignment is disabled."
  :keymap (let ((map (make-sparse-keymap)))
            (define-key map (kbd "C-c C-l") #'opencode-ide-review-display-toggle)
            map))

;; Emacs can prefix clicks on graphical padding with an area event, even
;; `nil'.  Bind the whole sequence, including while the control panel is
;; selected.  Ordinary text mouse bindings remain Evil's/Emacs's own.
;; Update existing maps on reload too: live overlay strings retain their map.
(dolist (map (list opencode-ide-review-display--keys-mode-map
                   opencode-ide-review-display--filler-map))
  (dolist (area '(nil left-fringe right-fringe))
    (dolist (event '(down-mouse-1 mouse-1 drag-mouse-1
                     double-down-mouse-1 double-mouse-1
                     triple-down-mouse-1 triple-mouse-1))
      (define-key map (vector area event) #'opencode-ide-review-display--click-filler))))

(defun opencode-ide-review-display--registered-controls ()
  "Find live two-pane controls in OpenCode sessions' active diff registries."
  (let (controls)
    (maphash
     (lambda (_ session)
       (when-let* ((diffs (opencode-ide-mcp-session-active-diffs session)))
         (maphash
          (lambda (_ info)
            (let ((control (alist-get 'control-buffer info))
                  (left (alist-get 'buffer-A info)) (right (alist-get 'buffer-B info)))
              (when (and (buffer-live-p control) (buffer-live-p left) (buffer-live-p right)
                         (with-current-buffer control
                           (and (eq major-mode 'ediff-mode) (not ediff-3way-job)
                                (eq ediff-buffer-A left) (eq ediff-buffer-B right))))
                (cl-pushnew control controls)))) diffs)))
     opencode-ide-mcp--sessions)
    controls))

(defun opencode-ide-review-display--recover (&rest _)
  "Attach registered reviews after startup, window restoration, or code reload."
  (dolist (control (opencode-ide-review-display--registered-controls))
    (opencode-ide-review-display-attach control)))

(defun opencode-ide-review-display--control ()
  "Resolve this buffer's review, recovering ownership from active diffs."
  (let* ((buffer (current-buffer))
         (state (opencode-ide-review-display--current))
         (controls (delete-dups
                    (append (and state (list (opencode-ide-review-display-state-control state)))
                            opencode-ide-review-display--controls
                            (opencode-ide-review-display--registered-controls))))
         (matches (cl-remove-if-not
                   (lambda (control)
                     (and (buffer-live-p control)
                          (with-current-buffer control
                            (memq buffer (list control ediff-buffer-A ediff-buffer-B))))) controls)))
    (or (cl-find-if (lambda (control)
                      (with-current-buffer control
                        (memq (selected-window) (list ediff-window-A ediff-window-B)))) matches)
        (car matches))))

(defun opencode-ide-review-display--clear (state)
  "Remove STATE's visual padding without changing buffer contents."
  (dolist (overlay (opencode-ide-review-display-state-overlays state))
    (when (overlayp (overlay-get overlay 'opencode-review-replacement))
      (delete-overlay (overlay-get overlay 'opencode-review-replacement)))
    (delete-overlay overlay))
  (setf (opencode-ide-review-display-state-overlays state) nil))

(defun opencode-ide-review-display--windows (state)
  "Locate the two visible comparison windows belonging to STATE."
  (let ((control (opencode-ide-review-display-state-control state)))
    (when (buffer-live-p control)
      (with-current-buffer control
        (let ((windows (list ediff-window-A ediff-window-B)))
          (when (cl-every #'window-live-p windows)
            (when (cl-every #'identity
                           (cl-mapcar (lambda (window buffer) (eq (window-buffer window) buffer))
                                      windows (opencode-ide-review-display-state-buffers state)))
              windows)))))))

(defun opencode-ide-review-display--geometry (windows)
  "Return the display metrics that affect wrapping in WINDOWS."
  (mapcar (lambda (window)
            (list window (window-body-width window t) (window-body-height window t)
                  (window-hscroll window) (frame-char-height (window-frame window))
                  (face-attribute 'default :font (window-frame window))
                  (with-current-buffer (window-buffer window)
                    (list text-scale-mode-amount face-remapping-alist (buffer-modified-tick) tab-width word-wrap line-spacing
                          display-line-numbers display-line-numbers-width)))) windows))

(defun opencode-ide-review-display--height (window start end &optional partial)
  "Measure rendered pixels between logical boundaries START and END in WINDOW."
  (if (= start end) 0
    (let ((vscroll (window-vscroll window t)) (start-position (window-start window)))
      (unwind-protect
          (progn
            (unless (zerop vscroll) (set-window-vscroll window 0 t))
            (cdr (window-text-pixel-size
                  window start end nil nil nil
                  (or partial (with-current-buffer (window-buffer window)
                                (save-excursion (goto-char end) (bolp)))))))
        (unless (zerop vscroll)
          (set-window-start window start-position t)
          (set-window-vscroll window vscroll t))))))

(defun opencode-ide-review-display--align-lines (buffers region)
  "Split changed REGION into corresponding lines in BUFFERS.
Use indentation-independent similarity so inserted wrappers do not shift
the body.  Bound the quadratic work for very large changed regions."
  (let* ((lines
          (cl-loop for buffer in buffers for side in '(0 2)
                   collect
                   (with-current-buffer buffer
                     (save-excursion
                       (goto-char (nth side region))
                       (let ((end (nth (1+ side) region)) result)
                         (while (< (point) end)
                           (let ((start (point)))
                             (forward-line 1)
                             (goto-char (min end (point)))
                             (push (list start (point)
                                         (string-trim (buffer-substring-no-properties start (point))))
                                   result)))
                         (vconcat (nreverse result)))))))
         (a (car lines)) (b (cadr lines))
         (n (length a)) (m (length b)))
    (if (> (* n m) 40000) (list region)
      (let ((cost (make-vector (1+ n) nil))
            (steps (make-vector (1+ n) nil)))
        (dotimes (i (1+ n))
          (aset cost i (make-vector (1+ m) 0.0))
          (aset steps i (make-vector (1+ m) nil))
          (aset (aref cost i) 0 (float i)))
        (dotimes (j (1+ m)) (aset (aref cost 0) j (float j)))
        (dotimes (i n)
          (dotimes (j m)
            (let* ((x (nth 2 (aref a i))) (y (nth 2 (aref b j)))
                   (distance (/ (float (string-distance x y)) (max 1 (length x) (length y))))
                   (pair (+ (aref (aref cost i) j)
                            (if (> distance 0.65) 2.1 (* 2 distance))))
                   (delete (+ 1 (aref (aref cost i) (1+ j))))
                   (insert (+ 1 (aref (aref cost (1+ i)) j))))
              (aset (aref cost (1+ i)) (1+ j) (min pair delete insert))
              (aset (aref steps (1+ i)) (1+ j)
                    (cond ((<= pair (min delete insert)) 'pair)
                          ((<= delete insert) 'delete) (t 'insert))))))
        (let ((i n) (j m) result)
          (while (or (> i 0) (> j 0))
            (let* ((step (cond ((zerop i) 'insert) ((zerop j) 'delete)
                               (t (aref (aref steps i) j))))
                   (left (unless (eq step 'insert) (aref a (1- i))))
                   (right (unless (eq step 'delete) (aref b (1- j))))
                   (ap (if (< i n) (car (aref a i)) (nth 1 region)))
                   (bp (if (< j m) (car (aref b j)) (nth 3 region))))
              (push (list (if left (car left) ap) (if left (cadr left) ap)
                          (if right (car right) bp) (if right (cadr right) bp)) result)
              (when left (cl-decf i))
              (when right (cl-decf j))))
          ;; Keep consecutive insertions/deletions in one filler overlay.
          (let (merged)
            (dolist (row result)
              (let ((previous (car merged)))
                (if (and previous
                         (= (nth 1 previous) (nth 0 row))
                         (= (nth 3 previous) (nth 2 row))
                         (or (and (= (nth 0 previous) (nth 1 previous))
                                  (= (nth 0 row) (nth 1 row)))
                             (and (= (nth 2 previous) (nth 3 previous))
                                  (= (nth 2 row) (nth 3 row)))))
                    (setcar merged (list (nth 0 previous) (nth 1 row)
                                         (nth 2 previous) (nth 3 row)))
                  (push row merged))))
            (nreverse merged)))))))

(defun opencode-ide-review-display--regions (state)
  "Partition STATE into corresponding unchanged lines and changed regions."
  (with-current-buffer (opencode-ide-review-display-state-control state)
    (let* ((buffers (opencode-ide-review-display-state-buffers state))
           (positions (mapcar (lambda (buffer) (with-current-buffer buffer (point-min))) buffers))
           (ends (mapcar (lambda (buffer) (with-current-buffer buffer (point-max))) buffers))
           regions)
      (cl-labels
          ((unchanged (limits)
             (while (or (< (car positions) (car limits)) (< (cadr positions) (cadr limits)))
               (let ((next (cl-mapcar
                            (lambda (buffer position limit)
                              (with-current-buffer buffer
                                (save-excursion (goto-char position) (forward-line 1)
                                                (min limit (point))))) buffers positions limits)))
                 (push (list (car positions) (car next) (cadr positions) (cadr next)) regions)
                 (setq positions next)))))
        (dotimes (index (length ediff-difference-vector-A))
          (let ((left (aref (aref ediff-difference-vector-A index) 0))
                (right (aref (aref ediff-difference-vector-B index) 0)))
            (when (and (overlay-buffer left) (overlay-buffer right))
              (unchanged (list (overlay-start left) (overlay-start right)))
              (dolist (region (opencode-ide-review-display--align-lines
                              buffers (list (overlay-start left) (overlay-end left)
                                            (overlay-start right) (overlay-end right))))
                (push region regions))
              (setq positions (list (overlay-end left) (overlay-end right))))))
        (unchanged ends))
      (nreverse regions))))

(defun opencode-ide-review-display--line-spacing (window)
  "Return WINDOW's buffer or frame line spacing in pixels."
  (let ((spacing (with-current-buffer (window-buffer window)
                   (or line-spacing (frame-parameter (window-frame window) 'line-spacing) 0))))
    (if (floatp spacing) (truncate (* spacing (frame-char-height (window-frame window))))
      spacing)))

(defun opencode-ide-review-display--image (state window height)
  "Return STATE's cached hatch tile for WINDOW and HEIGHT pixels."
  (when (and (display-graphic-p (window-frame window)) (image-type-available-p 'svg))
    (let* (;; Overlay-string newlines retain the buffer's line spacing.
           ;; Include that spacing in the row budget, not in the SVG too.
           (height (max 1 (- height (opencode-ide-review-display--line-spacing window))))
           (width (opencode-ide-review-display--width window t))
           (foreground (opencode-ide-review-display--color
                        (face-foreground 'opencode-ide-review-filler (window-frame window) t) window "#707070"))
           (key (list width height foreground))
           (cache (opencode-ide-review-display-state-images state)))
      (or (gethash key cache)
          (puthash key
                   (create-image
                    (format "<svg xmlns='http://www.w3.org/2000/svg' width='%d' height='%d'><defs><pattern id='h' width='8' height='8' patternUnits='userSpaceOnUse'><path d='M-2,2 L2,-2 M0,8 L8,0 M6,10 L10,6' fill='none' stroke='%s' stroke-opacity='.4'/></pattern></defs><rect width='100%%' height='100%%' fill='url(#h)'/></svg>"
                            width height foreground)
                    'svg t :ascent 'center :scale 1)
                   cache)))))

(defun opencode-ide-review-display--color (color window fallback)
  "Translate Emacs COLOR to an SVG color in WINDOW, or return FALLBACK."
  (if-let* ((components (and color (ignore-errors (color-values color (window-frame window))))))
      (apply #'format "#%02x%02x%02x" (mapcar (lambda (component) (ash component -8)) components))
    fallback))

(defun opencode-ide-review-display--width (window &optional pixels)
  "Return WINDOW's filler width, excluding line numbers and continuation space."
  (let ((width (- (window-body-width window t)
                  (with-selected-window window (line-number-display-width t))
                  (frame-char-width (window-frame window)))))
    (max 1 (if pixels width (/ width (frame-char-width (window-frame window)))))))

(defun opencode-ide-review-display--padding (state window position height top)
  "Add HEIGHT pixels of filler before POSITION, starting at aligned TOP."
  (when (> height 0)
    (let* ((remaining height) (offset 0) strings
           (row-height (max 1 (+ (frame-char-height (window-frame window))
                                (opencode-ide-review-display--line-spacing window))))
           ;; Spread any remainder across the rows.  A tiny final SVG still
           ;; occupies a font-height row, so it must not get its own newline.
           (rows (max 1 (/ height row-height))))
      (while (> remaining 0)
        (let* ((size (ceiling remaining rows))
               (image (opencode-ide-review-display--image state window size))
               (text (if image (copy-sequence " \n")
                       (concat (make-string (opencode-ide-review-display--width window) ?░) "\n"))))
          (add-text-properties
           0 (length text)
           (list 'keymap opencode-ide-review-display--filler-map
                 'pointer 'arrow
                 'help-echo (and (fboundp 'opencode-ide-review-actions--help)
                                       #'opencode-ide-review-actions--help)
                 'opencode-review-position position
                 'opencode-review-y (+ top offset) 'opencode-review-height size
                 'face (if image '(:height 1) 'opencode-ide-review-filler)
                 'line-height (list size) 'line-spacing 0) text)
          (when image (put-text-property 0 1 'display image text))
          (push text strings)
          (cl-incf offset size) (cl-decf remaining size) (cl-decf rows)))
      (with-current-buffer (window-buffer window)
        (let* ((overlay (make-overlay position position nil nil t))
               (string (apply #'concat (nreverse strings)))
               (prefix (save-excursion (goto-char position) (unless (bolp) "\n"))))
          (overlay-put overlay 'window window)
          (overlay-put overlay 'priority 100)
          (overlay-put overlay 'before-string (concat prefix string))
          (overlay-put overlay 'opencode-review-prefix prefix)
          (overlay-put overlay 'opencode-review-string string)
          (overlay-put overlay 'opencode-review-top top)
          (overlay-put overlay 'opencode-review-end (+ top height))
          (overlay-put overlay 'opencode-review-filler t)
          (when (fboundp 'opencode-ide-review-actions--help)
            (overlay-put overlay 'help-echo #'opencode-ide-review-actions--help))
          (push overlay (opencode-ide-review-display-state-overlays state)))))))

(defun opencode-ide-review-display--revision (state)
  "Return the contents revisions of STATE's comparison buffers."
  (mapcar (lambda (buffer) (with-current-buffer buffer (buffer-chars-modified-tick)))
          (opencode-ide-review-display-state-buffers state)))

(defun opencode-ide-review-display--views (state windows)
  "Capture WINDOWS' text anchors and offsets inside STATE's virtual gaps."
  (mapcar
   (lambda (window)
     (let* ((position (window-start window))
            (gap (cl-find-if (lambda (overlay) (and (eq window (overlay-get overlay 'window))
                                                   (or (= position (overlay-start overlay))
                                                       (when-let* ((replacement (overlay-get overlay 'opencode-review-replacement)))
                                                         (= position (overlay-start replacement))))
                                                   (overlay-get overlay 'opencode-review-clipped)))
                             (opencode-ide-review-display-state-overlays state))))
       (list (if gap (overlay-start gap) position) (window-vscroll window t) (window-point window)
             (and gap (- (opencode-ide-review-display--coordinate state window)
                         (overlay-get gap 'opencode-review-top)))))) windows))

(defun opencode-ide-review-display--rebuild (state &optional views)
  "Rebuild STATE's display-only alignment using Ediff's current differences."
  (when-let* ((windows (opencode-ide-review-display--windows state)))
    (let ((revision (opencode-ide-review-display--revision state))
          (anchors (or views (opencode-ide-review-display--views state windows)))
          (top 0) blocks)
      (opencode-ide-review-display--clear state)
      (dolist (region (opencode-ide-review-display--regions state))
        (let* ((left (opencode-ide-review-display--height (car windows) (nth 0 region) (nth 1 region)))
               (right (opencode-ide-review-display--height (cadr windows) (nth 2 region) (nth 3 region)))
               (height (max left right)))
          (push (append region (list top left right height)) blocks)
          (cl-incf top height)))
      (when (equal revision (opencode-ide-review-display--revision state))
        (setf (opencode-ide-review-display-state-blocks state) (nreverse blocks)
              (opencode-ide-review-display-state-windows state) windows
              (opencode-ide-review-display-state-heights state) top
              (opencode-ide-review-display-state-geometry state) (opencode-ide-review-display--geometry windows))
        (dolist (block (opencode-ide-review-display-state-blocks state))
          (opencode-ide-review-display--padding state (car windows) (nth 1 block)
                                               (- (nth 7 block) (nth 5 block)) (+ (nth 4 block) (nth 5 block)))
          (opencode-ide-review-display--padding state (cadr windows) (nth 3 block)
                                               (- (nth 7 block) (nth 6 block)) (+ (nth 4 block) (nth 6 block))))
        (cl-mapc (lambda (window anchor)
                   (let ((gap (and (nth 3 anchor)
                                   (cl-find-if (lambda (overlay)
                                                 (and (eq window (overlay-get overlay 'window))
                                                      (= (car anchor) (overlay-start overlay))))
                                               (opencode-ide-review-display-state-overlays state)))))
                     (if gap
                         (opencode-ide-review-display--goto state window
                          (min (1- (overlay-get gap 'opencode-review-end))
                               (+ (overlay-get gap 'opencode-review-top) (nth 3 anchor))))
                       (set-window-start window (car anchor) t)
                       (set-window-vscroll window (cadr anchor) t)
                       (set-window-point window (nth 2 anchor))))) windows anchors)
        (setf (opencode-ide-review-display-state-stamps state) nil)))))

(defun opencode-ide-review-display--coordinate (state window)
  "Return the aligned pixel coordinate at WINDOW's upper text edge."
  (let* ((clipped (cl-find-if
                   (lambda (overlay)
                     (and (eq window (overlay-get overlay 'window))
                          (overlay-get overlay 'opencode-review-clipped)
                          (= (window-start window)
                             (if-let* ((replacement (overlay-get overlay 'opencode-review-replacement)))
                                 (overlay-start replacement) (overlay-start overlay)))))
                   (opencode-ide-review-display-state-overlays state)))
         (header (+ (window-header-line-height window) (window-tab-line-height window)))
         (position (posn-at-x-y 1 (1+ header) window))
         (string (and position (posn-string position)))
         (filler (and string (get-text-property (cdr string) 'opencode-review-y (car string))))
         (offset (and position (cdr (posn-object-x-y position)))))
    ;; Sampling a glyph one pixel below the top can hit the next row when
    ;; only a one-pixel slice remains, especially in the line-number gutter.
    (if (or clipped filler)
        (if clipped (+ (overlay-get clipped 'opencode-review-clipped-top) (window-vscroll window t))
          (+ filler (max 0 (1- (or offset 1)))))
      (let* ((side (if (eq window (car (opencode-ide-review-display-state-windows state))) 0 2))
             (point (or (and position (integerp (posn-point position)) (posn-point position)) (window-start window)))
             (block (cl-find-if (lambda (item) (and (<= (nth side item) point) (< point (nth (1+ side) item))))
                               (opencode-ide-review-display-state-blocks state))))
        (if block
            (+ (nth 4 block)
               (opencode-ide-review-display--measure state window (nth side block) point t)
               (1- (or offset 1)))
          0)))))

(defun opencode-ide-review-display--stamp (window)
  "Identify WINDOW's current viewport, including its overlay-string position."
  (let* ((position (posn-at-x-y 1 (1+ (+ (window-header-line-height window) (window-tab-line-height window))) window))
         (string (and position (posn-string position))))
    (list (window-start window) (window-vscroll window t)
          (and string (get-text-property (cdr string) 'opencode-review-y (car string)))
          (and position (posn-object-x-y position)))))

(defun opencode-ide-review-display--unclip (state window)
  "Restore the full filler strings in WINDOW before choosing a new viewport."
  (dolist (overlay (opencode-ide-review-display-state-overlays state))
    (when (and (eq window (overlay-get overlay 'window)) (overlay-get overlay 'opencode-review-clipped))
      (when (overlayp (overlay-get overlay 'opencode-review-replacement))
        (delete-overlay (overlay-get overlay 'opencode-review-replacement))
        (overlay-put overlay 'opencode-review-replacement nil))
      (overlay-put overlay 'before-string (concat (overlay-get overlay 'opencode-review-prefix)
                                                 (overlay-get overlay 'opencode-review-string)))
      (overlay-put overlay 'opencode-review-clipped nil))))

(defun opencode-ide-review-display--measure (state window start end &optional partial)
  "Measure real text while excluding STATE's virtual filler in WINDOW."
  (let (hidden)
    (unwind-protect
        (progn
          (dolist (overlay (opencode-ide-review-display-state-overlays state))
            (when (and (eq window (overlay-get overlay 'window))
                       (<= start (overlay-start overlay)) (<= (overlay-start overlay) end))
              (push (cons overlay (overlay-get overlay 'before-string)) hidden)
              (overlay-put overlay 'before-string nil)))
          (opencode-ide-review-display--height window start end partial))
      (dolist (entry hidden) (overlay-put (car entry) 'before-string (cdr entry))))))

(defun opencode-ide-review-display--point-coordinate (state window position)
  "Locate real buffer POSITION on STATE's aligned display."
  (let* ((side (if (eq window (car (opencode-ide-review-display-state-windows state))) 0 2))
         (block (cl-find-if (lambda (entry) (and (<= (nth side entry) position)
                                                (< position (nth (1+ side) entry))))
                           (opencode-ide-review-display-state-blocks state))))
    (if block (+ (nth 4 block) (opencode-ide-review-display--measure state window (nth side block) position t))
      (opencode-ide-review-display-state-heights state))))

(defun opencode-ide-review-display--goto (state window coordinate)
  "Place WINDOW at aligned COORDINATE, including inside a virtual gap."
  (setq coordinate (max 0 (min coordinate (opencode-ide-review-display-state-heights state))))
  (opencode-ide-review-display--unclip state window)
  (let* ((old-point (window-point window))
         (old-coordinate (opencode-ide-review-display--point-coordinate state window old-point))
         (keep-point (and (<= coordinate old-coordinate)
                          (< old-coordinate (- (+ coordinate (window-body-height window t))
                                               (frame-char-height (window-frame window))))))
         (gap (cl-find-if (lambda (overlay)
                          (and (eq window (overlay-get overlay 'window))
                               (<= (overlay-get overlay 'opencode-review-top) coordinate)
                               (< coordinate (overlay-get overlay 'opencode-review-end))))
                        (opencode-ide-review-display-state-overlays state)))
         (side (if (eq window (car (opencode-ide-review-display-state-windows state))) 0 2)))
    (if gap
        (let* ((full (overlay-get gap 'opencode-review-string))
               (index 0) (next 0))
          (while (and (< next (length full))
                      (<= (get-text-property next 'opencode-review-y full) coordinate))
            (setq index next next (or (next-single-property-change next 'opencode-review-y full) (length full))))
          (let* ((top (get-text-property index 'opencode-review-y full))
                 (height (get-text-property index 'opencode-review-height full))
                 (remaining (- (+ top height) coordinate))
                 (row-end (or (next-single-property-change index 'opencode-review-y full) (length full)))
                 (first (copy-sequence (substring full index row-end)))
                 (image (opencode-ide-review-display--image state window remaining)))
            (add-text-properties 0 (length first)
                                 (list 'opencode-review-y coordinate 'opencode-review-height remaining
                                       'line-height (list remaining)) first)
            (when image (put-text-property 0 1 'display image first))
            (unless keep-point (put-text-property 0 1 'cursor 1 first))
            (overlay-put gap 'before-string (concat first (substring full row-end)))
            (overlay-put gap 'opencode-review-clipped-top coordinate)
            (overlay-put gap 'opencode-review-clipped t))
          (let ((start (overlay-start gap)))
            (when (overlay-get gap 'opencode-review-prefix)
              (with-current-buffer (window-buffer window)
                (let* ((begin (save-excursion (goto-char start) (line-beginning-position)))
                       (replacement (make-overlay begin start))
                       (string (overlay-get gap 'before-string)))
                  (put-text-property 0 1 'cursor (1+ (- start begin)) string)
                  (overlay-put replacement 'display string)
                  (overlay-put replacement 'window window)
                  (overlay-put replacement 'priority 101)
                  (overlay-put gap 'opencode-review-replacement replacement)
                  (overlay-put gap 'before-string nil)
                  (setq start begin))))
            (set-window-point window (if keep-point old-point (overlay-start gap)))
            (set-window-start window start t))
          (set-window-vscroll window 0 t))
      (let* ((blocks (opencode-ide-review-display-state-blocks state))
             (block (or (cl-find-if (lambda (entry) (and (<= (nth 4 entry) coordinate)
                                                       (< coordinate (+ (nth 4 entry) (nth 7 entry))))) blocks)
                        (car (last blocks)))))
        (when block
          (let ((start (nth side block)) (end (nth (1+ side) block))
                (offset (max 0 (- coordinate (nth 4 block)))) position caret pixels hidden
                (vscroll (window-vscroll window t)))
            (unwind-protect
                (progn
                  (dolist (overlay (opencode-ide-review-display-state-overlays state))
                    (when (eq window (overlay-get overlay 'window))
                      (push (cons overlay (overlay-get overlay 'before-string)) hidden)
                      (overlay-put overlay 'before-string nil)))
                  (set-window-vscroll window 0 t)
                  (setq position
                        (if (display-graphic-p (window-frame window))
                            (let ((dimensions (window-text-pixel-size window (cons start offset) end nil nil nil t)))
                              (if (consp (cdr dimensions)) (or (nth 2 dimensions) start) start))
                          (with-current-buffer (window-buffer window)
                            (save-excursion (goto-char start) (vertical-motion offset window) (min end (point)))))
                        pixels (opencode-ide-review-display--height window start position t))
                  (with-current-buffer (window-buffer window)
                    (save-excursion
                      (goto-char position) (vertical-motion 0 window)
                      (setq position (max start (point))
                            pixels (opencode-ide-review-display--height window start position t))
                      (while (and (> pixels offset) (> position start))
                        (goto-char position) (vertical-motion -1 window)
                        (setq position (max start (point))
                              pixels (opencode-ide-review-display--height window start position t)))
                      (let (next next-height)
                        (while (progn
                                 (goto-char position) (vertical-motion 1 window)
                                 (setq next (min end (point)))
                                 (and (> next position)
                                      (progn (setq next-height (opencode-ide-review-display--height window start next t))
                                             (<= next-height offset))))
                          (setq position next pixels next-height)))
                      (setq caret position)
                      (goto-char position)
                      (setq position (max start (line-beginning-position))
                            pixels (opencode-ide-review-display--height window start position t)))))
              (dolist (entry hidden) (overlay-put (car entry) 'before-string (cdr entry)))
              (set-window-vscroll window vscroll t))
            (set-window-start window position t)
            (set-window-vscroll window (max 0 (- offset pixels)) t)
            (set-window-point window
                              (if keep-point old-point
                               (with-current-buffer (window-buffer window)
                                (save-excursion
                                  (goto-char caret)
                                  (when (> offset pixels) (vertical-motion 1 window))
                                  (point)))))))))))

(defun opencode-ide-review-display--sync (state &optional source)
  "Synchronize STATE from SOURCE, or the pane whose viewport changed."
  (when (and (opencode-ide-review-display-state-enabled state)
             (not (opencode-ide-review-display-state-busy state)))
    (let* ((windows (opencode-ide-review-display-state-windows state))
           (stamps (mapcar #'opencode-ide-review-display--stamp windows))
           (previous (opencode-ide-review-display-state-stamps state))
           (changed (cl-loop for window in windows for stamp in stamps for old in previous
                             unless (equal stamp old) collect window))
           (origin (or source (and (memq (selected-window) changed) (selected-window)) (car changed))))
      (when origin
        (setf (opencode-ide-review-display-state-busy state) t)
        (unwind-protect
            (let* ((peer (if (eq origin (car windows)) (cadr windows) (car windows)))
                   (coordinate (opencode-ide-review-display--coordinate state origin)))
              (unless (< (abs (- coordinate (opencode-ide-review-display--coordinate state peer))) 1)
                (opencode-ide-review-display--goto state peer coordinate)))
          (setf (opencode-ide-review-display-state-busy state) nil)))
      (setf (opencode-ide-review-display-state-stamps state)
            (mapcar #'opencode-ide-review-display--stamp windows)))))

(defun opencode-ide-review-display--scroll (state window pixels)
  "Scroll WINDOW by PIXELS through STATE's real text and virtual filler."
  (let ((opencode-ide-review-display--refreshing t))
    (setf (opencode-ide-review-display-state-busy state) t)
    (unwind-protect
        (progn
          (opencode-ide-review-display--goto state window
           (+ (opencode-ide-review-display--coordinate state window) pixels))
          ;; Evil's post-command hook runs after this forced redisplay.  Keep
          ;; its selection overlay in step with a caret moved by scrolling.
          (with-current-buffer (window-buffer window)
            (when (and (bound-and-true-p evil-local-mode)
                       (eq (bound-and-true-p evil-state) 'visual)
                       (not (bound-and-true-p evil-visual-region-expanded)))
              (evil-visual-refresh)
              (evil-visual-highlight)))
          (redisplay t))
      (setf (opencode-ide-review-display-state-busy state) nil))
    (opencode-ide-review-display--sync state window)))

(defun opencode-ide-review-display--scroll-advice (direction pixel original &rest arguments)
  "Apply DIRECTION and PIXEL scrolling only in an enabled review pane."
  (let* ((state (opencode-ide-review-display--current))
         (window (selected-window)))
    (if (not (and state (not opencode-ide-review-display--refreshing)
                  (opencode-ide-review-display-state-enabled state)
                  (not (opencode-ide-review-display-state-busy state))
                  (memq window (opencode-ide-review-display-state-windows state))
                  (opencode-ide-review-display-state-blocks state)))
        (apply original arguments)
      ;; Evil expands character/line/block selections before ordinary wheel
      ;; commands.  Scroll from the logical caret, not that temporary region
      ;; edge; otherwise its post-command contraction can undo our caret move
      ;; and make redisplay pull the viewport back toward the old selection.
      (when (and (bound-and-true-p evil-local-mode)
                 (eq (bound-and-true-p evil-state) 'visual)
                 (bound-and-true-p evil-visual-region-expanded))
        (evil-visual-contract-region))
      (let* ((amount (or (car arguments) (max 1 (- (window-body-height window) next-screen-context-lines))))
             (lines (if (numberp amount) amount (prefix-numeric-value amount)))
             (dimensions (and (not pixel) (> lines 0) (window-lines-pixel-dimensions window nil nil t)))
             (pixels (if pixel lines
                       (if (and dimensions (<= lines (length dimensions)))
                           (cdr (nth (1- lines) dimensions))
                         (* lines (frame-char-height (window-frame window)))))))
        (opencode-ide-review-display--scroll state window (* direction pixels))))))

(defun opencode-ide-review-display--run (state generation)
  "Run the current deferred STATE refresh for GENERATION."
  (when (and (opencode-ide-review-display-state-enabled state)
             (= generation (opencode-ide-review-display-state-generation state))
             (buffer-live-p (opencode-ide-review-display-state-control state)))
    (setf (opencode-ide-review-display-state-timer state) nil)
    (when-let* ((windows (opencode-ide-review-display--windows state)))
      (let ((opencode-ide-review-display--refreshing t)
            (views (opencode-ide-review-display--views state windows))
            (undo (mapcar (lambda (buffer)
                            (with-current-buffer buffer
                              (list buffer (buffer-chars-modified-tick) buffer-undo-list)))
                          (opencode-ide-review-display-state-buffers state))))
        (unwind-protect
            (progn
              (when (opencode-ide-review-display-state-dirty state)
                (setf (opencode-ide-review-display-state-dirty state) nil)
                (with-current-buffer (opencode-ide-review-display-state-control state)
                  (if (bound-and-true-p opencode-ide-review-actions--draft)
                      (opencode-ide-review-actions--flush)
                    (save-selected-window (ediff-update-diffs)))))
              (opencode-ide-review-display--rebuild state views)
              (redisplay t)
              (opencode-ide-review-display--sync state (if (memq (selected-window) windows) (selected-window) (car windows))))
          ;; Process output during Ediff/redisplay can insert undo boundaries.
          ;; A visual refresh must not alter undo when its text stayed intact.
          (dolist (entry undo)
            (when (buffer-live-p (car entry))
              (with-current-buffer (car entry)
                (when (= (nth 1 entry) (buffer-chars-modified-tick))
                  (setq buffer-undo-list (nth 2 entry)))))))))))

(defun opencode-ide-review-display--schedule (state &optional edit)
  "Schedule STATE's refresh, debouncing EDIT by 150 milliseconds."
  (when (opencode-ide-review-display-state-enabled state)
    (when (opencode-ide-review-display-state-timer state)
      (cancel-timer (opencode-ide-review-display-state-timer state)))
    (when edit (setf (opencode-ide-review-display-state-dirty state) t))
    (cl-incf (opencode-ide-review-display-state-generation state))
    (setf (opencode-ide-review-display-state-timer state)
          (run-with-idle-timer (if edit 0.15 0) nil #'opencode-ide-review-display--run state
                               (opencode-ide-review-display-state-generation state)))))

(defun opencode-ide-review-display--after-change (&rest _)
  "Refresh the owning review after proposal edits."
  (dolist (state opencode-ide-review-display--states)
    (opencode-ide-review-display--schedule state t)))

(defun opencode-ide-review-display--current ()
  "Resolve the current review by control buffer or visible comparison window."
  (or (and opencode-ide-review-display--owned opencode-ide-review-display--state)
      (cl-find-if (lambda (state) (memq (selected-window) (opencode-ide-review-display--windows state)))
                  opencode-ide-review-display--states)
      opencode-ide-review-display--state))

(defun opencode-ide-review-display--settle (state generation)
  "Synchronize STATE after redisplay has supplied current glyphs."
  (setf (opencode-ide-review-display-state-scroll-timer state) nil)
  (when (and (opencode-ide-review-display-state-enabled state)
             (= generation (opencode-ide-review-display-state-generation state))
             (opencode-ide-review-display--windows state))
    (let ((opencode-ide-review-display--refreshing t))
      (redisplay t)
      (opencode-ide-review-display--sync state))))

(defun opencode-ide-review-display--observe (&rest _)
  "Observe scrolling and display changes in the active review windows."
  (dolist (state opencode-ide-review-display--reviews)
    (when (and (not opencode-ide-review-display--refreshing)
               (opencode-ide-review-display-state-enabled state)
               (not (opencode-ide-review-display-state-busy state)))
      (when-let* ((windows (opencode-ide-review-display--windows state)))
        (dolist (window windows)
          (when (cl-some
                 (lambda (overlay)
                   (and (eq window (overlay-get overlay 'window))
                        (overlay-get overlay 'opencode-review-clipped)
                        (/= (window-start window)
                            (if-let* ((replacement (overlay-get overlay 'opencode-review-replacement)))
                                (overlay-start replacement) (overlay-start overlay)))))
                 (opencode-ide-review-display-state-overlays state))
            (opencode-ide-review-display--unclip state window)))
        (if (not (equal (opencode-ide-review-display--geometry windows)
                        (opencode-ide-review-display-state-geometry state)))
            (unless (opencode-ide-review-display-state-timer state) (opencode-ide-review-display--schedule state))
          (unless (or (opencode-ide-review-display-state-timer state)
                      (opencode-ide-review-display-state-dirty state))
            (unless (opencode-ide-review-display-state-scroll-timer state)
              (setf (opencode-ide-review-display-state-scroll-timer state)
                    (run-with-idle-timer 0 nil #'opencode-ide-review-display--settle state
                                        (opencode-ide-review-display-state-generation state))))))))))

(defun opencode-ide-review-display--after-update (&rest _)
  "Observe manual Ediff recomputation in an owned review."
  (when (and opencode-ide-review-display--state (not opencode-ide-review-display--refreshing))
    (opencode-ide-review-display--schedule opencode-ide-review-display--state)))

(defun opencode-ide-review-display--disable (state)
  "Release STATE's display resources and restore comparison settings."
  (setf (opencode-ide-review-display-state-enabled state) nil)
  (cl-incf (opencode-ide-review-display-state-generation state))
  (when (opencode-ide-review-display-state-timer state)
    (cancel-timer (opencode-ide-review-display-state-timer state)))
  (when (opencode-ide-review-display-state-scroll-timer state)
    (cancel-timer (opencode-ide-review-display-state-scroll-timer state)))
  (setf (opencode-ide-review-display-state-timer state) nil)
  (setf (opencode-ide-review-display-state-scroll-timer state) nil)
  (opencode-ide-review-display--clear state)
  (clrhash (opencode-ide-review-display-state-images state))
  (cl-mapc
   (lambda (buffer settings)
     (when (buffer-live-p buffer)
       (with-current-buffer buffer
         (unless (cl-some #'opencode-ide-review-display-state-enabled opencode-ide-review-display--states)
           (remove-hook 'after-change-functions #'opencode-ide-review-display--after-change t)
           (dolist (setting settings)
             (if (nth 1 setting) (set (make-local-variable (car setting)) (nth 2 setting))
               (kill-local-variable (car setting))))))))
   (opencode-ide-review-display-state-buffers state) (opencode-ide-review-display-state-saved state))
  (setf (opencode-ide-review-display-state-saved state) nil)
  (setq opencode-ide-review-display--reviews (delq state opencode-ide-review-display--reviews))
  (unless opencode-ide-review-display--reviews
    (remove-hook 'post-command-hook #'opencode-ide-review-display--observe)
    (remove-hook 'window-state-change-functions #'opencode-ide-review-display--observe)
    (remove-hook 'window-scroll-functions #'opencode-ide-review-display--observe)))

(defun opencode-ide-review-display--forget (state)
  "Remove STATE's buffer references without disturbing sibling reviews."
    (dolist (buffer (cons (opencode-ide-review-display-state-control state)
                         (opencode-ide-review-display-state-buffers state)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (setq opencode-ide-review-display--states (delq state opencode-ide-review-display--states))
          (when (eq opencode-ide-review-display--state state)
            (setq opencode-ide-review-display--state (car opencode-ide-review-display--states)))
          (unless opencode-ide-review-display--states
            (remove-hook 'kill-buffer-hook #'opencode-ide-review-display--cleanup t))))))

(defun opencode-ide-review-display--cleanup ()
  "Detach presentation when an owned review or comparison buffer exits."
  (dolist (control (copy-sequence opencode-ide-review-display--controls))
    (when (buffer-live-p control)
      (with-current-buffer control
        (when opencode-ide-review-display--state
          (opencode-ide-review-display--disable opencode-ide-review-display--state)
          (opencode-ide-review-display--forget opencode-ide-review-display--state))
        (setq opencode-ide-review-display-mode nil
              opencode-ide-review-display--owned nil)
        (dolist (buffer (list control ediff-buffer-A ediff-buffer-B))
          (when (buffer-live-p buffer)
            (with-current-buffer buffer
              (setq opencode-ide-review-display--controls
                    (delq control opencode-ide-review-display--controls))
              (unless opencode-ide-review-display--controls
                (opencode-ide-review-display--keys-mode -1)
                (opencode-ide-review-display--control-window-keys-mode -1)
                (remove-hook 'kill-buffer-hook #'opencode-ide-review-display--cleanup t)))))))))

(define-minor-mode opencode-ide-review-display-mode
  "Align and synchronize this OpenCode-owned two-pane Ediff review."
  :lighter " Aligned"
  (unless opencode-ide-review-display--owned
    (setq opencode-ide-review-display-mode nil)
    (user-error "This is not an OpenCode review control buffer"))
  (when opencode-ide-review-display--state
    (let ((state opencode-ide-review-display--state))
      (opencode-ide-review-display--disable state)
      (when opencode-ide-review-display-mode (opencode-ide-review-display--forget state))))
  (when opencode-ide-review-display-mode
    (let* ((buffers (list ediff-buffer-A ediff-buffer-B))
           (state (opencode-ide-review-display--make :control (current-buffer) :buffers buffers
                     :generation 0 :enabled t :images (make-hash-table :test 'equal))))
      (setf (opencode-ide-review-display-state-saved state)
            (mapcar (lambda (buffer)
                      (with-current-buffer buffer
                        (or (when-let* ((owner (cl-find-if #'opencode-ide-review-display-state-enabled opencode-ide-review-display--states)))
                              (nth (cl-position buffer (opencode-ide-review-display-state-buffers owner))
                                   (opencode-ide-review-display-state-saved owner)))
                            (mapcar (lambda (variable) (list variable (local-variable-p variable) (symbol-value variable)))
                                    '(truncate-lines truncate-partial-width-windows auto-window-vscroll
                                      make-cursor-line-fully-visible))))) buffers))
      (dolist (buffer (cons (current-buffer) buffers))
        (with-current-buffer buffer
          (setq opencode-ide-review-display--state state)
          (push state opencode-ide-review-display--states)
          (add-hook 'kill-buffer-hook #'opencode-ide-review-display--cleanup nil t)))
      (dolist (buffer buffers)
        (with-current-buffer buffer
          (setq-local truncate-lines nil truncate-partial-width-windows nil auto-window-vscroll nil
                      make-cursor-line-fully-visible nil)
          (add-hook 'after-change-functions #'opencode-ide-review-display--after-change nil t)))
      (push state opencode-ide-review-display--reviews)
      (add-hook 'post-command-hook #'opencode-ide-review-display--observe)
      (add-hook 'window-state-change-functions #'opencode-ide-review-display--observe)
      (add-hook 'window-scroll-functions #'opencode-ide-review-display--observe)
      (opencode-ide-review-display--schedule state))))

(defun opencode-ide-review-display-toggle ()
  "Toggle aligned presentation for the current review, including from a pane."
  (interactive)
  (let ((control (opencode-ide-review-display--control)))
    (unless (buffer-live-p control) (user-error "No OpenCode review here"))
    (opencode-ide-review-display-attach control t)
    (with-current-buffer control (opencode-ide-review-display-mode (if opencode-ide-review-display-mode -1 1)))))

(define-minor-mode opencode-ide-review-display--control-window-keys-mode
  "Expose Evil window commands in an owned Ediff control panel."
  :lighter nil
  :keymap (let ((map (make-sparse-keymap)))
            (define-key map (kbd "C-w") 'evil-window-map)
            map))

(defun opencode-ide-review-display--enable-pane-evil ()
  "Enable pane selections and control-panel window keys when Evil is on.
Globalized modes can skip hidden snapshot buffers.  Retain existing pane
states and the control panel's review commands."
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when opencode-ide-review-display--controls
        (if (eq major-mode 'ediff-mode)
            (opencode-ide-review-display--control-window-keys-mode
             (if (bound-and-true-p evil-mode) 1 -1))
          (when (and (bound-and-true-p evil-mode) (fboundp 'evil-local-mode)
                     (not (bound-and-true-p evil-local-mode)))
            (evil-local-mode 1)
            (evil-normal-state)))))))

(defun opencode-ide-review-display-attach (control &optional no-enable)
  "Register CONTROL and apply the display preference once.
NO-ENABLE registers commands only, so a recovering toggle can enable the view.
Repeated attachment preserves a review's disabled state and pending timers."
  (with-current-buffer control
    (opencode-ide-diff-colors-attach control)
    (unless (or ediff-3way-job opencode-ide-review-display--owned)
      (setq opencode-ide-review-display--owned t)
      (add-hook 'ediff-cleanup-hook #'opencode-ide-review-display--cleanup nil t)
      (dolist (buffer (list control ediff-buffer-A ediff-buffer-B))
        (with-current-buffer buffer
          (cl-pushnew control opencode-ide-review-display--controls)
          (opencode-ide-review-display--keys-mode 1)
          (add-hook 'kill-buffer-hook #'opencode-ide-review-display--cleanup nil t)))
      (with-current-buffer ediff-buffer-A
        (opencode-ide-review-display--sync-zoom))
      (when (and opencode-ide-review-display-enabled (not no-enable))
        (opencode-ide-review-display-mode 1))))
  (opencode-ide-review-display--enable-pane-evil))

(defun opencode-ide-review-display--scroll-up (original &rest arguments)
  "Scope forward line scrolling around ORIGINAL and ARGUMENTS."
  (apply #'opencode-ide-review-display--scroll-advice 1 nil original arguments))
(defun opencode-ide-review-display--scroll-down (original &rest arguments)
  "Scope backward line scrolling around ORIGINAL and ARGUMENTS."
  (apply #'opencode-ide-review-display--scroll-advice -1 nil original arguments))
(defun opencode-ide-review-display--pixel-down (original &rest arguments)
  "Scope forward pixel scrolling around ORIGINAL and ARGUMENTS."
  (apply #'opencode-ide-review-display--scroll-advice 1 t original arguments))
(defun opencode-ide-review-display--pixel-up (original &rest arguments)
  "Scope backward pixel scrolling around ORIGINAL and ARGUMENTS."
  (apply #'opencode-ide-review-display--scroll-advice -1 t original arguments))
(defun opencode-ide-review-display--ediff-scroll (original &optional argument)
  "Avoid scrolling both panes twice around Ediff's ORIGINAL paired command."
  (let ((state opencode-ide-review-display--state))
    (if (not (and state (opencode-ide-review-display-state-enabled state)
                  (opencode-ide-review-display--windows state)
                  (not opencode-ide-review-display--refreshing)))
        (funcall original argument)
      (let* ((windows (opencode-ide-review-display-state-windows state))
             (amount (if (and argument (not (eq argument '-))) (prefix-numeric-value argument)
                       (* (if argument -1 1)
                          (max 1 (- (/ (apply #'min (mapcar #'window-body-height windows)) 2)
                                    next-screen-context-lines))))))
        (save-selected-window
          (with-selected-window (car windows)
            (if (memq last-command-event '(?v ?\C-v)) (scroll-up amount) (scroll-down amount))))))))
(defun opencode-ide-review-display--evil-scroll (direction original count)
  "Scroll DIRECTION around Evil's ORIGINAL COUNT, including empty-side filler."
  (let ((state (opencode-ide-review-display--current)))
    (if (not (and state (opencode-ide-review-display-state-enabled state)
                  (memq (selected-window) (opencode-ide-review-display--windows state))))
        (funcall original count)
      (if (> direction 0) (scroll-up (evil--get-scroll-count count))
        (scroll-down (evil--get-scroll-count count))))))
(defun opencode-ide-review-display--evil-down (original count)
  "Handle Evil half-page forward scrolling around ORIGINAL and COUNT."
  (opencode-ide-review-display--evil-scroll 1 original count))
(defun opencode-ide-review-display--evil-up (original count)
  "Handle Evil half-page backward scrolling around ORIGINAL and COUNT."
  (opencode-ide-review-display--evil-scroll -1 original count))
(advice-add 'ediff-update-diffs :after #'opencode-ide-review-display--after-update)
(advice-add 'view-echo-area-messages :around #'opencode-ide-review-display--echo-messages)
(advice-add 'text-scale-mode :after #'opencode-ide-review-display--sync-zoom)
(advice-add 'scroll-up :around #'opencode-ide-review-display--scroll-up)
(advice-add 'scroll-down :around #'opencode-ide-review-display--scroll-down)
(advice-add 'pixel-scroll-precision-scroll-down :around #'opencode-ide-review-display--pixel-down)
(advice-add 'pixel-scroll-precision-scroll-up :around #'opencode-ide-review-display--pixel-up)
(advice-add 'ediff-scroll-vertically :around #'opencode-ide-review-display--ediff-scroll)
(with-eval-after-load 'evil
  (add-hook 'evil-mode-hook #'opencode-ide-review-display--enable-pane-evil)
  (advice-add 'evil-scroll-down :around #'opencode-ide-review-display--evil-down)
  (advice-add 'evil-scroll-up :around #'opencode-ide-review-display--evil-up))
(add-hook 'ediff-after-setup-windows-hook #'opencode-ide-review-display--observe 95)
(add-hook 'ediff-startup-hook #'opencode-ide-review-display--recover 95)
(add-hook 'ediff-after-setup-windows-hook #'opencode-ide-review-display--recover 94)
(opencode-ide-review-display--recover)
(provide 'opencode-ide-review-display)
