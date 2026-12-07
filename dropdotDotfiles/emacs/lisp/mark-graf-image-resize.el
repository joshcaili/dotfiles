;;; mark-graf-image-resize.el --- Drag Markdown image borders -*- lexical-binding: t; -*-

;;; Commentary:
;; Overlay-only previews; release commits an Obsidian size suffix to Markdown.

;;; Code:
(require 'cl-lib)
(require 'mouse)
(require 'svg)

(defvar my/mark-graf-image-resize--hovered nil)
(defvar my/mark-graf-image-resize--hover-timer nil)
(defvar my/mark-graf-image-resize--buffers nil)
(defvar my/mark-graf-image-resize--dragging nil)

(defun my/mark-graf-image-resize--set-hover (overlay)
  "Show handles on OVERLAY only, restoring the previously hovered image."
  (unless (eq overlay my/mark-graf-image-resize--hovered)
    (when (and my/mark-graf-image-resize--hovered
               (overlay-buffer my/mark-graf-image-resize--hovered))
      (let ((old my/mark-graf-image-resize--hovered))
        (overlay-put old 'display (overlay-get old 'my/mark-graf-image-resize-plain))
        (overlay-put old 'help-echo (overlay-get old 'my/mark-graf-image-resize-help))))
    (setq my/mark-graf-image-resize--hovered overlay)
    (when overlay
      (let ((decorated (or (overlay-get overlay 'my/mark-graf-image-resize-decorated)
                           (my/mark-graf-image-resize--decorate
                            overlay (overlay-get overlay 'my/mark-graf-image-resize-plain)
                            (overlay-get overlay 'my/mark-graf-image-resize-size)))))
        (overlay-put overlay 'my/mark-graf-image-resize-decorated decorated)
        (overlay-put overlay 'display decorated)
        (overlay-put overlay 'help-echo
                     "Drag edges to stretch; drag corners to keep proportions")))))

(defun my/mark-graf-image-resize--poll-hover ()
  "Update hover feedback without moving point or consuming mouse events."
  (unless my/mark-graf-image-resize--dragging
    (setq my/mark-graf-image-resize--buffers
          (cl-delete-if-not
           (lambda (buffer)
             (and (buffer-live-p buffer)
                  (with-current-buffer buffer (derived-mode-p 'mark-graf-mode))))
           my/mark-graf-image-resize--buffers))
    (let* ((mouse (mouse-pixel-position))
           (frame (car mouse)) (xy (cdr mouse))
           (position (and (frame-live-p frame)
                          (numberp (car xy)) (numberp (cdr xy))
                          (posn-at-x-y (car xy) (cdr xy) frame)))
           (window (and position (posn-window position)))
           (point (and position (posn-point position)))
           (overlay
            (when (and (windowp window) (integer-or-marker-p point)
                       (posn-image position))
              (with-current-buffer (window-buffer window)
                (unless buffer-read-only
                  (cl-find-if
                   (lambda (ov)
                     (and (eq (overlay-get ov 'mark-graf-type) 'image)
                          (overlay-get ov 'my/mark-graf-image-resize-size)
                          (not (text-property-not-all
                                (overlay-start ov) (overlay-end ov) 'read-only nil))))
                   (overlays-at point)))))))
      (my/mark-graf-image-resize--set-hover overlay))
    (unless my/mark-graf-image-resize--buffers
      (when (timerp my/mark-graf-image-resize--hover-timer)
        (cancel-timer my/mark-graf-image-resize--hover-timer))
      (setq my/mark-graf-image-resize--hover-timer nil))))

(defconst my/mark-graf-image-resize--areas
  '(nw ne sw se left right top bottom)
  "Image-map regions, with corners taking precedence over edges.")

(defun my/mark-graf-image-resize--map (width height)
  "Build resize hot spots for an image of WIDTH and HEIGHT pixels."
  (let ((right (- width 8)) (bottom (- height 8)))
    (cl-mapcar
     (lambda (id rect)
       (list (cons 'rect rect) id
             (list 'pointer (pcase id
                              ((or 'left 'right) 'hdrag)
                              ((or 'top 'bottom) 'nhdrag)
                              (_ 'hand))
                   'help-echo (pcase id
                                ((or 'left 'right) "Drag to change width")
                                ((or 'top 'bottom) "Drag to change height")
                                (_ "Drag corner to resize proportionally")))))
     my/mark-graf-image-resize--areas
     (list (cons '(0 . 0) '(8 . 8))
           (cons (cons right 0) (cons width 8))
           (cons (cons 0 bottom) (cons 8 height))
           (cons (cons right bottom) (cons width height))
           (cons '(0 . 0) (cons 8 height))
           (cons (cons right 0) (cons width height))
           (cons '(0 . 0) (cons width 8))
           (cons (cons 0 bottom) (cons width height))))))

(defun my/mark-graf-image-resize--decorate (overlay image size)
  "Return IMAGE with visible resize handles and hot spots at SIZE.
The SVG wrapper changes only display; image files and buffer text are untouched."
  (let* ((w (car size)) (h (cdr size))
         (map (my/mark-graf-image-resize--map w h))
         (source (overlay-get overlay 'my/mark-graf-image-resize-source)))
    (if (and source (image-type-available-p 'svg))
        (let ((svg (svg-create w h)))
          (svg--append svg
                       (dom-node 'image `((xlink:href . ,source)
                                          (width . ,w) (height . ,h)
                                          (preserveAspectRatio . "none"))))
          (svg-rectangle svg 1 1 (- w 2) (- h 2)
                         :fill "none" :stroke "#2684ff" :stroke-width 1)
          (dolist (xy (list '(0 . 0) (cons (- w 8) 0)
                           (cons 0 (- h 8)) (cons (- w 8) (- h 8))
                           (cons 0 (- (/ h 2.0) 4))
                           (cons (- w 8) (- (/ h 2.0) 4))
                           (cons (- (/ w 2.0) 4) 0)
                           (cons (- (/ w 2.0) 4) (- h 8))))
            (svg-rectangle svg (+ 1 (car xy)) (+ 1 (cdr xy)) 6 6
                           :fill "white" :stroke "#2684ff" :stroke-width 1))
          (svg-image svg :scale 1.0 :pointer 'arrow :map map))
      (let ((copy (copy-tree image)))
        (setcdr copy (plist-put (cdr copy) :map map))
        (setcdr copy (plist-put (cdr copy) :pointer 'arrow))
        copy))))

(defvar-local my/mark-graf-image-resize--skip-reveal nil)

(defun my/mark-graf-image-resize--post-command (original &rest args)
  "Keep a completed resize rendered; otherwise call ORIGINAL with ARGS."
  (if my/mark-graf-image-resize--skip-reveal
      (setq my/mark-graf-image-resize--skip-reveal nil)
    (apply original args)))

(defun my/mark-graf-image-resize--handle (xy size)
  "Return horizontal/vertical border directions at XY in SIZE."
  (let* ((x (car xy)) (y (cdr xy))
         (w (car size)) (h (cdr size))
         (dx (cond ((< x 8) -1) ((>= x (- w 8)) 1) (t 0)))
         (dy (cond ((< y 8) -1) ((>= y (- h 8)) 1) (t 0))))
    (unless (and (= dx 0) (= dy 0)) (cons dx dy))))

(defun my/mark-graf-image-resize--dimensions (size handle delta limits)
  "Compute dimensions from SIZE, HANDLE, mouse DELTA and LIMITS.
Corners preserve the current ratio; edges stretch one axis."
  (let* ((w (float (car size))) (h (float (cdr size)))
         (sx (car handle)) (sy (cdr handle))
         (nw (+ w (* sx (car delta))))
         (nh (+ h (* sy (cdr delta))))
         (max-w (car limits)) (max-h (cdr limits)))
    (if (and (/= sx 0) (/= sy 0))
        ;; Project the drag onto the original aspect-ratio diagonal.
        (let* ((scale (/ (+ (* nw w) (* nh h)) (+ (* w w) (* h h))))
               (minimum (max (/ 16.0 w) (/ 16.0 h)))
               (maximum (min (/ (float max-w) w) (/ (float max-h) h)))
               (factor (max minimum (min maximum scale))))
          (cons (round (* w factor)) (round (* h factor))))
      (cons (round (max 16 (min max-w nw)))
            (round (max 16 (min max-h nh)))))))

(defun my/mark-graf-image-resize--commit (start size)
  "Replace only the size suffix of the image at START with SIZE."
  (save-excursion
    (save-match-data
      (goto-char start)
      (unless (looking-at "!\\[\\([^]]*\\)\\](")
        (user-error "Image source changed during resize"))
      (let* ((alt (match-string-no-properties 1))
             (alt-start (match-beginning 1))
             (alt-end (match-end 1))
             (suffix-start (if (string-match "|[0-9]+\\(?:x[0-9]+\\)?\\'" alt)
                               (+ alt-start (match-beginning 0))
                             alt-end)))
        (undo-boundary)
        (atomic-change-group
          (delete-region suffix-start alt-end)
          (goto-char suffix-start)
          (insert (format "|%dx%d" (car size) (cdr size))))
        (undo-boundary)))))

(defun my/mark-graf-image-resize--preview (overlay original size)
  "Set OVERLAY to ORIGINAL image with SIZE, without modifying source."
  (let ((image (copy-tree original)))
    (setcdr image (plist-put (cdr image) :width (car size)))
    (setcdr image (plist-put (cdr image) :height (cdr size)))
    (overlay-put overlay 'display
                 (my/mark-graf-image-resize--decorate overlay image size))))

(defun my/mark-graf-image-resize--track (overlay event handle size limits)
  "Track EVENT on OVERLAY using HANDLE, SIZE and LIMITS.
Return committed dimensions, or nil on cancellation."
  (let* ((origin (event-start event))
         (window (posn-window origin))
         (xy (posn-x-y origin))
         (original (overlay-get overlay 'display))
         (current size)
         (my/mark-graf-image-resize--dragging t)
         (done nil)
         (accepted nil))
    (unwind-protect
        (condition-case nil
            (track-mouse
              (while (not done)
                (let ((next (read-event)))
                  (cond
                   ((memq next '(27 escape)) (setq done t))
                   ;; Image-map mouse events carry a region prefix.  read-event
                   ;; exposes it separately from the following mouse event.
                   ((memq next my/mark-graf-image-resize--areas) nil)
                   ((and (mouse-event-p next)
                         (memq (event-basic-type next) '(mouse-movement mouse-1)))
                    (let* ((position (event-end next))
                           (target (posn-window position))
                           (coords (posn-x-y position)))
                      (when (and (eq target window)
                                 (numberp (car coords)) (numberp (cdr coords)))
                        (setq current
                              (my/mark-graf-image-resize--dimensions
                               size handle
                               (cons (- (car coords) (car xy))
                                     (- (cdr coords) (cdr xy))) limits))
                        (my/mark-graf-image-resize--preview overlay original current)
                        (message "%d × %d px — Escape cancels"
                                 (car current) (cdr current))
                        (redisplay))
                      (when (eq (event-basic-type next) 'mouse-1)
                        (setq accepted (eq target window) done t))))
                   (t (setq unread-command-events
                            (cons next unread-command-events)
                            done t))))))
          (quit nil))
      (when (overlay-buffer overlay)
        (overlay-put overlay 'display original)))
    (when accepted current)))

(defun my/mark-graf-image-resize-drag (event)
  "Resize an image border with EVENT, or perform ordinary mouse selection."
  (interactive "e")
  (let* ((position (event-start event))
         (window (posn-window position))
         (point (posn-point position)))
    (if (not (and (windowp window) (integer-or-marker-p point)))
        (mouse-drag-region event)
      (with-current-buffer (window-buffer window)
        (let* ((overlay (cl-find-if
                         (lambda (ov) (eq (overlay-get ov 'mark-graf-type) 'image))
                         (overlays-at point)))
               (xy (posn-object-x-y position))
               (size (posn-object-width-height position))
               (handle (and overlay xy size
                            (numberp (car xy)) (numberp (cdr xy))
                            (numberp (car size)) (numberp (cdr size))
                            (> (car size) 0) (> (cdr size) 0)
                            (my/mark-graf-image-resize--handle xy size))))
          (if (or (not handle) buffer-read-only
                  (text-property-not-all (overlay-start overlay)
                                         (overlay-end overlay) 'read-only nil))
              (mouse-drag-region event)
            (let* ((start (copy-marker (overlay-start overlay)))
                   (limits (overlay-get overlay 'my/mark-graf-image-resize-limits))
                   (result (my/mark-graf-image-resize--track
                            overlay event handle size limits)))
              (unwind-protect
                  (progn
                    (setq my/mark-graf-image-resize--skip-reveal t)
                    (when (and result (not (equal result size)))
                      (my/mark-graf-image-resize--commit start result)
                      (when (fboundp 'mark-graf-render--render-region)
                        (save-excursion
                          (goto-char start)
                          (mark-graf-render--render-region
                           (line-beginning-position) (line-end-position))))))
                (set-marker start nil)))))))))

(defvar my/mark-graf-image-resize-map
  (let ((map (make-sparse-keymap)))
    (define-key map [down-mouse-1] #'my/mark-graf-image-resize-drag)
    (dolist (area my/mark-graf-image-resize--areas)
      (define-key map (vector area 'down-mouse-1) #'my/mark-graf-image-resize-drag))
    map)
  "Mouse bindings for rendered images.")

(defun my/mark-graf-image-resize-install (overlay max-width max-height)
  "Attach resize handlers to OVERLAY, respecting MAX-WIDTH and MAX-HEIGHT."
  (unless (or buffer-read-only
              (text-property-not-all (overlay-start overlay)
                                     (overlay-end overlay) 'read-only nil))
    (let* ((image (overlay-get overlay 'display))
           (size (and image (display-images-p) (image-size image t)))
           (file (plist-get (cdr image) :file))
           (data (plist-get (cdr image) :data))
           (type (plist-get (cdr image) :type)))
      (when (and size (image-type-available-p 'svg) (or file data))
        (condition-case nil
            (overlay-put overlay 'my/mark-graf-image-resize-source
                         (svg--image-data (or data file)
                                          (format "image/%s" (if (eq type 'jpg) 'jpeg type))
                                          (and data t)))
          (error nil)))
      (when size
        (overlay-put overlay 'my/mark-graf-image-resize-plain image)
        (overlay-put overlay 'my/mark-graf-image-resize-size size)
        (overlay-put overlay 'my/mark-graf-image-resize-help
                     (overlay-get overlay 'help-echo))
        (cl-pushnew (current-buffer) my/mark-graf-image-resize--buffers)
        (unless (timerp my/mark-graf-image-resize--hover-timer)
          (setq my/mark-graf-image-resize--hover-timer
                (run-with-timer 0.1 0.1 #'my/mark-graf-image-resize--poll-hover))))))
  (overlay-put overlay 'keymap my/mark-graf-image-resize-map)
  (overlay-put overlay 'my/mark-graf-image-resize-limits
               (cons max-width (or max-height most-positive-fixnum))))

(defun my/mark-graf-image-resize--release (overlay)
  "Remove resize bindings before OVERLAY returns to Mark-graf's pool."
  (when (eq (overlay-get overlay 'keymap) my/mark-graf-image-resize-map)
    (when (eq overlay my/mark-graf-image-resize--hovered)
      (my/mark-graf-image-resize--set-hover nil))
    (overlay-put overlay 'keymap nil)
    (dolist (property '(my/mark-graf-image-resize-plain
                        my/mark-graf-image-resize-size
                        my/mark-graf-image-resize-help
                        my/mark-graf-image-resize-decorated))
      (overlay-put overlay property nil))
    (overlay-put overlay 'my/mark-graf-image-resize-source nil)
    (overlay-put overlay 'my/mark-graf-image-resize-limits nil)))

(with-eval-after-load 'mark-graf-render
  (advice-add 'mark-graf-render--release-overlay :before
              #'my/mark-graf-image-resize--release))

(with-eval-after-load 'mark-graf
  (advice-add 'mark-graf--post-command :around
              #'my/mark-graf-image-resize--post-command))

(provide 'mark-graf-image-resize)
;;; mark-graf-image-resize.el ends here
