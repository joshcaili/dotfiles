;;; opencode-ide-header.el --- Native focus, model and usage header -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-session)
(require 'opencode-ide-context)
(require 'opencode-ide-renderer)
(require 'opencode-ide-progress)
(declare-function opencode-ide-select-model "opencode-ide-interactions")
(declare-function opencode-ide-status "opencode-ide-browser")

(defun opencode-ide-header-conversation (instance)
  "Read INSTANCE's bound conversation without changing its state."
  (when-let* ((state (opencode-ide-mcp-session-model instance)))
    (opencode-ide-state-conversation state (opencode-ide-state-bound-id state))))

(defun opencode-ide-header-context (instance)
  "Read the effective frozen or project-safe context for INSTANCE.
This function never captures an origin or assigns ambient context."
  (let* ((origin (opencode-ide-mcp-session-draft-origin instance))
         (context (cond ((opencode-ide-origin-p origin) (opencode-ide-origin-context origin))
                        (origin (plist-get origin :context))
                        (t (opencode-ide-mcp-session-context instance))))
         (path (alist-get 'filePath context)))
    (when (and path
               (or origin
                   (and (opencode-ide-context-contained-p path (opencode-ide-context-project-key instance))
                        (let ((buffer (get-file-buffer path)))
                          (or (not buffer) (opencode-ide-context-eligible-p buffer instance)))))
               (not (and (not origin) (equal path (opencode-ide-mcp-session-dismissed-file instance))
                         (string-empty-p (or (alist-get 'text context) "")))))
      context)))

(defun opencode-ide-header-focus (instance)
  "Return INSTANCE's effective focus label and complete tooltip."
  (let* ((context (opencode-ide-header-context instance))
         (origin (opencode-ide-mcp-session-draft-origin instance))
         (source (cond ((opencode-ide-origin-p origin) (opencode-ide-origin-buffer origin))
                       (origin (plist-get origin :buffer))))
         (path (alist-get 'filePath context))
         (root (opencode-ide-context-project-key instance))
         (flags (delq nil (list (and origin path "pinned")
                               (and (not (string-empty-p (or (alist-get 'text context) ""))) "selection")
                               (and origin (not (buffer-live-p source)) "unavailable")
                               (and (not origin) (not path) (opencode-ide-mcp-session-dismissed-file instance) "dismissed")))))
    (list (concat (if path (if (opencode-ide-context-contained-p path root)
                              (file-relative-name path root) (abbreviate-file-name path)) "none")
                  (when flags (format " [%s]" (string-join flags ", "))))
          (concat (or path "No file context")
                  (when flags (format "\n%s" (string-join flags ", ")))))))

(defun opencode-ide-header-compact-number (number)
  "Format NUMBER compactly, or use an unknown-value marker."
  (cond ((not (numberp number)) "—")
        ((>= number 1000000) (format "%.1fM" (/ number 1000000.0)))
        ((>= number 1000) (format "%.1fk" (/ number 1000.0)))
        (t (format "%s" number))))

(defun opencode-ide-header-token-total (tokens)
  "Return the OpenCode total of TOKENS, including cache and reasoning."
  (when tokens
    (let ((cache (alist-get 'cache tokens)))
      (apply #'+ (mapcar (lambda (value) (if (numberp value) value 0))
                        (list (alist-get 'input tokens) (alist-get 'output tokens)
                              (alist-get 'reasoning tokens) (alist-get 'read cache) (alist-get 'write cache)))))))

(defun opencode-ide-header-same-model-p (a b)
  "Compare model references A and B without depending on JSON key order."
  (and a b (cl-every (lambda (key) (equal (alist-get key a) (alist-get key b))) '(id providerID variant))))

(defun opencode-ide-header-usage (instance)
  "Return last-step usage and matching capacity for INSTANCE.
Compaction usage and cumulative session usage are not context occupancy."
  (when-let* ((conversation (opencode-ide-header-conversation instance)))
    (let* ((model (opencode-ide-conversation-state-model conversation))
           (directory (or (plist-get (opencode-ide-conversation-state-location conversation) :directory)
                          (opencode-ide-mcp-session-project-dir instance)))
           (catalog (opencode-ide-session-models instance directory))
           (entry (cl-find-if (lambda (item) (and (equal (plist-get item :id) (alist-get 'id model))
                                                 (equal (plist-get item :provider-id) (alist-get 'providerID model)))) catalog))
           last)
      ;; A successful compaction invalidates the prior context measurement.
      (catch 'found
        (dolist (id (reverse (opencode-ide-conversation-state-order conversation)))
          (let ((message (gethash id (opencode-ide-conversation-state-messages conversation))))
            (cond
             ((and (eq (opencode-ide-message-kind message) 'compaction)
                   (equal (plist-get (opencode-ide-message-details message) :status) "completed")) (throw 'found nil))
             ((and (eq (opencode-ide-message-kind message) 'assistant)
                   (plist-get (opencode-ide-message-time message) :completed))
              (when (opencode-ide-header-same-model-p model (opencode-ide-message-model message)) (setq last message))
              (throw 'found nil))))))
      (list :used (and last (opencode-ide-header-token-total (plist-get (opencode-ide-message-details last) :tokens)))
            :capacity (plist-get (plist-get entry :limit) :context)
            :message-id (and last (opencode-ide-message-id last))
            :tokens (and last (plist-get (opencode-ide-message-details last) :tokens))
            :cost (and last (plist-get (opencode-ide-message-details last) :cost))))))

(defun opencode-ide-header-visit-focus (instance)
  "Visit INSTANCE's frozen source or effective ambient file."
  (when-let* ((context (opencode-ide-header-context instance)) (path (alist-get 'filePath context)))
    (pop-to-buffer (find-file-noselect path))
    (goto-char (point-min))
    (forward-line (max 0 (1- (or (alist-get 'line (alist-get 'cursor context)) 1))))
    (move-to-column (or (alist-get 'column (alist-get 'cursor context)) 0))))

(defun opencode-ide-header-show-usage (instance)
  "Display cached usage details for INSTANCE without any network activity."
  (let ((usage (opencode-ide-header-usage instance)) (conversation (opencode-ide-header-conversation instance)))
    (with-help-window "*OpenCode context usage*"
      (princ "Context reports the last completed assistant step, not exact current occupancy.\n\n")
      (princ (format "Last step: %s\nModel capacity: %s\nTokens: %S\nStep cost: %S\nSession tokens: %S\nSession cost: %S\n"
                     (or (plist-get usage :message-id) "unknown") (plist-get usage :capacity)
                     (plist-get usage :tokens) (plist-get usage :cost)
                     (and conversation (opencode-ide-conversation-state-tokens conversation))
                     (and conversation (opencode-ide-conversation-state-cost conversation)))))))

(defun opencode-ide-header-field (label value tooltip action)
  "Build a clickable LABEL and VALUE with TOOLTIP and ACTION.

Header fields intentionally have no width budget.  A header line is rendered in
the window which displays it, and Emacs itself handles clipping when that
window is genuinely narrow.  Pre-truncating here used the selected window's
width during redisplay and made a wide OpenCode side window look tiny."
  (let ((map (make-sparse-keymap)))
    (define-key map [header-line mouse-1]
      (lambda (event) (interactive "e")
        (with-selected-window (posn-window (event-start event)) (funcall action))))
    (propertize (replace-regexp-in-string "%" "%%" (concat label value) t t)
                'face 'opencode-ide-header-line-face 'help-echo tooltip 'mouse-face 'highlight 'local-map map)))

(defun opencode-ide-header-format (instance &optional width)
  "Format INSTANCE's stable Codex-style header without redisplay requests.

WIDTH remains accepted for callers from the former compact renderer, but is
intentionally ignored."
  (ignore width)
  (let* ((conversation (opencode-ide-header-conversation instance))
         (model (and conversation (opencode-ide-conversation-state-model conversation)))
         (model-label (if (alist-get 'id model)
                          (concat (alist-get 'id model)
                                  (when (alist-get 'variant model)
                                    (format " (%s)" (alist-get 'variant model))))
                        "OpenCode default"))
         (usage (opencode-ide-header-usage instance))
         (focus (opencode-ide-header-focus instance))
         (title (or (and conversation (opencode-ide-conversation-state-title conversation))
                    "Untitled"))
         (separator " | ")
         (context-label (format "%s/%s%s" (opencode-ide-header-compact-number (plist-get usage :used))
                                (opencode-ide-header-compact-number (plist-get usage :capacity))
                                " last step")))
    (concat " "
      (opencode-ide-header-field "Focus: " (car focus) (cadr focus)
        (lambda () (opencode-ide-header-visit-focus instance)))
      separator
      (opencode-ide-header-field "Model: " model-label
        (format "Model: %S\nAgent: %s" model (and conversation (opencode-ide-conversation-state-agent conversation)))
        (lambda () (with-current-buffer (opencode-ide-mcp-session-native-buffer instance) (opencode-ide-select-model))))
      (unless (opencode-ide-progress-hidden-p)
       (concat separator
       (opencode-ide-header-field "Context: " context-label
        "Last completed assistant step; click for cached usage details"
        (lambda () (opencode-ide-header-show-usage instance)))))
      separator
      (opencode-ide-header-field "Session: " title
        "Conversation title; click to open session management"
        (lambda () (opencode-ide-status))))))

(defun opencode-ide-header-refresh (instance)
  "Redisplay every visible native view for INSTANCE without doing I/O."
  (when-let* ((buffer (opencode-ide-mcp-session-native-buffer instance)))
    (when (buffer-live-p buffer)
      (force-mode-line-update t)
      (dolist (window (get-buffer-window-list buffer nil t))
        (when (window-live-p window) (force-window-update window))))))

(provide 'opencode-ide-header)
;;; opencode-ide-header.el ends here
