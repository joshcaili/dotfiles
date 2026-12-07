;;; opencode-ide-review-actions.el --- Retained drafts and hunk decisions -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later

(require 'cl-lib)
(require 'ediff)
(require 'subr-x)
(require 'opencode-ide-core)

(declare-function opencode-ide-review-recovery-get "opencode-ide-review-recovery" (session id))
(declare-function opencode-ide-review-recovery-save "opencode-ide-review-recovery" ())
(declare-function opencode-ide-files "opencode-ide-files" (&optional instance))
(defvar opencode-ide-review-recovery--operations)
(defvar opencode-ide-v2--reviews)

(cl-defstruct (opencode-ide-review-draft (:constructor opencode-ide-review-draft--make))
  session identity path operation index before after accepted kind file-decision
  finished controls baseline initial-after historical locked comparison-before proposal-state)
(defvar opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
(defvar opencode-ide-review-actions--sessions (make-hash-table :test 'eq :weakness 'key))
(defvar-local opencode-ide-review-actions--draft nil)
(defvar-local opencode-ide-review-actions--control nil)
(defvar-local opencode-ide-review-actions--key nil)
(defvar-local opencode-ide-review-actions--hunks nil)
(defvar-local opencode-ide-review-actions--dirty nil)
(defvar-local opencode-ide-review-actions--timer nil)
(defvar opencode-ide-review-actions--changing nil)

(defun opencode-ide-review-actions-set-mode (path)
  "Use PATH's editing mode in the current snapshot without visiting a file."
  (let ((mode (assoc-default path auto-mode-alist #'string-match)))
    (when (functionp mode)
      (condition-case nil (funcall mode) (error (fundamental-mode))))))

(defun opencode-ide-review-actions--disk (path)
  "Return PATH's existence, resolved name, digest, decoded text and coding."
  (if (not (file-exists-p path)) (list nil nil nil "" nil)
    (list t (file-truename path)
          (with-temp-buffer (set-buffer-multibyte nil) (insert-file-contents-literally path)
                            (secure-hash 'sha256 (current-buffer)))
          (with-temp-buffer (insert-file-contents path) (buffer-string))
          (with-temp-buffer (insert-file-contents path) buffer-file-coding-system))))

(defun opencode-ide-review-actions--decoded-text (text coding)
  "Normalize raw TEXT line endings when CODING describes a DOS text buffer."
  (if (and coding (eq (coding-system-eol-type coding) 1))
      (replace-regexp-in-string "\r\n" "\n" text t t)
    text))

(defun opencode-ide-review-actions-draft (session item &optional historical)
  "Return the shared draft for SESSION's ITEM, optionally HISTORICAL.
Operation and file index identify proposals before their review opens."
  (let* ((owner (or (gethash session opencode-ide-review-actions--sessions)
                    (puthash session (make-symbol "review-owner") opencode-ide-review-actions--sessions)))
         (operation (alist-get 'operationID item)) (index (alist-get 'fileIndex item))
         (path (or (alist-get 'destination item) (alist-get 'path item)))
         (identity (if (and operation (integerp index)) (list owner operation index)
                     (list owner (alist-get 'sessionID item) (alist-get 'toolID item) path
                           (secure-hash 'sha256 (concat (or (alist-get 'before item) "") "\0"
                                                       (or (alist-get 'after item) ""))))))
         (existing (gethash identity opencode-ide-review-actions--drafts)))
    (or existing
        (let* ((record (and operation (fboundp 'opencode-ide-review-recovery-get)
                            (ignore-errors (opencode-ide-review-recovery-get session operation))))
               (original (and (integerp index) (nth index (alist-get 'changes record))))
               (saved (and (integerp index)
                           (alist-get (intern (number-to-string index)) (alist-get 'drafts record))))
               (state (or (alist-get 'reviewState saved) (alist-get 'reviewState item)))
               (approved (and (integerp index) (nth index (alist-get 'accepted record))))
               (after (or (alist-get 'text saved) approved (alist-get 'after item) (alist-get 'after original) ""))
               (kind (unless historical
                       (cond ((or (alist-get 'destination item) (alist-get 'destination original)) "rename")
                             ((member (or (alist-get 'kind item) (alist-get 'kind original)) '("add" "delete"))
                              (or (alist-get 'kind item) (alist-get 'kind original))))))
               (draft (opencode-ide-review-draft--make
                       :session session :identity identity :path path :operation operation :index index
                       :before (or (alist-get 'before item) (alist-get 'before original)
                                   (and (not historical) (nth 3 (opencode-ide-review-actions--disk (alist-get 'path item)))) "") :after after :initial-after (or (alist-get 'after original) (alist-get 'after item) after)
                       :proposal-state (alist-get 'proposals state)
                       :accepted (append (alist-get 'accepted state) nil) :kind kind
                       :file-decision (alist-get 'fileDecision state)
                       :finished (if state (eq (alist-get 'finished state) t) (and approved t)) :historical historical
                       :baseline (and historical (opencode-ide-review-actions--disk path)))))
          (puthash identity draft opencode-ide-review-actions--drafts)
          draft))))

(defun opencode-ide-review-actions-state (draft)
  "Return data-only hunk decisions for DRAFT's recovery journal."
  `((proposals . ,(opencode-ide-review-draft-proposal-state draft))
    (accepted . ,(vconcat (opencode-ide-review-draft-accepted draft)))
    (fileDecision . ,(opencode-ide-review-draft-file-decision draft))
    (finished . ,(if (opencode-ide-review-draft-finished draft) t :json-false))))

(defun opencode-ide-review-actions-capture ()
  "Copy retained proposal drafts into their existing recovery records."
  (when (boundp 'opencode-ide-review-recovery--operations)
    (maphash
     (lambda (_ draft)
       (when-let* ((operation (opencode-ide-review-draft-operation draft))
                   (index (opencode-ide-review-draft-index draft))
                   (entry (gethash operation opencode-ide-review-recovery--operations))
                   ((eq (plist-get entry :session) (opencode-ide-review-draft-session draft)))
                   (record (plist-get entry :record)))
         (let* ((key (intern (number-to-string index)))
                (saved (alist-get key (alist-get 'drafts record))))
           (setf (alist-get 'text saved) (opencode-ide-review-draft-after draft)
                 (alist-get 'reviewState saved) (opencode-ide-review-actions-state draft)
                 (alist-get key (alist-get 'drafts record)) saved))))
     opencode-ide-review-actions--drafts)))

(defun opencode-ide-review-actions-finalize (session operation)
  "Reconcile every draft in SESSION's OPERATION before native execution.
Lock resolved drafts atomically, or return the indices requiring renewed review."
  (let* ((record (opencode-ide-review-recovery-get session operation))
         (index 0) drafts pending)
    (dolist (change (alist-get 'changes record))
      (let ((draft (opencode-ide-review-actions-draft
                    session (append `((operationID . ,operation) (fileIndex . ,index)) change))))
        (dolist (control (opencode-ide-review-draft-controls draft))
          (when (buffer-live-p control)
            (with-current-buffer control (opencode-ide-review-actions--flush))))
        (unless (opencode-ide-review-draft-finished draft) (push index pending))
        (push draft drafts)
        (cl-incf index)))
    (setq drafts (nreverse drafts))
    (unless pending
      (dolist (draft drafts)
        (setf (opencode-ide-review-draft-locked draft) t)))
    (opencode-ide-review-actions-capture)
    `((ready . ,(if pending :json-false t)) (pending . ,(vconcat (nreverse pending)))
      (contents . ,(vconcat (mapcar #'opencode-ide-review-draft-after drafts)))
      (decisions . ,(vconcat (mapcar #'opencode-ide-review-draft-file-decision drafts))))))

(defun opencode-ide-review-actions-status (session data)
  "Release draft locks when SESSION's operation in DATA ends or fails."
  (when (member (alist-get 'status data) '("applied" "unchanged" "rejected" "cancelled" "failed" "conflicting" "uncertain"))
    (maphash
     (lambda (_ draft)
       (when (and (eq session (opencode-ide-review-draft-session draft))
                  (equal (alist-get 'operationID data) (opencode-ide-review-draft-operation draft)))
         (setf (opencode-ide-review-draft-locked draft) nil)))
     opencode-ide-review-actions--drafts)))

(defvar opencode-ide-review-actions-mode-map
  (let ((map (make-sparse-keymap)))
    (dolist (entry '(("C-c C-a" . opencode-ide-review-accept-hunk)
                     ("C-c C-d" . opencode-ide-review-decline-hunk)
                     ("C-c C-n" . opencode-ide-review-next-hunk)
                     ("C-c C-p" . opencode-ide-review-previous-hunk)
                     ("C-c C-f" . opencode-ide-review-finish)
                     ("C-c a" . opencode-ide-review-accept-file)
                     ("C-c d" . opencode-ide-review-decline-file)
                     ("C-c C-k" . opencode-ide-review-cancel)
                     ("s-b" . opencode-ide-review-actions-toggle-files)))
      (define-key map (kbd (car entry)) (cdr entry)))
    map))

(defun opencode-ide-review-actions-toggle-files ()
  "Toggle this review's changes tree with Command-b during OpenCode Ediff."
  (interactive)
  (let* ((draft opencode-ide-review-actions--draft)
         (session (and draft (opencode-ide-review-draft-session draft)))
         (control opencode-ide-review-actions--control))
    (unless (and session (buffer-live-p control)
                 (with-current-buffer control
                   (and (boundp 'ediff-buffer-A) (buffer-live-p ediff-buffer-A)
                        (boundp 'ediff-buffer-B) (buffer-live-p ediff-buffer-B))))
      (user-error "No active OpenCode file review"))
    (unless (fboundp 'opencode-ide-files)
      (user-error "OpenCode changes tree is unavailable"))
    (opencode-ide-files session)))

;; `defvar' preserves the existing map when this module is reloaded in a
;; running Emacs.  Apply the review-only binding on every load as well.
(define-key opencode-ide-review-actions-mode-map (kbd "s-b")
  #'opencode-ide-review-actions-toggle-files)

(define-minor-mode opencode-ide-review-actions-mode
  "Review OpenCode changes without modifying the original snapshot."
  :lighter nil :keymap opencode-ide-review-actions-mode-map)

(defun opencode-ide-review-actions--resolve ()
  "Resolve this pane or control's live review."
  (unless (buffer-live-p opencode-ide-review-actions--control)
    (user-error "No OpenCode comparison here"))
  (unless (get-buffer-window opencode-ide-review-actions--control t)
    ;; Pane commands remain usable after the control panel was hidden. Idle
    ;; refreshes never take this path or steal another comparison's layout.
    (display-buffer opencode-ide-review-actions--control
                    '((display-buffer-at-bottom) (window-height . 3))))
  opencode-ide-review-actions--control)

(defun opencode-ide-review-actions--text (buffer start end)
  "Read BUFFER's plain text between START and END."
  (with-current-buffer buffer (buffer-substring-no-properties start end)))

(defun opencode-ide-review-actions--binding (command)
  "Describe COMMAND's actual binding in the hovered buffer."
  (let ((key (where-is-internal command nil t)))
    (if key (key-description key) (format "M-x %s" command))))

(defun opencode-ide-review-actions--help (window object position)
  "Describe the hunk at POSITION in hovered OBJECT using active bindings."
  (let ((buffer (cond ((bufferp object) object) ((overlayp object) (overlay-buffer object))
                      ((window-live-p window) (window-buffer window)))))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (buffer-live-p opencode-ide-review-actions--control)
          (when (and (stringp object) (integerp position) (< position (length object)))
            (setq position (or (get-text-property position 'opencode-review-position object) position)))
          (let* ((control opencode-ide-review-actions--control)
                 (hunk (with-current-buffer control
                         (or (opencode-ide-review-actions--at buffer position)
                             (and (stringp object)
                                  (cl-find-if
                                   (lambda (hunk)
                                     (= position (overlay-end (plist-get hunk (if (eq buffer ediff-buffer-A) :a :b)))))
                                   opencode-ide-review-actions--hunks)))))
                 (draft (buffer-local-value 'opencode-ide-review-actions--draft control)))
            (format "%s — Accept (%s), Decline (%s); next/previous (%s / %s); Finish (%s)"
                    (if (and hunk (member (plist-get hunk :id) (opencode-ide-review-draft-accepted draft)))
                        "Accepted" "Unresolved hunk")
                    (opencode-ide-review-actions--binding #'opencode-ide-review-accept-hunk)
                    (opencode-ide-review-actions--binding #'opencode-ide-review-decline-hunk)
                    (opencode-ide-review-actions--binding #'opencode-ide-review-next-hunk)
                    (opencode-ide-review-actions--binding #'opencode-ide-review-previous-hunk)
                    (opencode-ide-review-actions--binding #'opencode-ide-review-finish))))))))

(defvar-local opencode-ide-review-actions--proposals nil)
(defvar-local opencode-ide-review-actions--edit-state nil)
(defvar-local opencode-ide-review-actions--undo-entry nil)
(defvar opencode-ide-review-actions--deciding nil)

(defcustom opencode-ide-review-keep-updating t
  "When non-nil, edits inside proposals keep updating their review diff.
When nil, editing a proposal accepts it. Applies to all reviews."
  :type 'boolean :group 'opencode-ide)

(defun opencode-ide-review-toggle-edit-behavior ()
  "Toggle proposal editing behavior globally, for future edits."
  (interactive)
  (setq opencode-ide-review-keep-updating (not opencode-ide-review-keep-updating))
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (and opencode-ide-review-actions--draft
                 (eq buffer opencode-ide-review-actions--control))
        (opencode-ide-review-actions--headers))))
  (message "Proposal edits: %s" (if opencode-ide-review-keep-updating "Keep updating" "Accept when edited")))

(define-key opencode-ide-review-actions-mode-map (kbd "C-c C-t")
  #'opencode-ide-review-toggle-edit-behavior)

(defun opencode-ide-review-actions--snapshot ()
  "Serialize proposal ownership and decisions in the current control."
  (mapcar (lambda (h)
            (let ((a (plist-get h :a)) (b (plist-get h :b)))
              (list (plist-get h :id) (overlay-start a) (overlay-end a)
                    (overlay-start b) (overlay-end b)
                    (and (member (plist-get h :id)
                                 (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft)) t))))
          opencode-ide-review-actions--proposals))

(defun opencode-ide-review-actions--restore-ownership (control state inverse)
  "Restore CONTROL's STATE after text undo; register INVERSE for redo."
  (unless (eq buffer-undo-list t)
    (push (list 'apply #'opencode-ide-review-actions--restore-ownership control inverse state) buffer-undo-list))
  (when (buffer-live-p control)
    (with-current-buffer control
      (setf (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft) nil)
      (cl-mapc (lambda (h entry)
                 (move-overlay (plist-get h :a) (nth 1 entry) (nth 2 entry))
                 (move-overlay (plist-get h :b) (nth 3 entry) (nth 4 entry))
                 (when (nth 5 entry)
                   (push (car entry) (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft))))
               opencode-ide-review-actions--proposals state)
      (opencode-ide-review-actions--refresh))))

(defun opencode-ide-review-actions--refresh (&rest _)
  "Refresh only agent-owned ranges; Ediff's full diff is alignment data."
  (when (and opencode-ide-review-actions--draft
             (eq (current-buffer) opencode-ide-review-actions--control))
    (setq opencode-ide-review-actions--hunks
          (cl-remove-if
           (lambda (h)
             (let ((a (plist-get h :a)) (b (plist-get h :b)))
               (equal (opencode-ide-review-actions--text ediff-buffer-A (overlay-start a) (overlay-end a))
                      (opencode-ide-review-actions--text ediff-buffer-B (overlay-start b) (overlay-end b)))))
           opencode-ide-review-actions--proposals))
    (setf (opencode-ide-review-draft-proposal-state opencode-ide-review-actions--draft)
          (opencode-ide-review-actions--snapshot))
    (opencode-ide-review-actions--headers)))

(defun opencode-ide-review-actions--pending ()
  "Return unresolved agent proposals."
  (cl-remove-if (lambda (h) (member (plist-get h :id)
                                   (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft)))
                opencode-ide-review-actions--hunks))

(defvar-local opencode-ide-review-actions--manual-overlays nil)

(defun opencode-ide-review-actions--manual-highlights ()
  "Show live manual differences without adding reviewable proposals."
  (mapc #'delete-overlay opencode-ide-review-actions--manual-overlays)
  (setq opencode-ide-review-actions--manual-overlays nil)
  (dotimes (n ediff-number-of-differences)
    (let* ((a (ediff-get-diff-overlay n 'A)) (b (ediff-get-diff-overlay n 'B))
           (kind (cond ((= (overlay-start a) (overlay-end a)) 'added)
                       ((= (overlay-start b) (overlay-end b)) 'deleted) (t 'modified)))
           (face (intern (format "opencode-ide-diff-%s" kind))))
      (dolist (side '(:a :b))
        (let* ((source (if (eq side :a) a b))
               (start (overlay-start source)) (end (overlay-end source))
               (segments (list (cons start end))))
          ;; Ediff can merge adjacent agent and manual changes into one
          ;; region. Subtract ownership ranges so accepted proposals stay
          ;; plain and only ordinary edits receive these visual overlays.
          (dolist (h opencode-ide-review-actions--proposals)
            (let* ((owned (plist-get h side))
                   (beg (overlay-start owned)) (finish (overlay-end owned)))
              (setq segments
                    (cl-mapcan
                     (lambda (segment)
                       (let ((lo (car segment)) (hi (cdr segment)))
                         (cond
                          ((= lo hi)
                           (unless (if (= beg finish) (= lo beg) (and (<= beg lo) (< lo finish)))
                             (list segment)))
                          ((or (= beg finish) (<= hi beg) (>= lo finish)) (list segment))
                          (t (append (when (< lo beg) (list (cons lo beg)))
                                     (when (> hi finish) (list (cons finish hi))))))))
                     segments))))
          (dolist (segment segments)
            (let ((overlay (make-overlay (car segment) (cdr segment) (overlay-buffer source))))
              (overlay-put overlay 'face face)
              (overlay-put overlay 'priority 105)
              (overlay-put overlay 'help-echo "Your edit · live comparison")
              (when (= (car segment) (cdr segment))
                (overlay-put overlay 'after-string (propertize " " 'face face)))
              (push overlay opencode-ide-review-actions--manual-overlays))))))))

(defvar-local opencode-ide-review-actions--refined-overlays nil)
(defvar opencode-ide-review-actions--refining nil)

(defun opencode-ide-review-actions--refined-highlights ()
  "Paint changed words only within visible manual or pending proposal ranges."
  (mapc #'delete-overlay opencode-ide-review-actions--refined-overlays)
  (setq opencode-ide-review-actions--refined-overlays nil)
  (let ((opencode-ide-review-actions--refining t)
        (visible (append opencode-ide-review-actions--manual-overlays
                         (cl-mapcan (lambda (h) (list (plist-get h :a) (plist-get h :b)))
                                    (opencode-ide-review-actions--pending)))))
    (dotimes (n ediff-number-of-differences)
      (let ((a (ediff-get-diff-overlay n 'A)) (b (ediff-get-diff-overlay n 'B)))
        ;; Refine edited regions even when the caret is in another hunk.
        ;; Ediff caches these vectors until the next recomputation.
        (when (and (eq ediff-auto-refine 'on)
                   (< (overlay-start a) (overlay-end a))
                   (< (overlay-start b) (overlay-end b))
                   (<= (max (- (overlay-end a) (overlay-start a))
                            (- (overlay-end b) (overlay-start b))) ediff-auto-refine-limit)
                   (null (ediff-get-fine-diff-vector n 'A)))
          (ediff-make-fine-diffs n))
        (dolist (side '(A B))
          (mapc
           (lambda (fine)
             ;; Keep Ediff's own fine overlays hidden: one can span both an
             ;; accepted proposal and an adjacent ordinary edit.
             (overlay-put fine 'face nil)
             (dolist (base visible)
               (when (and (eq (overlay-buffer base) (overlay-buffer fine))
                          (overlay-get base 'face))
                 (let ((start (max (overlay-start base) (overlay-start fine)))
                       (end (min (overlay-end base) (overlay-end fine))))
                   (when (< start end)
                     (let ((overlay (make-overlay start end (overlay-buffer fine))))
                       (overlay-put overlay 'face
                                    (intern (concat (symbol-name (overlay-get base 'face)) "-refined")))
                       (overlay-put overlay 'priority 120)
                       (push overlay opencode-ide-review-actions--refined-overlays)))))))
           (ediff-get-fine-diff-vector n side)))))))

(defun opencode-ide-review-actions--decision-highlights (&rest _)
  "Paint live differences while retaining agent-only review decisions."
  (when (and opencode-ide-review-actions--draft
             (not opencode-ide-review-actions--refining)
             (eq (current-buffer) opencode-ide-review-actions--control))
    (dolist (buffer (list ediff-buffer-A ediff-buffer-B))
      (with-current-buffer buffer
        (dolist (overlay (overlays-in (point-min) (point-max)))
          (when (or (overlay-get overlay 'ediff-diff-num)
                    (overlay-get overlay 'ediff-fine-diff))
            (overlay-put overlay 'face nil)))))
    (dotimes (n ediff-number-of-differences)
      (dolist (side '(A B))
        (dolist (overlay (cons (ediff-get-diff-overlay n side)
                              (append (ediff-get-fine-diff-vector n side) nil)))
          (when (overlayp overlay) (overlay-put overlay 'face nil)))))
    (dolist (entry ediff-current-diff-overlay-alist)
      (when (and (boundp (cdr entry)) (overlayp (symbol-value (cdr entry))))
        (overlay-put (symbol-value (cdr entry)) 'face nil)))
    (opencode-ide-review-actions--manual-highlights)
    (dolist (h opencode-ide-review-actions--proposals)
      (let* ((a (plist-get h :a)) (b (plist-get h :b))
             (pending (memq h (opencode-ide-review-actions--pending)))
             (kind (cond ((= (overlay-start a) (overlay-end a)) 'added)
                         ((= (overlay-start b) (overlay-end b)) 'deleted) (t 'modified)))
             (face (intern (format "opencode-ide-diff-%s" kind))))
        (dolist (overlay (list a b))
          (overlay-put overlay 'face (and pending face))
          (overlay-put overlay 'help-echo #'opencode-ide-review-actions--help)
          (overlay-put overlay 'after-string
                       (when (and pending (= (overlay-start overlay) (overlay-end overlay)))
                         (propertize " " 'face face 'opencode-review-position (overlay-start overlay)
                                     'help-echo #'opencode-ide-review-actions--help))))))
    (opencode-ide-review-actions--refined-highlights)))

(defun opencode-ide-review-actions--headers ()
  "Show editability, unresolved counts and structural decisions."
  (let* ((draft opencode-ide-review-actions--draft)
         (count (length (opencode-ide-review-actions--pending)))
         (name (file-name-nondirectory (opencode-ide-review-draft-path draft)))
         (operation (when (opencode-ide-review-draft-kind draft)
                      (format " · %s: %s (F Accept file / X Decline file in control)"
                              (opencode-ide-review-draft-kind draft)
                              (or (opencode-ide-review-draft-file-decision draft) "unresolved")))))
    (with-current-buffer ediff-buffer-A
      (setq-local header-line-format
                  (format " Before (read-only) · C-c C-a Accept · C-c C-d Decline — %s" name)))
    (with-current-buffer ediff-buffer-B
      (setq-local header-line-format
                  (format " After (editable) · C-c C-a Accept · C-c C-d Decline · %d unresolved — %s%s"
                          count name (concat (or operation "") " · Edits: "
                                            (if opencode-ide-review-keep-updating "Keep updating" "Accept when edited")
                                            " (C-c C-t toggles)"))))
    (setq-local header-line-format
                (concat " Control panel: a Accept · d Decline · n/p Unresolved · A/D All · f/q Finish · C-c C-k Cancel"
                        (when opencode-ide-review-actions--key " · Last decision finishes review")
                        (or operation "")))
    (opencode-ide-review-actions--decision-highlights)
    (force-mode-line-update t)))

(defun opencode-ide-review-actions--at (buffer position)
  "Find BUFFER's hunk at POSITION, including a zero-width side."
  (let ((side (if (eq buffer ediff-buffer-A) :a :b)))
    (cl-find-if (lambda (hunk)
                  (let ((overlay (plist-get hunk side)))
                    (and (overlay-buffer overlay) (integer-or-marker-p position)
                         (<= (overlay-start overlay) position)
                         (if (= (overlay-start overlay) (overlay-end overlay))
                             (= position (overlay-start overlay))
                           (< position (overlay-end overlay)))))) opencode-ide-review-actions--hunks)))

(defun opencode-ide-review-actions--flush ()
  "Recompute dirty Ediff ranges synchronously before a decision."
  (when (timerp opencode-ide-review-actions--timer) (cancel-timer opencode-ide-review-actions--timer))
  (setq opencode-ide-review-actions--timer nil)
  (unless (and opencode-ide-review-actions--dirty (not (get-buffer-window (current-buffer) t)))
    (when opencode-ide-review-actions--dirty
      (setq opencode-ide-review-actions--dirty nil)
      (let ((opencode-ide-review-actions--changing t))
        (opencode-ide-review-actions--ediff #'ediff-update-diffs)))
    (opencode-ide-review-actions--refresh)))

(defun opencode-ide-review-actions--ediff (function &rest arguments)
  "Call Ediff FUNCTION with ARGUMENTS from its control window.
Ediff's recentering restores the selected window's buffer, so merely binding
the current buffer while a comparison pane is selected is insufficient."
  (if-let* ((window (get-buffer-window (current-buffer) t)))
      (with-selected-window window (apply function arguments))
    (save-selected-window (apply function arguments))))

(defun opencode-ide-review-actions--before-change (start end)
  "Protect the original and capture ownership before edits to After."
  (when (buffer-live-p opencode-ide-review-actions--control)
    (when (eq (current-buffer) (buffer-local-value 'ediff-buffer-A opencode-ide-review-actions--control))
      (user-error "Before is an immutable snapshot; edit After instead"))
    (when (opencode-ide-review-draft-locked opencode-ide-review-actions--draft)
      (user-error "This operation is applying; its draft is locked"))
    (unless undo-in-progress
      (setq opencode-ide-review-actions--edit-state
            (with-current-buffer opencode-ide-review-actions--control
              (list start end (opencode-ide-review-actions--snapshot))))
      (unless (eq buffer-undo-list t)
        (setq opencode-ide-review-actions--undo-entry
              (list 'apply #'opencode-ide-review-actions--restore-ownership
                    opencode-ide-review-actions--control (nth 2 opencode-ide-review-actions--edit-state) nil))
        (push opencode-ide-review-actions--undo-entry buffer-undo-list)))))

(defun opencode-ide-review-actions--changed (start end old-length)
  "Update proposal ownership after a right-side edit without touching Before."
  (when (buffer-live-p opencode-ide-review-actions--control)
    (let ((control opencode-ide-review-actions--control)
          (state opencode-ide-review-actions--edit-state)
          (entry opencode-ide-review-actions--undo-entry)
          (text (buffer-substring-no-properties (point-min) (point-max)))
          assigned)
      (with-current-buffer control
        (unless undo-in-progress
          (cl-mapc
           (lambda (h saved)
             (let* ((beg (nth 3 saved)) (finish (nth 4 saved))
                    (old-end (+ start old-length)) (delta (- end old-end))
                    (touch (if (= start old-end)
                               (if (= beg finish) (= start beg) (and (<= beg start) (< start finish)))
                             (and (<= beg old-end) (< start finish) (> old-end beg))))
                    (new-beg (cond ((< beg start) beg) ((>= beg old-end) (+ beg delta)) (t start)))
                    (new-end (cond ((<= finish start) finish) ((>= finish old-end) (+ finish delta)) (t end))))
               (when touch
                 ;; A replacement spanning several proposals belongs to the
                 ;; first one only; later ranges retain only their suffixes.
                 (if assigned
                     (setq new-beg end new-end (max end new-end))
                   (setq new-beg (min beg start) new-end (max new-beg new-end end)
                         assigned t))
                 (if (and (not opencode-ide-review-keep-updating) (not opencode-ide-review-actions--deciding))
                     (cl-pushnew (plist-get h :id) (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft) :test #'equal)
                   (setf (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft)
                         (delete (plist-get h :id) (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft)))))
               (move-overlay (plist-get h :b) (max 1 new-beg) (max 1 new-end))))
           opencode-ide-review-actions--proposals (nth 2 state))
          (when entry (setcar (nthcdr 4 entry) (opencode-ide-review-actions--snapshot))))
        (setf (opencode-ide-review-draft-after opencode-ide-review-actions--draft) text
              (opencode-ide-review-draft-finished opencode-ide-review-actions--draft) nil)
        (setq opencode-ide-review-actions--dirty t)
        (when (timerp opencode-ide-review-actions--timer) (cancel-timer opencode-ide-review-actions--timer))
        (setq opencode-ide-review-actions--timer
              (run-with-idle-timer 0.15 nil
                (lambda () (when (buffer-live-p control)
                             (with-current-buffer control (opencode-ide-review-actions--flush))))))))))

(defun opencode-ide-review-actions--detach ()
  "Release a control while retaining its draft text and choices."
  (when (eq (current-buffer) opencode-ide-review-actions--control)
    (when (timerp opencode-ide-review-actions--timer) (cancel-timer opencode-ide-review-actions--timer))
    (mapc #'delete-overlay opencode-ide-review-actions--manual-overlays)
    (setq opencode-ide-review-actions--manual-overlays nil)
    (mapc #'delete-overlay opencode-ide-review-actions--refined-overlays)
    (setq opencode-ide-review-actions--refined-overlays nil)
    (dolist (h opencode-ide-review-actions--proposals)
      (delete-overlay (plist-get h :a)) (delete-overlay (plist-get h :b)))
    (setq opencode-ide-review-actions--proposals nil)
    (when opencode-ide-review-actions--draft
      (setf (opencode-ide-review-draft-controls opencode-ide-review-actions--draft)
            (delq (current-buffer) (opencode-ide-review-draft-controls opencode-ide-review-actions--draft))))))

(defun opencode-ide-review-actions--text-ranges (before after)
  "Return character ranges of zero-context line differences in BEFORE and AFTER."
  (require 'diff)
  (let ((a (generate-new-buffer " *proposal old*"))
        (b (generate-new-buffer " *proposal new*"))
        (output (generate-new-buffer " *proposal diff*")) ranges)
    (unwind-protect
        (progn
          (with-current-buffer a (insert before))
          (with-current-buffer b (insert after))
          (diff-no-select a b "-U0" t output)
          (with-current-buffer output
            (goto-char (point-min))
            (while (re-search-forward "^@@ -\\([0-9]+\\)\\(?:,\\([0-9]+\\)\\)? [+]\\([0-9]+\\)\\(?:,\\([0-9]+\\)\\)? @@" nil t)
              (let ((line-a (string-to-number (match-string 1)))
                    (count-a (if (match-string 2) (string-to-number (match-string 2)) 1))
                    (line-b (string-to-number (match-string 3)))
                    (count-b (if (match-string 4) (string-to-number (match-string 4)) 1)))
                (push (append
                       (with-current-buffer a
                         (goto-char 1) (forward-line (if (= count-a 0) line-a (1- line-a)))
                         (let ((start (point))) (forward-line count-a) (list start (point))))
                       (with-current-buffer b
                         (goto-char 1) (forward-line (if (= count-b 0) line-b (1- line-b)))
                         (let ((start (point))) (forward-line count-b) (list start (point))))) ranges)))))
      (mapc #'kill-buffer (list a b output)))
    (nreverse ranges)))

(defun opencode-ide-review-actions--initial-proposals (draft)
  "Recover agent ownership from DRAFT's original proposal, then map manual edits."
  (let* ((original (opencode-ide-review-draft-before draft))
         (initial (opencode-ide-review-draft-initial-after draft))
         (ranges (opencode-ide-review-actions--text-ranges original initial))
         (edits (reverse (opencode-ide-review-actions--text-ranges initial (opencode-ide-review-draft-after draft)))))
    (cl-loop for range in ranges collect
             (let* ((a (nth 0 range)) (ae (nth 1 range)) (b (nth 2 range)) (be (nth 3 range))
                    (id (secure-hash 'sha256
                         (prin1-to-string (list a ae (substring original (1- a) (1- ae))
                                               (substring initial (1- b) (1- be)))))))
               (dolist (edit edits)
                 (let* ((start (nth 0 edit)) (end (nth 1 edit))
                        (replacement (- (nth 3 edit) (nth 2 edit)))
                        (delta (- replacement (- end start))))
                   (setq b (cond ((< b start) b) ((>= b end) (+ b delta)) (t start))
                         be (cond ((<= be start) be) ((>= be end) (+ be delta)) (t (+ start replacement))))))
               (list id a ae b (max b be)
                     (and (member id (opencode-ide-review-draft-accepted draft)) t))))))

(defun opencode-ide-review-actions-attach (control draft &optional key)
  "Attach CONTROL to shared DRAFT; KEY identifies an active bridge review."
  (with-current-buffer control
    (setq-local opencode-ide-review-actions--draft draft
                opencode-ide-review-actions--control control opencode-ide-review-actions--key key)
    (unless opencode-ide-review-actions--proposals
      (let ((saved (opencode-ide-review-draft-proposal-state draft)))
        (unless saved
          (setq saved (opencode-ide-review-actions--initial-proposals draft)))
        (setq saved (mapcar (lambda (entry) (append entry nil)) (append saved nil)))
        (cl-loop for entry in saved for n from 0 do
                 (let ((a (make-overlay (nth 1 entry) (nth 2 entry) ediff-buffer-A))
                       (b (make-overlay (nth 3 entry) (nth 4 entry) ediff-buffer-B)))
                   (when (eq (nth 5 entry) t)
                     (cl-pushnew (car entry) (opencode-ide-review-draft-accepted draft) :test #'equal))
                   (dolist (o (list a b)) (overlay-put o 'priority 110))
                   (push (list :id (car entry) :index n :a a :b b
                               :before (opencode-ide-review-actions--text ediff-buffer-A (nth 1 entry) (nth 2 entry)))
                         opencode-ide-review-actions--proposals)))
        (setq opencode-ide-review-actions--proposals (nreverse opencode-ide-review-actions--proposals))))
    (cl-pushnew control (opencode-ide-review-draft-controls draft))
    (dolist (buffer (list control ediff-buffer-A ediff-buffer-B))
      (with-current-buffer buffer
        (setq-local opencode-ide-review-actions--draft draft opencode-ide-review-actions--control control)
        (opencode-ide-review-actions-mode 1)))
    (with-current-buffer ediff-buffer-A
      (setq buffer-read-only t)
      (add-hook 'before-change-functions #'opencode-ide-review-actions--before-change nil t))
    (with-current-buffer ediff-buffer-B
      (setq buffer-read-only nil)
      (add-hook 'before-change-functions #'opencode-ide-review-actions--before-change nil t)
      (add-hook 'after-change-functions #'opencode-ide-review-actions--changed nil t))
    (let ((map (copy-keymap (current-local-map))))
      (dolist (entry '(("t" . opencode-ide-review-toggle-edit-behavior) ("a" . opencode-ide-review-accept-hunk) ("d" . opencode-ide-review-decline-hunk)
                       ("n" . opencode-ide-review-next-hunk) ("p" . opencode-ide-review-previous-hunk)
                       ("A" . opencode-ide-review-accept-all) ("D" . opencode-ide-review-decline-all)
                       ("F" . opencode-ide-review-accept-file) ("X" . opencode-ide-review-decline-file)
                       ("f" . opencode-ide-review-finish) ("q" . opencode-ide-review-finish)))
        (define-key map (kbd (car entry)) (cdr entry)))
      (use-local-map map))
    (add-hook 'kill-buffer-hook #'opencode-ide-review-actions--detach nil t)
    (add-hook 'ediff-cleanup-hook #'opencode-ide-review-actions--detach nil t)
    (opencode-ide-review-actions--refresh)))

(defun opencode-ide-review-actions--target (buffer position)
  "Select BUFFER's hunk at POSITION, or the control's selected hunk."
  (or (if (eq buffer (current-buffer))
          (if (< ediff-current-difference 0) (car opencode-ide-review-actions--hunks)
            (cl-find ediff-current-difference opencode-ide-review-actions--hunks
                     :key (lambda (hunk) (plist-get hunk :index))))
        (opencode-ide-review-actions--at buffer position))
      (user-error "No hunk at point; use C-c C-n or C-c C-p to navigate")))

(defun opencode-ide-review-actions--navigate (direction &optional quiet reference)
  "Select the next unresolved hunk in DIRECTION, wrapping at the ends.
QUIET suppresses the completion message. REFERENCE overrides the current index."
  (let* ((pending (opencode-ide-review-actions--pending))
         (ordered (if (> direction 0) pending (reverse pending)))
         (target (or (cl-find-if (lambda (hunk) (> (* direction (- (plist-get hunk :index) (or reference ediff-current-difference))) 0)) ordered)
                     (car ordered))))
    (if target
        (progn
          (setq ediff-current-difference (plist-get target :index))
          (dolist (side '(:a :b))
            (let* ((overlay (plist-get target side)) (window (get-buffer-window (overlay-buffer overlay) t)))
              (when window (set-window-point window (overlay-start overlay))))))
      (unless quiet (message "All text hunks resolved; use Finish (C-c C-f)")))))

(defun opencode-ide-review-next-hunk ()
  "Go to the next unresolved OpenCode hunk."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (opencode-ide-review-actions--flush) (opencode-ide-review-actions--navigate 1)))
(defun opencode-ide-review-previous-hunk ()
  "Go to the previous unresolved OpenCode hunk."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (opencode-ide-review-actions--flush) (opencode-ide-review-actions--navigate -1)))

(defun opencode-ide-review-actions--decide (accept)
  "Resolve the hunk at point by ACCEPT, retaining or restoring After text."
  (let ((buffer (current-buffer)) (position (point)))
    (with-current-buffer (opencode-ide-review-actions--resolve)
      (opencode-ide-review-actions--flush)
      (let* ((hunk (opencode-ide-review-actions--target buffer position))
             (draft opencode-ide-review-actions--draft))
        (when (opencode-ide-review-draft-locked draft) (user-error "This operation is already applying"))
        (if accept
            (cl-pushnew (plist-get hunk :id) (opencode-ide-review-draft-accepted draft) :test #'equal)
          (let ((overlay (plist-get hunk :b)))
            (with-current-buffer ediff-buffer-B
              (let* ((start (overlay-start overlay))
                     (end (overlay-end overlay))
                     (offset (and (<= start (point)) (<= (point) end)
                                  (- (point) start)))
                     (text (plist-get hunk :before)))
                (save-excursion
                  (atomic-change-group
                    (goto-char start)
                    (delete-region start end)
                    (insert text)))
                ;; Keep the same position within restored text where possible.
                (when offset (goto-char (+ start (min offset (length text)))))))))
        (setf (opencode-ide-review-draft-finished draft) nil)
        (opencode-ide-review-actions--flush)
        (opencode-ide-review-actions--finish-if-resolved)))))

(defun opencode-ide-review-actions--finish-if-resolved ()
  "Finish an active proposal when all hunk and file decisions are resolved.
Queued previews and historical comparisons retain their explicit Finish step."
  (when (and opencode-ide-review-actions--key
             (not (opencode-ide-review-actions--pending)))
    (if (and (opencode-ide-review-draft-kind opencode-ide-review-actions--draft)
             (not (opencode-ide-review-draft-file-decision opencode-ide-review-actions--draft)))
        (progn
          (message "All hunks resolved; press F to accept the file operation or X to decline it")
          nil)
      (opencode-ide-review-finish)
      t)))

(defun opencode-ide-review-accept-hunk ()
  "Keep the current After hunk and mark it accepted."
  (interactive) (opencode-ide-review-actions--decide t))
(defun opencode-ide-review-decline-hunk ()
  "Restore the current hunk's Before text in After."
  (interactive) (opencode-ide-review-actions--decide nil))

(defun opencode-ide-review-accept-all ()
  "Accept all remaining text hunks, without deciding file operations."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (opencode-ide-review-actions--flush)
    (when (opencode-ide-review-draft-locked opencode-ide-review-actions--draft)
      (user-error "This operation is already applying"))
    (setf (opencode-ide-review-draft-accepted opencode-ide-review-actions--draft)
          (mapcar (lambda (hunk) (plist-get hunk :id)) opencode-ide-review-actions--hunks))
    (opencode-ide-review-actions--headers)
    (opencode-ide-review-actions--finish-if-resolved)))
(defun opencode-ide-review-decline-all ()
  "Decline all remaining text hunks, preserving accepted hunks."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (opencode-ide-review-actions--flush)
    (dolist (hunk (reverse (opencode-ide-review-actions--pending)))
      (let ((overlay (plist-get hunk :b)))
        (with-current-buffer ediff-buffer-B
          (atomic-change-group
            (goto-char (overlay-start overlay))
            (delete-region (overlay-start overlay) (overlay-end overlay))
            (insert (plist-get hunk :before))))))
    (opencode-ide-review-actions--flush)
    (opencode-ide-review-actions--finish-if-resolved)))

(defun opencode-ide-review-accept-file ()
  "Accept this file's creation, deletion or rename, separately from its hunks."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (when (opencode-ide-review-draft-locked opencode-ide-review-actions--draft)
      (user-error "This operation is already applying"))
    (unless (opencode-ide-review-draft-kind opencode-ide-review-actions--draft)
      (user-error "This file has no creation, deletion or rename to decide"))
    (setf (opencode-ide-review-draft-file-decision opencode-ide-review-actions--draft) "accepted")
    (opencode-ide-review-actions--headers)
    (opencode-ide-review-actions--finish-if-resolved)))
(defun opencode-ide-review-decline-file ()
  "Keep the original file and path, declining all changes to this file."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (let ((draft opencode-ide-review-actions--draft))
      (with-current-buffer ediff-buffer-B
        (atomic-change-group (erase-buffer) (insert (opencode-ide-review-draft-before draft))))
      (setf (opencode-ide-review-draft-file-decision draft) "declined")
      (opencode-ide-review-actions--flush)
      (opencode-ide-review-actions--finish-if-resolved))))

(defun opencode-ide-review-actions--save-history (draft)
  "Save DRAFT through ordinary file saving, refusing stale comparisons."
  (let* ((path (opencode-ide-review-draft-path draft))
         (baseline (opencode-ide-review-draft-baseline draft))
         (disk (opencode-ide-review-actions--disk path)))
    (unless (and (equal baseline disk)
                 (equal (nth 3 baseline)
                        (opencode-ide-review-actions--decoded-text
                         (opencode-ide-review-draft-initial-after draft) (nth 4 baseline))))
      (user-error "Comparison is stale or file changed externally; open a fresh comparison before saving"))
    (dolist (buffer (buffer-list))
      (when (and (buffer-file-name buffer)
                 (equal (file-truename path) (file-truename (buffer-file-name buffer)))
                 (buffer-modified-p buffer))
        (user-error "Unsaved edits in %s; save or revert that buffer first" path)))
    (unless (equal (nth 3 disk) (opencode-ide-review-actions--decoded-text
                               (opencode-ide-review-draft-after draft) (nth 4 disk)))
      (with-current-buffer (find-file-noselect path)
        (atomic-change-group
          (erase-buffer)
          (insert (opencode-ide-review-actions--decoded-text
                   (opencode-ide-review-draft-after draft) buffer-file-coding-system)))
        (save-buffer)))
    (setf (opencode-ide-review-draft-baseline draft) (opencode-ide-review-actions--disk path)
          (opencode-ide-review-draft-initial-after draft) (opencode-ide-review-draft-after draft))))

(defun opencode-ide-review-finish ()
  "Finish only after every text hunk and file operation has a decision."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (opencode-ide-review-actions--flush)
    (let* ((draft opencode-ide-review-actions--draft)
           (count (length (opencode-ide-review-actions--pending))))
      (when (opencode-ide-review-draft-locked draft) (user-error "This operation is already applying"))
      (when (> count 0) (user-error "%d unresolved hunks; accept or decline each, or use A/D in the control panel" count))
      (when (and (opencode-ide-review-draft-kind draft) (not (opencode-ide-review-draft-file-decision draft)))
        (user-error "Resolve the %s with M-x opencode-ide-review-accept-file or opencode-ide-review-decline-file"
                    (opencode-ide-review-draft-kind draft)))
      (when (opencode-ide-review-draft-historical draft) (opencode-ide-review-actions--save-history draft))
      (setf (opencode-ide-review-draft-finished draft) t)
      (opencode-ide-review-actions-capture)
      (when (and (opencode-ide-review-draft-operation draft) (fboundp 'opencode-ide-review-recovery-save))
        (opencode-ide-review-recovery-save))
      (if opencode-ide-review-actions--key
          ;; The normal quit hook returns the reviewed contents and restores the layout.
          (opencode-ide-review-actions--ediff #'ediff-really-quit nil)
        (if (opencode-ide-review-draft-historical draft) (opencode-ide-review-actions--ediff #'ediff-really-quit nil)
          (message "Draft resolved and retained; approval waits for this file's turn"))))))

(defun opencode-ide-review-cancel ()
  "Cancel the whole pending native operation, or close a historical comparison."
  (interactive)
  (with-current-buffer (opencode-ide-review-actions--resolve)
    (when (opencode-ide-review-draft-locked opencode-ide-review-actions--draft)
      (user-error "This operation is already applying"))
    (if opencode-ide-review-actions--key
        (progn
          (setf (opencode-ide-review-draft-finished opencode-ide-review-actions--draft) nil)
          (opencode-ide-review-actions--ediff #'ediff-really-quit nil))
      (if (opencode-ide-review-draft-operation opencode-ide-review-actions--draft)
          (user-error "Cancel this operation from its active review or stop its session")
        (opencode-ide-review-actions--ediff #'ediff-really-quit nil)))))

(defun opencode-ide-review-actions--update-without-moving (original &rest arguments)
  "Recompute an owned review without moving editor carets or viewports."
  (if (not opencode-ide-review-actions--draft)
      (apply original arguments)
    (let ((views (mapcar (lambda (window)
                          (list window (window-point window) (window-start window)
                                (window-vscroll window t)))
                        (append (get-buffer-window-list ediff-buffer-A nil t)
                                (get-buffer-window-list ediff-buffer-B nil t)))))
      (unwind-protect
          (apply original arguments)
        (dolist (view views)
          (when (window-live-p (car view))
            (set-window-start (car view) (nth 2 view) t)
            (set-window-vscroll (car view) (nth 3 view) t)
            (set-window-point (car view) (nth 1 view))))))))

(advice-add 'ediff-update-diffs :around #'opencode-ide-review-actions--update-without-moving)

(defun opencode-ide-review-actions--decision-edit (original &rest args)
  "Keep review commands independent of the manual-edit toggle."
  (let ((opencode-ide-review-actions--deciding t)) (apply original args)))
(dolist (function '(opencode-ide-review-actions--decide opencode-ide-review-decline-all opencode-ide-review-decline-file))
  (advice-add function :around #'opencode-ide-review-actions--decision-edit))

(dolist (function '(ediff-update-diffs ediff-select-difference ediff-paint-background-regions))
  (advice-add function :after #'opencode-ide-review-actions--refresh))

(with-eval-after-load 'opencode-ide-diff-colors
  (advice-add 'opencode-ide-diff-colors--ediff-refresh :after
              #'opencode-ide-review-actions--decision-highlights))

(provide 'opencode-ide-review-actions)
;;; opencode-ide-review-actions.el ends here
