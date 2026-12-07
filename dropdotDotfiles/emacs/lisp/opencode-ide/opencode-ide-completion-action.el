;;; opencode-ide-completion-action.el --- Token-local composer selectors -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-catalog)
(require 'opencode-ide-composer)
(defvar opencode-ide-prompt-start)
(defvar opencode-ide-prompt-end)
(defconst opencode-ide-completion-inline-actions '("model" "variant" "agent"))
(defvar-local opencode-ide-completion-action nil)
(declare-function opencode-ide-composer-token-complete "opencode-ide-composer")

(defun opencode-ide-completion-token ()
  "Return bounds of the whitespace-delimited composer token around point."
  (when (opencode-ide-composer-active-p)
    (cons (save-excursion (skip-chars-backward "^ \t\n" opencode-ide-prompt-start) (point))
          (save-excursion (skip-chars-forward "^ \t\n" opencode-ide-prompt-end) (point)))))
(defun opencode-ide-completion-inline-at-point ()
  "Return bounds of an exact standalone selector token at point, or nil."
  (when-let* ((bounds (opencode-ide-completion-token))
              (text (buffer-substring-no-properties (car bounds) (cdr bounds))))
    (when (member text (mapcar (lambda (name) (concat "/" name)) opencode-ide-completion-inline-actions)) bounds)))
(defun opencode-ide-completion-action-release ()
  "Release token markers and invalidate the previous selector's callback."
  (when opencode-ide-completion-action
    (set-marker (plist-get opencode-ide-completion-action :start) nil)
    (set-marker (plist-get opencode-ide-completion-action :end) nil)
    (setq opencode-ide-completion-action nil))
  (remove-hook 'before-change-functions #'opencode-ide-completion-action-changing t))
(defun opencode-ide-completion-action-changing (begin end)
  "Invalidate a selector when an edit to BEGIN..END touches its token."
  (when (and opencode-ide-completion-action
             (< begin (plist-get opencode-ide-completion-action :end))
             (> end (plist-get opencode-ide-completion-action :start)))
    (setf (plist-get opencode-ide-completion-action :valid) nil)))
(defun opencode-ide-completion-inline-dispatch (instance name &optional bounds)
  "Select NAME for INSTANCE, consuming only successful unchanged token BOUNDS."
  (opencode-ide-completion-action-release)
  (let* ((buffer (current-buffer))
         (action (when bounds
                   (list :start (copy-marker (car bounds) t) :end (copy-marker (cdr bounds) nil)
                         :text (concat "/" name) :valid t)))
         (conversation (opencode-ide-mcp-session-v2-id instance))
         (generation (opencode-ide-mcp-session-generation instance))
         (binding (opencode-ide-mcp-session-binding-generation instance)) completed)
    (setq opencode-ide-completion-action action)
    (when action (add-hook 'before-change-functions #'opencode-ide-completion-action-changing nil t))
    (condition-case failure
        (opencode-ide-catalog-select (if (equal name "agent") "agent" "model") (equal name "variant")
          (lambda (error)
            (when (and (not completed) (buffer-live-p buffer))
              (setq completed t)
              (with-current-buffer buffer
                (when (eq action opencode-ide-completion-action)
                  (unwind-protect
                      (when (and action (not error) (plist-get action :valid)
                                 (eq instance opencode-ide--session)
                                 (equal conversation (opencode-ide-mcp-session-v2-id instance))
                                 (equal generation (opencode-ide-mcp-session-generation instance))
                                 (equal binding (opencode-ide-mcp-session-binding-generation instance)))
                        (let ((start (marker-position (plist-get action :start)))
                              (end (marker-position (plist-get action :end))))
                          (save-restriction
                            (widen)
                            (when (and start end (<= opencode-ide-prompt-start start) (<= end opencode-ide-prompt-end)
                                       (equal (buffer-substring-no-properties start end) (plist-get action :text))
                                       (or (= start opencode-ide-prompt-start) (memq (char-before start) '(?\s ?\t ?\n)))
                                       (or (= end opencode-ide-prompt-end) (memq (char-after end) '(?\s ?\t ?\n))))
                              (opencode-ide-completion-action-release)
                              (opencode-ide-composer-token-complete start end)))))
                    (opencode-ide-completion-action-release)))))))
      ((error quit) (opencode-ide-completion-action-release) (signal (car failure) (cdr failure))))) t)
(provide 'opencode-ide-completion-action)
;;; opencode-ide-completion-action.el ends here
