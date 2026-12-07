;;; opencode-ide-evil.el --- Optional Evil adapter for native inputs -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'evil)
(require 'opencode-ide-composer)
(defvar opencode-ide-prompt--restricted)
(defvar opencode-ide-prompt--window-views)
(defvar-local opencode-ide-evil--visual nil)
(defvar opencode-ide-evil--command-depth 0)
(declare-function opencode-ide-prompt-editable-bounds "opencode-ide-prompt")
(declare-function opencode-ide-prompt--bounds "opencode-ide-prompt")
(declare-function opencode-ide-prompt-release-restriction "opencode-ide-prompt")

(defun opencode-ide-evil-token-edit (function inactive)
  "Run FUNCTION as an independent prompt undo step; INACTIVE preserves field undo."
  (if inactive
      (let ((evil-undo-list-pointer nil)) (funcall function))
    (let ((continuing evil-undo-list-pointer))
      (when continuing (evil-end-undo-step))
      (unwind-protect (funcall function)
        (when continuing (evil-start-undo-step))))))

(defun opencode-ide-evil-navigation-p (command)
  "Whether COMMAND should see the whole view instead of input-local bounds."
  (or (and (symbolp command) (get command 'scroll-command))
      (and (symbolp command)
           (string-prefix-p "evil-window-" (symbol-name command)))
      (memq command '(evil-switch-to-windows-last-buffer evil-buffer evil-buffer-new
                      other-window next-buffer previous-buffer switch-to-buffer
                      quit-window delete-window delete-other-windows
                      split-window-below split-window-right balance-windows))))

(defun opencode-ide-evil-before-navigation (command)
  "Leave a saved visual input selection before explicit transcript COMMAND."
  (when (and (bound-and-true-p evil-local-mode) (evil-visual-state-p)
             (opencode-ide-prompt-editable-bounds)
             (memq command '(opencode-ide-section-next opencode-ide-section-previous
                             opencode-ide-navigation-tab opencode-ide-navigation-next opencode-ide-navigation-previous)))
    (evil-normal-state)))

(defun opencode-ide-evil-refresh-selection ()
  "Compute visual ranges against input bounds, excluding the prompt prefix."
  (when (and (bound-and-true-p evil-local-mode) (evil-visual-state-p)
             (not evil-visual-region-expanded))
    (when-let* ((bounds (opencode-ide-prompt-editable-bounds)))
      (save-restriction
        (narrow-to-region (car bounds) (cdr bounds))
        (evil-visual-refresh evil-visual-mark evil-visual-point (evil-visual-type))
        (evil-visual-highlight)))))

(defun opencode-ide-evil--relative (position bounds)
  "Return POSITION's offset within BOUNDS, or nil when outside."
  (when (and (number-or-marker-p position) (<= (car bounds) position) (<= position (cdr bounds)))
    (- position (car bounds))))

(defun opencode-ide-evil-capture (&optional bounds)
  "Snapshot Evil selections and local markers relative to editable BOUNDS."
  (when (and (bound-and-true-p evil-local-mode)
             (setq bounds (or bounds (opencode-ide-prompt-editable-bounds))))
    (let (markers)
      (dolist (marker (append (mapcar (lambda (pair)
                                       (let ((value (cdr pair)))
                                         (if (and (symbolp value) (boundp value)) (symbol-value value) value)))
                                     evil-markers-alist)
                             (list evil-visual-mark evil-visual-point evil-visual-beginning evil-visual-end)))
        (when (and (markerp marker) (eq (marker-buffer marker) (current-buffer)))
          (when-let* ((offset (opencode-ide-evil--relative marker bounds)))
            (push (cons marker offset) markers))))
      (list :markers markers
            :visual (when (evil-visual-state-p)
                      (list :selection evil-visual-selection :type (evil-visual-type)
                            :properties (copy-sequence evil-visual-properties)
                            :expanded evil-visual-region-expanded
                            :mark (opencode-ide-evil--relative evil-visual-mark bounds)
                            :point (opencode-ide-evil--relative evil-visual-point bounds)))))))

(defun opencode-ide-evil-restore (snapshot &optional bounds)
  "Restore SNAPSHOT after a render, relative to the new editable BOUNDS."
  (when (and snapshot (bound-and-true-p evil-local-mode)
             (setq bounds (or bounds (opencode-ide-prompt-editable-bounds))))
    (let ((position (lambda (offset) (+ (car bounds) (min (max 0 offset) (- (cdr bounds) (car bounds)))))))
      (dolist (entry (plist-get snapshot :markers))
        (when (marker-buffer (car entry)) (set-marker (car entry) (funcall position (cdr entry))))))
    (when-let* ((visual (plist-get snapshot :visual))
                (active (evil-visual-state-p))
                (mark (plist-get visual :mark)) (point (plist-get visual :point)))
      ;; Evil computes line/block ranges from point-min.  Refresh inside the
      ;; actual input so the first line cannot expand into its "> " prefix.
      (save-restriction
        (narrow-to-region (car bounds) (cdr bounds))
        (setq evil-visual-selection (plist-get visual :selection)
              evil-visual-properties (copy-sequence (plist-get visual :properties))
              evil-visual-region-expanded nil)
        (evil-active-region 1)
        (set-mark (min (point-max) (+ (point-min) mark)))
        (goto-char (min (point-max) (+ (point-min) point)))
        (evil-visual-refresh (mark t) (point) (plist-get visual :type))
        (when (plist-get visual :expanded) (evil-visual-expand-region))
        (when (eq evil-visual-selection 'block)
          (let ((this-command 'evil-visual-block)) (evil-transient-mark -1)))
        (evil-visual-highlight)))))

(defun opencode-ide-evil-save-composer ()
  "Remember the composer's complete visual selection before changing focus."
  (setq opencode-ide-evil--visual (opencode-ide-evil-capture (opencode-ide-prompt--bounds))))

(defun opencode-ide-evil-focus-composer ()
  "Restore a saved visual selection when returning to the draft."
  (opencode-ide-evil-restore opencode-ide-evil--visual (opencode-ide-prompt--bounds)))

(defun opencode-ide-evil-insert-composer ()
  "Route insert-state entry from read-only session text to the draft's end.
Insertion within the composer or an editable answer keeps its ordinary position."
  (when (and (eq major-mode 'opencode-ide-session-mode)
             (markerp opencode-ide-prompt-start) (marker-position opencode-ide-prompt-start)
             (markerp opencode-ide-prompt-end) (marker-position opencode-ide-prompt-end)
             (not (opencode-ide-composer-active-p))
             (not (get-text-property (point) 'opencode-answer)))
    (opencode-ide-prompt-release-restriction)
    (opencode-ide-forms-switch-undo nil)
    (setq opencode-ide-composer-mark nil
          opencode-ide-composer-evil-state 'insert
          opencode-ide-evil--visual nil)
    (deactivate-mark)
    (opencode-ide-composer-focus opencode-ide-prompt-end)))

(defun opencode-ide-evil--command (function &rest arguments)
  "Release input restrictions if FUNCTION aborts, including nested Ex reads."
  (if (or (> opencode-ide-evil--command-depth 0)
          (not (eq major-mode 'opencode-ide-session-mode))
          (not opencode-ide-prompt--restricted))
      (apply function arguments)
    (let ((buffer (current-buffer)) (opencode-ide-evil--command-depth 1) completed)
      (unwind-protect
          (prog1 (apply function arguments) (setq completed t))
        (when (or (not completed) (not (eq (current-buffer) buffer)))
          (when (buffer-live-p buffer)
            (with-current-buffer buffer (opencode-ide-prompt-release-restriction))))))))

(defun opencode-ide-evil--read-motion (function &rest arguments)
  "Keep the transcript visible while waiting for an operator's motion key.
Motion execution still uses the caller's composer-local restriction."
  (if (and (eq major-mode 'opencode-ide-session-mode) opencode-ide-prompt--restricted)
      (save-restriction
        (widen)
        (dolist (view opencode-ide-prompt--window-views)
          (let ((window (nth 0 view)) (start (nth 1 view)))
            (when (and (window-live-p window) (marker-buffer start)
                       (eq (window-buffer window) (current-buffer)))
              (set-window-start window start t))))
        (apply function arguments))
    (apply function arguments)))

(defun opencode-ide-evil--delete (function begin end &rest arguments)
  "Keep Evil deletes inside the active input, including linewise prefix ranges.
Ordinary Evil register, repeat and undo behavior remains in FUNCTION."
  (if-let* ((native (eq major-mode 'opencode-ide-session-mode))
            (bounds (opencode-ide-prompt-editable-bounds)))
      (save-restriction
        (narrow-to-region (car bounds) (cdr bounds))
        (apply function (max (point-min) (min (point-max) begin))
               (max (point-min) (min (point-max) end)) arguments))
    (apply function begin end arguments)))

(defun opencode-ide-evil--undo (function &rest arguments)
  "Undo the active input's edits independently of a visual selection."
  (if (and (eq major-mode 'opencode-ide-session-mode) (opencode-ide-prompt-editable-bounds))
      (let ((transient-mark-mode nil)) (apply function arguments))
    (apply function arguments)))

;; State-specific minor-mode bindings beat Evil's auxiliary maps without
;; changing the user's global maps.  All other motions/operators are inherited.
(evil-define-key '(normal visual operator motion) 'opencode-ide-composer-prompt-mode
  (kbd "RET") #'evil-ret
  (kbd "TAB") #'evil-jump-forward
  "j" #'evil-next-line "k" #'evil-previous-line
  (kbd "<down>") #'evil-next-visual-line (kbd "<up>") #'evil-previous-visual-line)
(evil-define-key '(insert replace) 'opencode-ide-composer-prompt-mode
  (kbd "RET") #'opencode-ide-completion-return
  (kbd "TAB") #'completion-at-point)

(advice-add 'command-execute :around #'opencode-ide-evil--command)
(advice-add 'evil-read-motion :around #'opencode-ide-evil--read-motion)
(advice-add 'evil-delete :around #'opencode-ide-evil--delete)
(advice-add 'evil-undo :around #'opencode-ide-evil--undo)
(advice-add 'evil-redo :around #'opencode-ide-evil--undo)
(add-hook 'evil-insert-state-entry-hook #'opencode-ide-evil-insert-composer -90)
(provide 'opencode-ide-evil)
;;; opencode-ide-evil.el ends here
