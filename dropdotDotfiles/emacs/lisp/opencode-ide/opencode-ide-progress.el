;;; opencode-ide-progress.el --- Conversation progress narration -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-core)
(require 'opencode-ide-preferences)

(defconst opencode-ide-progress-levels '("off" "minimal" "detailed")
  "Available native activity presentation modes.")

(defun opencode-ide-progress-current ()
  "Return the saved activity mode, defaulting to Minimal."
  (let ((settings (opencode-ide-preferences-get)))
    (or (opencode-ide-preferences-progress (alist-get 'progress settings)
                                         (alist-get 'progressVersion settings))
        "minimal")))

(defun opencode-ide-progress-hidden-p ()
  "Whether intermediate native activity must be omitted from presentation."
  (equal (opencode-ide-progress-current) "off"))

(defun opencode-ide-progress-interaction-p (session)
  "Whether SESSION needs user input, including a pending edit review."
  (or (opencode-ide-mcp-session-permissions session)
      (opencode-ide-mcp-session-forms session)
      (opencode-ide-mcp-session-uncertain session)
      (let (pending)
        (when (hash-table-p (opencode-ide-mcp-session-reviews session))
          (maphash (lambda (_ review)
                     (when (member (alist-get 'status review) '("pending" "waiting"))
                       (setq pending t)))
                   (opencode-ide-mcp-session-reviews session)))
        pending)))

(declare-function opencode-ide-native-render "opencode-ide-native" (session))
(declare-function opencode-ide-progress-watch-diff "opencode-ide-progress-view" ())
(declare-function opencode-ide-files-render "opencode-ide-files" ())
(declare-function opencode-ide-files-preview-progress "opencode-ide-files-preview" ())
(defvar opencode-ide--session)
(defun opencode-ide-progress-refresh ()
  "Immediately refresh all existing native views, preserving execution and drafts."
  (when (fboundp 'opencode-ide-files-preview-progress)
    (opencode-ide-files-preview-progress))
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (and (derived-mode-p 'opencode-ide-session-mode) opencode-ide--session)
        (opencode-ide-native-render opencode-ide--session))
      (when (or (derived-mode-p 'opencode-ide-diff-mode)
                (bound-and-true-p opencode-ide-progress--preview))
        (opencode-ide-progress-watch-diff))
      (when (derived-mode-p 'opencode-ide-files-mode)
        (opencode-ide-files-render)))))

(defun opencode-ide-progress-state (_instance)
  "Return the shared narration preference for the editor bridge.
The wildcard applies to every conversation belonging to the instance."
  (let ((levels (make-hash-table :test 'equal))
        (current (opencode-ide-progress-current)))
    ;; Off is a presentation rule.  Both Off and Minimal retain the previous
    ;; Off narration instruction, including in already running plugin servers.
    (puthash "*" (if (equal current "detailed") "detailed" "off") levels)
    levels))

(defun opencode-ide-select-progress ()
  "Choose Off, Minimal or Detailed across all native conversations.
The selection is remembered across Emacs restarts.
Visibility changes immediately; narration changes on subsequent model calls."
  (interactive)
  (let* ((instance (bound-and-true-p opencode-ide--session))
         (conversation (and instance (opencode-ide-mcp-session-v2-id instance)))
         (generation (and instance (opencode-ide-mcp-session-generation instance)))
         (binding (and instance (opencode-ide-mcp-session-binding-generation instance))))
    (unless (and conversation (eq (opencode-ide-mcp-session-frontend instance) 'native))
      (user-error "Use a bound native OpenCode conversation"))
    (let* ((current (capitalize (opencode-ide-progress-current)))
           (choices (mapcar #'capitalize opencode-ide-progress-levels))
           (completion-extra-properties
            (list :annotation-function
                  (lambda (candidate)
                    (concat (when (equal candidate "Minimal") "  (default)")
                            (when (equal candidate current) "  [current]")))))
           (level (downcase (completing-read
                   (format "Progress (current: %s; all conversations): " current)
                   choices nil t nil nil current))))
      (unless (member level opencode-ide-progress-levels)
        (user-error "Choose Off, Minimal, or Detailed"))
      (unless (and (not (opencode-ide-mcp-session-cleanup-done instance))
                   (equal generation (opencode-ide-mcp-session-generation instance))
                   (equal binding (opencode-ide-mcp-session-binding-generation instance))
                   (equal conversation (opencode-ide-mcp-session-v2-id instance)))
        (user-error "OpenCode conversation changed while choosing progress narration"))
      (opencode-ide-preferences-remember 'progress level)
      (opencode-ide-progress-refresh)
      (message "OpenCode progress: %s (all conversations)" (capitalize level)))))

(provide 'opencode-ide-progress)
;;; opencode-ide-progress.el ends here
