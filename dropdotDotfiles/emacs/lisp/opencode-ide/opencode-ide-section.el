;;; opencode-ide-section.el --- Native transcript folding and anchors -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'subr-x)
(defvar-local opencode-ide-section--choices nil)
(defvar-local opencode-ide-section--records nil)
(defvar-local opencode-ide-section--overlays nil)
(defvar opencode-ide-section--building nil)
(defvar opencode-ide-prompt-editing)
(defvar opencode-ide-section-heading-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "RET") #'opencode-ide-section-toggle)
    (define-key map (kbd "TAB") #'opencode-ide-section-toggle)
    (define-key map [mouse-1] #'opencode-ide-section-mouse-toggle)
    map))

(defun opencode-ide-section-init ()
  "Initialize frontend-local section state."
  (setq opencode-ide-section--choices (make-hash-table :test 'equal))
  (add-to-invisibility-spec 'opencode-ide-section))

(defun opencode-ide-section-hidden-p (key default &optional aliases)
  "Read KEY's fold preference, inheriting an explicit ALIASES preference."
  (let ((choice (gethash key opencode-ide-section--choices 'missing)))
    (when (eq choice 'missing)
      (catch 'found
        (dolist (alias aliases)
          (let ((value (gethash alias opencode-ide-section--choices 'missing)))
            (unless (eq value 'missing)
              (setq choice value) (puthash key value opencode-ide-section--choices) (throw 'found t))))))
    (if (eq choice 'missing) default choice)))

(defun opencode-ide-section-insert (key title body hidden &optional actions)
  "Insert heading TITLE and BODY thunk for KEY, initially HIDDEN.
Record numeric ranges while building a prefix; overlays belong to the real view."
  (let ((start (point)))
    (insert (propertize (concat (if hidden "▸ " "▾ ") title)
                        'face (or (get-text-property 0 'face title) 'opencode-ide-item-summary-face) 'keymap opencode-ide-section-heading-map
                        'mouse-face 'highlight 'help-echo "RET or TAB toggles this section"
                        'opencode-section-heading key))
    (when actions (insert "  ") (funcall actions))
    (insert "\n")
    (let ((body-start (point)))
      (funcall body)
      (push (list :key key :start start :body body-start :end (point) :hidden hidden)
            opencode-ide-section--building))))

(defun opencode-ide-section-at (position)
  "Return the deepest section containing POSITION."
  (car (sort (cl-remove-if-not (lambda (record) (and (<= (plist-get record :start) position)
                                                   (< position (plist-get record :end))))
                             (copy-sequence opencode-ide-section--records))
             (lambda (a b) (< (- (plist-get a :end) (plist-get a :start))
                              (- (plist-get b :end) (plist-get b :start)))))))

(defun opencode-ide-section-reveal (overlay)
  "Permanently reveal OVERLAY for isearch, recording the user's choice."
  (with-current-buffer (overlay-buffer overlay)
    (let ((record (overlay-get overlay 'opencode-section-record)))
      (puthash (plist-get record :key) nil opencode-ide-section--choices)
      (setf (plist-get record :hidden) nil)
      (delete-overlay overlay)
      (opencode-ide-section-indicator record))))

(defun opencode-ide-section-indicator (record)
  "Refresh RECORD's disclosure glyph without entering prompt undo history."
  (let ((inhibit-read-only t) (buffer-undo-list t) (inhibit-modification-hooks t))
    (save-excursion
      (goto-char (plist-get record :start))
      ;; A display property keeps positions and the underlying text stable.
      (put-text-property (point) (1+ (point)) 'display (if (plist-get record :hidden) "▸" "▾")))))

(defun opencode-ide-section-apply (records)
  "Install RECORDS after rendering, preserving explicit fold preferences."
  (mapc #'delete-overlay opencode-ide-section--overlays)
  (setq opencode-ide-section--records records opencode-ide-section--overlays nil)
  (dolist (record records)
    (opencode-ide-section-indicator record)
    (when (plist-get record :hidden)
      (let ((overlay (make-overlay (plist-get record :body) (plist-get record :end))))
        (overlay-put overlay 'invisible 'opencode-ide-section)
        (overlay-put overlay 'opencode-section-record record)
        (overlay-put overlay 'isearch-open-invisible #'opencode-ide-section-reveal)
        (push overlay opencode-ide-section--overlays))))
  (opencode-ide-section-visible-position (point) t))

(defun opencode-ide-section-visible-position (position &optional move)
  "Return a visible heading when POSITION lies in a collapsed body.
When MOVE is non-nil, also move point there."
  (dolist (record (sort (copy-sequence opencode-ide-section--records)
                       (lambda (a b) (> (plist-get a :start) (plist-get b :start)))))
    (when (and (plist-get record :hidden) (<= (plist-get record :body) position)
               (< position (plist-get record :end)))
      (setq position (plist-get record :start))))
  (when move (goto-char position)) position)

(defun opencode-ide-section-toggle ()
  "Toggle the transcript section at point, without touching the prompt."
  (interactive)
  (let ((record (opencode-ide-section-at (point))))
    (unless record (user-error "No transcript section at point"))
    (when (boundp 'opencode-ide-prompt-editing) (setq-local opencode-ide-prompt-editing nil))
    (setf (plist-get record :hidden) (not (plist-get record :hidden)))
    (puthash (plist-get record :key) (plist-get record :hidden) opencode-ide-section--choices)
    (let ((position (point)))
      (opencode-ide-section-apply opencode-ide-section--records)
      (goto-char (opencode-ide-section-visible-position position)))
    (dolist (window (get-buffer-window-list (current-buffer) nil t))
      (set-window-point window (opencode-ide-section-visible-position (window-point window))))))

(defun opencode-ide-section-mouse-toggle (event)
  "Toggle the section heading clicked by EVENT."
  (interactive "e")
  (with-selected-window (posn-window (event-start event))
    (goto-char (posn-point (event-start event))) (opencode-ide-section-toggle)))

(defun opencode-ide-section-move (direction)
  "Move DIRECTION among visible transcript headings."
  (widen)
  (when (boundp 'opencode-ide-prompt-editing) (setq-local opencode-ide-prompt-editing nil))
  (let* ((positions (sort (mapcar (lambda (record) (plist-get record :start)) opencode-ide-section--records) #'<))
         (positions (cl-remove-if #'invisible-p positions))
         (target (if (> direction 0) (cl-find-if (lambda (p) (> p (point))) positions)
                   (car (last (cl-remove-if-not (lambda (p) (< p (point))) positions))))))
    (if target (goto-char target) (user-error "No further transcript section"))))
(defun opencode-ide-section-next () "Visit the next section." (interactive) (opencode-ide-section-move 1))
(defun opencode-ide-section-previous () "Visit the previous section." (interactive) (opencode-ide-section-move -1))

(defun opencode-ide-section-capture-anchor (position)
  "Capture POSITION using a conversation/message identity or section heading."
  (let* ((identity (get-text-property position 'opencode-message-key))
         (answer (get-text-property position 'opencode-answer))
         (section (opencode-ide-section-at position))
         (start (if answer (or (previous-single-property-change (1+ position) 'opencode-answer nil (point-min)) position)
                  (if identity (or (previous-single-property-change (1+ position) 'opencode-message-key nil (point-min)) position)
                  (and section (plist-get section :start))))))
    (list :answer answer :message identity :section (and section (plist-get section :key))
          :offset (if start (- position start) 0) :position position)))

(defun opencode-ide-section-restore-anchor (anchor limit)
  "Resolve ANCHOR within the transcript ending at LIMIT."
  (let* ((answer (plist-get anchor :answer))
         (answer-start (and answer (let ((position (point-min)) found)
           (while (and (< position limit) (not found))
             (if (equal answer (get-text-property position 'opencode-answer)) (setq found position)
               (setq position (next-single-property-change position 'opencode-answer nil limit)))) found)))
         (message (plist-get anchor :message))
         (position (and message (opencode-ide-section-find-message message limit)))
         (record (cl-find (plist-get anchor :section) opencode-ide-section--records :key (lambda (r) (plist-get r :key)) :test #'equal))
         (start (or answer-start position (and record (plist-get record :start)))))
    (opencode-ide-section-visible-position
     (min (max (point-min) (if start (+ start (plist-get anchor :offset)) (plist-get anchor :position)))
          (max (point-min) (1- limit))))))

(defun opencode-ide-section-find-message (identity limit)
  "Find an equal message IDENTITY before LIMIT, including recreated list keys."
  (let ((position (point-min)) found)
    (while (and (< position limit) (not found))
      (if (equal (get-text-property position 'opencode-message-key) identity) (setq found position)
        (setq position (next-single-property-change position 'opencode-message-key nil limit))))
    found))

(provide 'opencode-ide-section)
;;; opencode-ide-section.el ends here
