;;; opencode-ide-prompt.el --- Inline Emacs and Evil editor -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:

(declare-function opencode-ide-context-origin "opencode-ide-context")
(declare-function opencode-ide-context-resolve-origin "opencode-ide-context")
(declare-function opencode-ide-session-submit "opencode-ide-session")
(declare-function opencode-ide-transcript-input "opencode-ide-transcript")
(declare-function opencode-ide-transcript-notice "opencode-ide-transcript")
(declare-function opencode-ide-transcript-schedule "opencode-ide-transcript")
(defvar opencode-ide--session)
(require 'opencode-ide-context)
(require 'opencode-ide-transcript)
(require 'opencode-ide-renderer)
(require 'opencode-ide-completion)
(require 'opencode-ide-forms)
(require 'opencode-ide-composer)
(require 'opencode-ide-question)
(defvar opencode-ide-prompt--last-time 0)
(defvar opencode-ide-prompt--id-counter 0)
(defun opencode-ide-prompt-message-id ()
  "Match v2's 48-bit timestamp/counter prefix and 14-character random suffix."
  (let ((timestamp (floor (* (float-time) 1000))))
    (unless (= timestamp opencode-ide-prompt--last-time)
      (setq opencode-ide-prompt--last-time timestamp opencode-ide-prompt--id-counter 0))
    (cl-incf opencode-ide-prompt--id-counter)
    (concat "msg_" (format "%012x" (logand (+ (* timestamp 4096) opencode-ide-prompt--id-counter) #xffffffffffff))
            (substring (secure-hash 'sha256 (format "%s:%s:%s" timestamp (random) opencode-ide-prompt--id-counter)) 0 14))))
(defvar-local opencode-ide-prompt-start nil)
(defvar-local opencode-ide-prompt-end nil)
(defvar-local opencode-ide-prompt-display-start nil)
(defvar-local opencode-ide-prompt--placeholder-overlay nil)
(defvar-local opencode-ide-prompt-editing t)
(defvar-local opencode-ide-prompt--restricted nil)
(defvar-local opencode-ide-prompt--window-views nil)
(defvar-local opencode-ide-prompt--mouse-focus nil)
(defvar-local opencode-ide-prompt--mouse-navigation nil)
(defvar-local opencode-ide-prompt--history-draft "")
(declare-function evil-insert-state "evil")
(declare-function evil-normal-state "evil")
(declare-function opencode-ide-evil-navigation-p "opencode-ide-evil")
(declare-function opencode-ide-evil-before-navigation "opencode-ide-evil")
(declare-function opencode-ide-evil-refresh-selection "opencode-ide-evil")

(defun opencode-ide-prompt--bounds ()
  "Return the editable prompt bounds in the current buffer."
  (when (and (markerp opencode-ide-prompt-start)
             (markerp opencode-ide-prompt-end)
             (eq (marker-buffer opencode-ide-prompt-start) (current-buffer))
             (eq (marker-buffer opencode-ide-prompt-end) (current-buffer)))
    (cons (marker-position opencode-ide-prompt-start)
          (marker-position opencode-ide-prompt-end))))

(defun opencode-ide-prompt-editable-bounds ()
  "Return the answer or composer bounds at point, without changing focus."
  (or (when-let* ((key (get-text-property (point) 'opencode-answer)))
        (opencode-ide-forms-bounds key))
      (when (and opencode-ide-prompt-editing (opencode-ide-composer-active-p))
        (opencode-ide-prompt--bounds))))

(defun opencode-ide-prompt-navigation-p (command)
  "Whether COMMAND navigates the view rather than editing an input."
  (or (mouse-event-p last-input-event)
      (memq command '(opencode-ide-transcript-navigation opencode-ide-focus-prompt
                      opencode-ide-section-toggle opencode-ide-section-next opencode-ide-section-previous
                      opencode-ide-navigation-tab opencode-ide-navigation-next opencode-ide-navigation-previous
                      scroll-up-command scroll-down-command mwheel-scroll scroll-up scroll-down recenter-top-bottom
                      push-button button-activate))
      (and (symbolp command) (get command 'scroll-command))
      (and (fboundp 'opencode-ide-evil-navigation-p) (opencode-ide-evil-navigation-p command))))

(defun opencode-ide-prompt-save-window-views (bounds)
  "Save displayed windows before command-local narrowing to BOUNDS."
  (setq opencode-ide-prompt--window-views
        (mapcar
         (lambda (window)
           (let* ((start (window-start window))
                  (position (window-point window))
                  (screen (posn-at-point position window)))
             (list window (copy-marker start) (copy-marker position)
                   (window-vscroll window t) (window-hscroll window)
                   (and (>= start (car bounds)) screen (cdr (posn-col-row screen))))))
         (get-buffer-window-list (current-buffer) nil t))))

(defun opencode-ide-prompt-restore-window-views ()
  "Restore scroll anchors after widening, without undoing editing motions."
  (let ((views opencode-ide-prompt--window-views))
    (setq opencode-ide-prompt--window-views nil)
    (dolist (view views)
      (pcase-let ((`(,window ,start ,position ,vscroll ,hscroll ,row) view))
        (unwind-protect
            (when (and (window-live-p window) (marker-buffer start)
                       (eq (window-buffer window) (marker-buffer start)))
              (unless (eq window (selected-window))
                (set-window-point window position))
              (set-window-start window start t)
              (set-window-vscroll window vscroll t)
              (set-window-hscroll window hscroll)
              ;; If the viewport began inside text that was just deleted,
              ;; keep the caret on its old screen row instead of at the top.
              (when (and (numberp row) (= (marker-position start) (window-point window)))
                (with-selected-window window (recenter row))))
          (set-marker start nil) (set-marker position nil))))))

(defun opencode-ide-prompt-release-restriction ()
  "Release input bounds and restore windows, including after errors or quits."
  (when opencode-ide-prompt--restricted
    (widen)
    (setq opencode-ide-prompt--restricted nil))
  (opencode-ide-prompt-restore-window-views))

(defun opencode-ide-prompt-text ()
  "Return only the editable draft in the current session buffer."
  (save-restriction
    (widen)
    (pcase (opencode-ide-prompt--bounds)
      (`(,start . ,end) (buffer-substring-no-properties start end))
      (_ ""))))

(defun opencode-ide-prompt--refresh-placeholder ()
  "Refresh the composer presentation without changing draft contents."
  (opencode-ide-composer-refresh))

(defun opencode-ide-prompt--mouse-position ()
  "Return the buffer position targeted by the current mouse event, or nil."
  (when (mouse-event-p last-input-event)
    (let ((position (posn-point (event-start last-input-event))))
      (cond ((integerp position) position)
            ((markerp position) (marker-position position))
            (t nil)))))

(defun opencode-ide-prompt--mouse-in-input-p (position)
  "Return non-nil when POSITION is inside the editable prompt field."
  (pcase (opencode-ide-prompt--bounds)
    (`(,start . ,end) (and position (>= position start) (<= position end)))
    (_ nil)))

(defun opencode-ide-prompt-rebase-undo (delta)
  "Rebase prompt-only undo/redo records after transcript prefix shifts by DELTA.
Preserve list tails used by Emacs undo equivalence and redo bookkeeping."
  (unless (zerop delta)
    (let ((seen (make-hash-table :test 'eq)))
      (dolist (history (list buffer-undo-list (and (boundp 'pending-undo-list) pending-undo-list)))
        (while (and (consp history) (not (gethash history seen)))
          (puthash history t seen)
          (let ((elt (car history)))
            (pcase elt
              ((pred integerp) (setcar history (+ elt delta)))
              (`(,(and beg (pred integerp)) . ,(and end (pred integerp)))
               (setcar history (cons (+ beg delta) (+ end delta))))
              (`(,(and text (pred stringp)) . ,(and pos (pred integerp)))
               (setcar history (cons text (* (if (< pos 0) -1 1) (+ (abs pos) delta)))))
              (`(nil ,prop ,value ,beg . ,end)
               (when (and (integerp beg) (integerp end))
                 (setcar history (cl-list* nil prop value (+ beg delta) (+ end delta)))))
              (`(apply ,change ,beg ,end ,fn . ,args)
               (when (and (integerp beg) (integerp end))
                 (setcar history (append (list 'apply change (+ beg delta) (+ end delta) fn) args))))))
          (setq history (cdr history)))))))

(defun opencode-ide-prompt-capture-origin (_begin _end)
  "Compatibility hook: ordinary composer edits do not pin ambient focus.
The submission path freezes its own origin; explicit Replace context may pin."
  nil)

(defun opencode-ide-prompt-before-command ()
  "Bound ordinary editing commands to the prompt, including Evil Ex ranges."
  (opencode-ide-composer-before-command)
  (when (fboundp 'opencode-ide-evil-before-navigation) (opencode-ide-evil-before-navigation this-command))
  (setq opencode-ide-prompt--mouse-focus nil
        opencode-ide-prompt--mouse-navigation nil)
  (opencode-ide-prompt-release-restriction)
  (let ((key (get-text-property (point) 'opencode-answer)))
    (opencode-ide-forms-switch-undo key)
    (when key (setq opencode-ide-prompt-editing nil)))
  (when (mouse-event-p last-input-event)
    (let ((position (opencode-ide-prompt--mouse-position)))
      ;; A click outside the actual input field must disarm prompt-local
      ;; narrowing.  In particular, a click below the buffer can return nil
      ;; from `posn-point'; retaining the previous value would let the next
      ;; Evil command delete the draft from an unexpected location.
      (setq opencode-ide-prompt-editing (and position opencode-ide-composer-mouse-target))
      (setq opencode-ide-prompt--mouse-focus opencode-ide-prompt-editing
            opencode-ide-prompt--mouse-navigation (not opencode-ide-prompt-editing))))
  (when (and (not (opencode-ide-prompt-navigation-p this-command))
             (or (bound-and-true-p evil-local-mode) (get-text-property (point) 'opencode-answer)))
    (when-let* ((bounds (opencode-ide-prompt-editable-bounds)))
      (when (mark t)
        (let ((active mark-active))
          (set-mark (max (car bounds) (min (cdr bounds) (mark t)))) (setq mark-active active)))
      (opencode-ide-prompt-save-window-views bounds)
      (narrow-to-region (car bounds) (cdr bounds)))
    (setq opencode-ide-prompt--restricted (buffer-narrowed-p))
    (when (fboundp 'opencode-ide-evil-refresh-selection) (opencode-ide-evil-refresh-selection))))

(defun opencode-ide-prompt-after-command ()
  "Restore the inline transcript after an editing command or quit."
  (when (fboundp 'opencode-ide-evil-refresh-selection) (opencode-ide-evil-refresh-selection))
  (opencode-ide-prompt-release-restriction)
  (when opencode-ide-prompt--mouse-focus
    (setq opencode-ide-prompt--mouse-focus nil)
    (when opencode-ide-composer-mouse-target (opencode-ide-composer-focus opencode-ide-composer-mouse-target)))
  (when opencode-ide-prompt--mouse-navigation
    (setq opencode-ide-prompt--mouse-navigation nil)
    (when (bound-and-true-p evil-local-mode) (evil-normal-state)))
  (opencode-ide-composer-sync))

(defun opencode-ide-focus-prompt ()
  "Return to ordinary prompt editing in this session."
  (interactive)
  (opencode-ide-composer-focus))

(defun opencode-ide-transcript-navigation ()
  "Navigate and yank read-only transcript text using ordinary Evil motions."
  (interactive)
  (opencode-ide-composer-save)
  (widen)
  (setq opencode-ide-prompt-editing nil)
  (goto-char (point-min))
  (when (bound-and-true-p evil-local-mode) (evil-normal-state)))

(defun opencode-ide-prompt-replace (text)
  "Replace the current editable draft with TEXT as one undoable edit."
  (save-restriction
    (widen)
    (undo-boundary)
    (let ((end (or (and (markerp opencode-ide-prompt-end)
                        (marker-position opencode-ide-prompt-end))
                   (point-max))))
      (delete-region opencode-ide-prompt-start end)
      (goto-char opencode-ide-prompt-start)
      (insert text)
      (when (markerp opencode-ide-prompt-end)
        (set-marker opencode-ide-prompt-end (point)))
      (undo-boundary)
      (opencode-ide-prompt--refresh-placeholder))))

(defun opencode-ide-prompt-history (direction)
  "Move prompt history by DIRECTION, preserving the unfinished draft."
  (let* ((session opencode-ide--session) (history (opencode-ide-mcp-session-history session))
         (old (or (opencode-ide-mcp-session-history-index session) -1))
         (index (max -1 (min (1- (length history)) (+ old direction)))))
    (when (= old -1) (setq opencode-ide-prompt--history-draft (opencode-ide-prompt-text)))
    (setf (opencode-ide-mcp-session-history-index session) index)
    (opencode-ide-prompt-replace (if (= index -1) opencode-ide-prompt--history-draft (nth index history)))))
(defun opencode-ide-prompt-previous () (interactive) (opencode-ide-prompt-history 1))
(defun opencode-ide-prompt-next () (interactive) (opencode-ide-prompt-history -1))

(defun opencode-ide-prompt-admitted (session text item &optional submission)
  "Record confirmed admission, clearing only the draft actually submitted."
  (opencode-ide-rewind-admitted session)
  (setf (opencode-ide-mcp-session-submitting session) nil
        (opencode-ide-mcp-session-history-index session) -1)
  (push text (opencode-ide-mcp-session-history session))
  (when item (opencode-ide-transcript-input session item))
  (when-let* ((buffer (opencode-ide-mcp-session-native-buffer session)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (opencode-ide-composer-submission-current-p (or submission opencode-ide-composer-submission) text)
          (setf (opencode-ide-mcp-session-draft-origin session) nil
                (opencode-ide-mcp-session-input-files session) nil
                (opencode-ide-mcp-session-input-agents session) nil
                (opencode-ide-mcp-session-input-skills session) nil)
          (let ((buffer-undo-list t)) (save-mark-and-excursion (opencode-ide-prompt-replace "")))
          (setq opencode-ide-composer-caret 0 opencode-ide-composer-mark nil opencode-ide-composer-evil-state 'insert)
          (when (and submission (eq (selected-window) (plist-get submission :window))
                     (eq (window-buffer (selected-window)) buffer) (opencode-ide-composer-active-p))
            (opencode-ide-composer-focus opencode-ide-prompt-start))
          ;; A confirmed submission ends this draft's undo epoch.
          (if opencode-ide-forms-active
              (setq opencode-ide-forms-prompt-undo nil)
            (setq buffer-undo-list nil pending-undo-list nil))
          (when (hash-table-p opencode-ide-forms-undo-meta) (remhash nil opencode-ide-forms-undo-meta)))
        (setq opencode-ide-composer-submission nil))))
  (opencode-ide-transcript-schedule session))

(defun opencode-ide-prompt-submit (session text &optional delivery bindings)
  "Durably submit TEXT to SESSION with frozen context and DELIVERY."
  (when (opencode-ide-rewind-pending-p session) (user-error "Wait for the prompt rewind to finish"))
  (when (opencode-ide-mcp-session-submitting session) (user-error "A prompt is awaiting admission or reconciliation"))
  (unless (eq (opencode-ide-mcp-session-connection session) 'connected) (user-error "OpenCode is disconnected"))
  (when (string-empty-p (string-trim text)) (user-error "The prompt is empty"))
  (let* ((id (opencode-ide-prompt-message-id))
         (submission (when-let* ((buffer (opencode-ide-mcp-session-native-buffer session)))
                       (with-current-buffer buffer (setq opencode-ide-composer-submission
                         (opencode-ide-composer-submission-capture text)))))
         (context (copy-tree (opencode-ide-context-origin session)))
         (body (list (cons 'id id) (cons 'text text) (cons 'delivery (or delivery "steer"))
                     (cons 'metadata (list (cons 'opencodeIde (list '(version . 1)
                                                                   (cons 'instanceID (opencode-ide-mcp-session-session-id session))
                                                                   (cons 'origin (or context (make-hash-table)))
                                                                   (cons 'displayText text))))))))
    (dolist (pair (list (cons 'files (append (opencode-ide-mcp-session-input-files session) (alist-get 'files bindings)))
                        (cons 'agents (append (opencode-ide-mcp-session-input-agents session) (alist-get 'agents bindings)))
                        (cons 'skills (append (opencode-ide-mcp-session-input-skills session) (alist-get 'skills bindings)))))
      (when (cdr pair) (push (copy-tree pair) body)))
    (opencode-ide-session-submit session body
      (lambda (item failure)
        (if failure (opencode-ide-transcript-notice session failure)
          (opencode-ide-prompt-admitted session text item submission))))))

(defun opencode-ide-submit-prompt (&optional queue)
  "Submit the inline draft; prefix QUEUE parks it behind active execution."
  (interactive "P")
  (unless opencode-ide--session (user-error "Use the native session prompt"))
  (when (opencode-ide-rewind-pending-p opencode-ide--session) (user-error "Wait for the prompt rewind to finish"))
  (let ((text (opencode-ide-prompt-text)) (delivery (if queue "queue" "steer")))
    (if opencode-ide-question-target
        (opencode-ide-question-submit)
      (unless (opencode-ide-completion-dispatch opencode-ide--session text delivery)
        (opencode-ide-prompt-submit opencode-ide--session text delivery (opencode-ide-completion-inputs text))))))
(defun opencode-ide-queue-prompt () (interactive) (opencode-ide-submit-prompt t))
(defun opencode-ide-steer-prompt () (interactive) (opencode-ide-submit-prompt nil))

(defun opencode-ide-attach-file (file)
  "Explicitly attach FILE bytes to the next native prompt."
  (interactive "fAttach file: ")
  (unless opencode-ide--session (user-error "Use a native OpenCode session"))
  (let* ((path (expand-file-name file))
         (bytes (with-temp-buffer (set-buffer-multibyte nil)
                  (insert-file-contents-literally path) (buffer-string))))
    (when (> (length bytes) (* 20 1024 1024)) (user-error "OpenCode attachments are limited to 20 MiB"))
    (push (list (cons 'uri (concat "data:application/octet-stream;base64," (base64-encode-string bytes t)))
                (cons 'name (file-name-nondirectory path)))
          (opencode-ide-mcp-session-input-files opencode-ide--session))
    (opencode-ide-transcript-schedule opencode-ide--session)))

(defun opencode-ide-clear-attachments ()
  "Remove draft attachments without changing editor context or history."
  (interactive)
  (unless opencode-ide--session (user-error "Use a native OpenCode session"))
  (setf (opencode-ide-mcp-session-input-files opencode-ide--session) nil)
  (opencode-ide-transcript-schedule opencode-ide--session))

(with-eval-after-load 'evil
  (require 'opencode-ide-evil))

(provide 'opencode-ide-prompt)
;;; opencode-ide-prompt.el ends here
