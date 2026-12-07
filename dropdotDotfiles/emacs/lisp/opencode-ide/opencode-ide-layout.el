;;; opencode-ide-layout.el --- Reconcile restored OpenCode windows -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-core)
(require 'tab-bar)

(defun opencode-ide-layout--placeholder-name (buffer)
  "Read the original name from a genuine restored placeholder BUFFER."
  (when (and (buffer-live-p buffer)
             (with-current-buffer buffer (derived-mode-p 'special-mode)))
    (with-current-buffer buffer
      (save-excursion
        (goto-char (point-min))
        (when (looking-at "This window displayed the buffer [`‘]\\(.*\\)['’]\\.$")
          (let ((name (match-string-no-properties 1)))
            (while (string-match "\\` \\*Old buffer \\(.*\\)\\*\\(?:<[0-9]+>\\)?\\'" name)
              (setq name (match-string 1 name)))
            name))))))

(defun opencode-ide-layout-repair-review (path)
  "Repair dead placeholders in the current frame after closing a review.
Reuse surviving buffers.  Otherwise show the reviewed PATH, preserving its
unsaved buffer when present.  This does not change general tab restoration."
  (let (fallback)
    (dolist (window (window-list nil 'nomini))
      (when-let* ((name (opencode-ide-layout--placeholder-name (window-buffer window))))
        (let* ((existing (get-buffer name))
               (replacement
                (if (and (buffer-live-p existing)
                         (not (opencode-ide-layout--placeholder-name existing))) existing
                  (or fallback
                      (setq fallback
                            (or (and path (find-buffer-visiting path))
                                (and path (file-exists-p path) (find-file-noselect path))
                                (get-buffer-create "*scratch*")))))))
          (set-window-dedicated-p window nil)
          ;; A dead tool's side window must become a usable file window.
          (dolist (parameter '(window-side window-slot opencode-ide-sidebar opencode-files no-delete-other-windows))
            (set-window-parameter window parameter nil))
          (set-window-buffer window replacement))))))

(defun opencode-ide-layout-restore-review (configuration path)
  "Restore review CONFIGURATION and replace stale windows using PATH."
  (set-window-configuration configuration)
  (opencode-ide-layout-repair-review path))

(defun opencode-ide-layout-placeholder (buffer)
  "Return (KIND . NAME) for an OpenCode tab placeholder in BUFFER.
NAME is the original buffer name, even after several Desktop save/restore
cycles.  Inspect the placeholder's message as well as its mode so ordinary
buffers with similar names are never treated as dead views."
  (when (and (buffer-live-p buffer)
             (with-current-buffer buffer (derived-mode-p 'special-mode)))
    (save-match-data
      (with-current-buffer buffer
	(save-excursion
          (goto-char (point-min))
          (when (looking-at "This window displayed the buffer [`‘]\\(.*\\)['’]\\.$")
            (let ((name (match-string-no-properties 1)))
              (while (string-match "\\` \\*Old buffer \\(.*\\)\\*\\(?:<[0-9]+>\\)?\\'" name)
		(setq name (match-string 1 name)))
              (when-let* ((kind (cond
				 ((string-prefix-p "*opencode[" name) 'conversation)
				 ((string-match-p "\\`\\*review-[[:xdigit:]]\\{64\\}\\*\\(?:<[0-9]+>\\)?\\'" name) 'review)
				 ((string-prefix-p "*opencode files " name) 'files))))
		(cons kind name)))))))))

(defun opencode-ide-layout-cleanup (&rest _)
  "Replace or remove dead OpenCode views after Desktop or tab restoration.
Live proposals and unrelated placeholders are retained.  Recovery journals,
rather than placeholder buffers, rebuild reviews when their file is visited."
  (dolist (frame (frame-list))
    (with-selected-frame frame
      (let* ((windows (window-list frame 'nomini))
             (selected (selected-window))
             (selected-placeholder (opencode-ide-layout-placeholder (window-buffer selected)))
             (editor (cl-find-if
                      (lambda (window)
                        (and (not (window-parameter window 'window-side))
                             (buffer-file-name (window-buffer window))
                             (not (opencode-ide-layout-placeholder (window-buffer window)))))
                      windows)))
        (dolist (window windows)
          (when-let* ((placeholder (opencode-ide-layout-placeholder (window-buffer window))))
            (let ((replacement (get-buffer (cdr placeholder)))
                  (ignore-window-parameters t))
              (cond
               ((and (buffer-live-p replacement)
                     (not (opencode-ide-layout-placeholder replacement)))
                (let ((dedicated (window-dedicated-p window)))
                  (set-window-dedicated-p window nil)
                  (set-window-buffer window replacement)
                  (set-window-dedicated-p window dedicated)))
               ((ignore-errors (delete-window window) t))
               (t
                ;; A sole restored pane must become an ordinary editor.
                (set-window-dedicated-p window nil)
                (dolist (parameter '(window-side window-slot opencode-ide-sidebar
						 opencode-files no-delete-other-windows))
                  (set-window-parameter window parameter nil))
                (set-window-buffer window (get-buffer-create "*scratch*")))))))
        (when (and selected-placeholder (not (window-live-p selected))
                   (window-live-p editor))
          (select-window editor))))))

(add-hook 'desktop-after-read-hook #'opencode-ide-layout-cleanup)
(add-hook 'tab-bar-tab-post-select-functions #'opencode-ide-layout-cleanup 95)
(add-hook 'tab-bar-tab-post-open-functions #'opencode-ide-layout-cleanup 95)
(provide 'opencode-ide-layout)
;;; opencode-ide-layout.el ends here
