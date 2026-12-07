;;; opencode-ide-completion.el --- Cached prompt completion and dispatch -*- lexical-binding: t; -*-
;;; Code:
(require 'opencode-ide-catalog)
(require 'opencode-ide-progress)
(require 'project)
(declare-function opencode-ide-transcript-notice "opencode-ide-transcript")
(require 'opencode-ide-composer)
(require 'opencode-ide-completion-action)
(require 'opencode-ide-rewind)
(defvar corfu-mode)
(defvar evil-state)
(defvar corfu-preview-current)
(defvar corfu-on-exact-match)
(defvar-local opencode-ide-completion-auto-active nil)
(defvar-local opencode-ide-completion-submit-timer nil)
(defvar opencode-ide-completion-show-only nil)
(defvar opencode-ide-completion--positioning nil)
(declare-function opencode-ide-prompt-release-restriction "opencode-ide-prompt")
(declare-function opencode-ide-submit-prompt "opencode-ide-prompt")
(declare-function opencode-ide-prompt-replace "opencode-ide-prompt")
(defvar opencode-ide-prompt-start)
(defvar opencode-ide-prompt-end)
(defvar-local opencode-ide-completion-files nil)
(defvar-local opencode-ide-completion-bindings nil)

(defun opencode-ide-completion-position-popup (function &rest arguments)
  "Let Corfu measure the restored composer view before calling FUNCTION.
Evil narrows an input during editing.  Corfu's post-command display runs
before the input controller widens and restores scroll anchors, so measuring
there positions its child frame against a temporary viewport.  Finish that
view restoration first, then redisplay before Corfu calls `posn-at-point'.
Other buffers and transcript navigation retain Corfu's ordinary behavior."
  (if (or opencode-ide-completion--positioning
          (not (derived-mode-p 'opencode-ide-session-mode))
          (not (bound-and-true-p corfu-mode))
          (not (eq (window-buffer (selected-window)) (current-buffer)))
          (not (opencode-ide-composer-active-p)))
      (apply function arguments)
    (let ((opencode-ide-completion--positioning t))
      (opencode-ide-prompt-release-restriction)
      (opencode-ide-composer-sync)
      ;; Pixel coordinates must reflect the widened viewport, including any
      ;; recenter needed to keep multiline input visible near the bottom.
      (redisplay t)
      (apply function arguments))))

(with-eval-after-load 'corfu
  (advice-add 'corfu--exhibit :around #'opencode-ide-completion-position-popup))

(defvar opencode-ide-completion-commands (make-hash-table :test 'eq))
(defconst opencode-ide-completion-local
  '(("model" . opencode-ide-select-model) ("variant" . opencode-ide-select-variant)
    ("agent" . opencode-ide-select-agent) ("diff" . opencode-ide-session-diff)
    ("sessions" . opencode-ide-status) ("buffers" . opencode-ide-session-buffer-list)
    ("progress" . opencode-ide-select-progress)
    ("undo" . opencode-ide-edit-previous-prompt) ("redo" . opencode-ide-cancel-prompt-edit)))
(defconst opencode-ide-completion-descriptions
  '(("model" . "Set the model and variant for this session.")
    ("variant" . "Set the variant for this session.")
    ("agent" . "Set the agent for this session.")
    ("diff" . "Open the session diff view.")
    ("sessions" . "Open the OpenCode session status buffer.")
    ("buffers" . "List live OpenCode session buffers.")
    ("progress" . "Set activity visibility and agent narration.")
    ("undo" . "Rewind and edit the previous prompt; keep current files.")
    ("redo" . "Cancel a staged prompt edit and restore the conversation."))
  "Local command descriptions shown beside dropdown candidates.")
(defun opencode-ide-completion-annotation (instance name)
  "Describe slash command NAME from cached INSTANCE catalogs only."
  (when-let* ((description
              (or (cdr (assoc name opencode-ide-completion-descriptions))
                  (plist-get (cl-find name (opencode-ide-catalog-items instance "command")
                                      :key (lambda (item) (plist-get item :name)) :test #'equal)
                             :description))))
    (concat "  " description)))
(declare-function opencode-ide-prompt-admitted "opencode-ide-prompt")
(declare-function opencode-ide-prompt-text "opencode-ide-prompt")
(declare-function opencode-ide-attach-file "opencode-ide-prompt")
(defun opencode-ide-completion-refresh ()
  "Refresh cached catalogs and project paths outside completion."
  (interactive)
  (when opencode-ide--session
    (opencode-ide-catalog-warm opencode-ide--session)
    (let* ((directory (opencode-ide-session-project-directory opencode-ide--session))
           (project (project-current nil directory)))
      (setq opencode-ide-completion-files
            (when project (mapcar (lambda (path) (file-relative-name path directory)) (project-files project)))))))
(defun opencode-ide-completion-candidates (instance prefix)
  "Read cached candidates for PREFIX with no network activity."
  (pcase prefix
    (?/ (delete-dups (append (mapcar (lambda (entry) (concat "/" (car entry))) opencode-ide-completion-local)
                (mapcar (lambda (item) (concat "/" (plist-get item :name))) (opencode-ide-catalog-items instance "command")))))
    (?$ (mapcar (lambda (item) (concat "$" (plist-get item :name))) (opencode-ide-catalog-items instance "skill")))
    (?@ (append (mapcar (lambda (item) (concat "@" (plist-get item :name)))
                 (cl-remove-if (lambda (item) (eq (plist-get item :hidden) t)) (opencode-ide-catalog-items instance "agent")))
                (mapcar (lambda (path) (concat "@" path)) opencode-ide-completion-files)))))
(defun opencode-ide-completion-bind (token)
  "Retain TOKEN's structured binding and frozen file contents."
  (let* ((instance opencode-ide--session) (name (substring token 1))
         (kind (pcase (aref token 0) (?$ "skill") (?@ "agent")))
         (item (and kind (cl-find name (opencode-ide-catalog-items instance kind) :key (lambda (entry) (plist-get entry :name)) :test #'equal))))
    (cond
     (item (setf (alist-get token opencode-ide-completion-bindings nil nil #'equal)
                 (cons (if (equal kind "skill") 'skills 'agents)
                       (list (cons (if (equal kind "skill") 'id 'name) (if (equal kind "skill") (plist-get item :id) name))))))
     ((and (eq (aref token 0) ?@) (member name opencode-ide-completion-files))
      (let ((previous (opencode-ide-mcp-session-input-files instance)))
        (unwind-protect
            (progn (opencode-ide-attach-file (expand-file-name name (opencode-ide-session-project-directory instance)))
                   (setf (alist-get token opencode-ide-completion-bindings nil nil #'equal)
                         (cons 'files (car (opencode-ide-mcp-session-input-files instance)))))
          (setf (opencode-ide-mcp-session-input-files instance) previous)))))))
(defun opencode-ide-completion-at-point ()
  "Complete prompt commands and mentions, using Codex-style slash bounds.
The slash remains outside the completion region; names carry descriptions."
  (when (and (not (bound-and-true-p opencode-ide-question-target))
             opencode-ide--session (opencode-ide-composer-active-p)
             (or (not (bound-and-true-p evil-local-mode)) (memq evil-state '(insert replace))))
    (let* ((end (point))
           (start (car (opencode-ide-completion-token)))
           (token (buffer-substring-no-properties start end))
           (prefix (and (> (length token) 0) (aref token 0)))
           (instance opencode-ide--session))
      (when (and (memq prefix '(?/ ?$ ?@))
                 (or (= start opencode-ide-prompt-start) (memq (char-before start) '(?\s ?\t ?\n))))
        (list (if (eq prefix ?/) (1+ start) start) end
              (if (eq prefix ?/)
                  (completion-table-dynamic
                   (lambda (_)
                     (mapcar (lambda (name) (substring name 1))
                             (if (= start opencode-ide-prompt-start)
                                 (opencode-ide-completion-candidates instance ?/)
                               (mapcar (lambda (name) (concat "/" name)) opencode-ide-completion-inline-actions)))))
                (opencode-ide-completion-candidates instance prefix))
              ;; Slash tokens belong to the command table.  Falling through
              ;; here offers dictionary words as nonexistent commands.
              :exclusive (if (eq prefix ?/) t 'no)
              :annotation-function
              (when (eq prefix ?/)
                (lambda (name) (opencode-ide-completion-annotation instance name)))
              :exit-function
              (lambda (choice status)
                (when (and (not opencode-ide-completion-show-only) (memq status '(finished sole exact)))
                  (unless (eq prefix ?/) (opencode-ide-completion-bind choice))
                  (when (and (eq prefix ?/)
                             (memq this-command '(opencode-ide-completion-return corfu-insert minibuffer-choose-completion)))
                    (opencode-ide-completion-schedule-submit)))))))))
(defun opencode-ide-completion-exact-command-p (text)
  "Whether TEXT contains a complete recognized command, without arguments."
  (and (string-match "\\`/\\([^ \t\n]+\\)[ \t]*\\'" text)
       (member (concat "/" (match-string 1 text)) (opencode-ide-completion-candidates opencode-ide--session ?/))))
(defun opencode-ide-completion-schedule-submit ()
  "Execute one explicitly accepted token after the completion command settles."
  (when (timerp opencode-ide-completion-submit-timer) (cancel-timer opencode-ide-completion-submit-timer))
  (let ((buffer (current-buffer)) (revision opencode-ide-composer-revision)
        (instance opencode-ide--session)
        (conversation (opencode-ide-mcp-session-v2-id opencode-ide--session))
        (binding (opencode-ide-mcp-session-binding-generation opencode-ide--session))
        (generation (opencode-ide-mcp-session-generation opencode-ide--session))
        (inline (opencode-ide-completion-inline-at-point))
        (offset (- (point) opencode-ide-prompt-start)))
    (setq opencode-ide-completion-submit-timer
      (run-at-time 0 nil (lambda ()
        (when (buffer-live-p buffer)
          (with-current-buffer buffer
            (setq opencode-ide-completion-submit-timer nil)
            (when (and (= revision opencode-ide-composer-revision)
                       (eq instance opencode-ide--session)
                       (equal conversation (opencode-ide-mcp-session-v2-id instance))
                       (equal binding (opencode-ide-mcp-session-binding-generation instance))
                       (equal generation (opencode-ide-mcp-session-generation instance))
                       (opencode-ide-composer-active-p)
                       (= offset (- (point) opencode-ide-prompt-start)))
              (condition-case error
                  (if inline
                      (when-let* ((current (opencode-ide-completion-inline-at-point)))
                        (opencode-ide-completion-inline-dispatch opencode-ide--session
                          (substring (buffer-substring-no-properties (car current) (cdr current)) 1) current))
                    (when (opencode-ide-completion-exact-command-p (opencode-ide-prompt-text))
                      (opencode-ide-submit-prompt)))
                ((error quit) (message "%s" (error-message-string error))))))))))))
(defun opencode-ide-completion-preserve-prefix (table)
  "Keep sole TABLE candidates visible without expanding typed prefixes.
Preserve metadata, annotations and both string and positional completions."
  (lambda (text predicate action)
    (if action (complete-with-action action table text predicate)
      (let* ((result (complete-with-action action table text predicate))
             (value (if (consp result) (car result) result)))
        (if (and (stringp value) (not (equal value text))
                 (= 1 (length (all-completions text table predicate))))
            (if (consp result)
                (cons text (min (or (cdr result) (length text)) (length text)))
              text)
          result)))))
(defun opencode-ide-completion-auto ()
  "Show cached slash/mention candidates while typing, without committing text."
  (when (and (opencode-ide-composer-active-p) (not opencode-ide-completion-auto-active)
             (not (bound-and-true-p completion-in-region-mode))
             (or (not (bound-and-true-p evil-local-mode)) (memq evil-state '(insert replace))))
    (when-let* ((capf (opencode-ide-completion-at-point))
                (candidates (all-completions (buffer-substring-no-properties (nth 0 capf) (nth 1 capf)) (nth 2 capf))))
      (let ((opencode-ide-completion-auto-active t) (opencode-ide-completion-show-only t))
        (if (bound-and-true-p corfu-mode)
            (let ((completion-extra-properties (nthcdr 3 capf)) (corfu-on-exact-match 'show))
              (completion-in-region (nth 0 capf) (nth 1 capf)
                (opencode-ide-completion-preserve-prefix (nth 2 capf))))
          (completion-help-at-point))))))
(defun opencode-ide-completion-return ()
  "Complete or execute slash input; mentions complete or insert a newline."
  (interactive)
  (let* ((text (opencode-ide-prompt-text)) (capf (opencode-ide-completion-at-point))
         (token (and capf (buffer-substring-no-properties (nth 0 capf) (nth 1 capf))))
         (matches (and capf (all-completions token (nth 2 capf)))))
    (cond
     ((bound-and-true-p opencode-ide-question-target) (newline))
     ((opencode-ide-completion-inline-at-point)
      (let ((bounds (opencode-ide-completion-inline-at-point)))
        (opencode-ide-completion-inline-dispatch opencode-ide--session
          (substring (buffer-substring-no-properties (car bounds) (cdr bounds)) 1) bounds)))
     ((and (string-prefix-p "/" text)
           (string-match "\\`/\\([^ \t\n]+\\)" text)
           (member (concat "/" (match-string 1 text)) (opencode-ide-completion-candidates opencode-ide--session ?/)))
      (opencode-ide-submit-prompt))
     ((and matches (not (member token matches)))
      (completion-at-point)
      (when (and capf (eq (char-before (nth 0 capf)) ?/)) (opencode-ide-completion-schedule-submit)))
     (t (newline)))))
(defun opencode-ide-completion-cleanup ()
  "Cancel explicit-completion callbacks when a view closes."
  (when (timerp opencode-ide-completion-submit-timer) (cancel-timer opencode-ide-completion-submit-timer))
  (setq opencode-ide-completion-submit-timer nil)
  (opencode-ide-completion-action-release))
(defun opencode-ide-completion-utf16-length (text)
  "Measure TEXT in JavaScript UTF-16 offsets."
  (/ (length (encode-coding-string text 'utf-16le t)) 2))
(defun opencode-ide-completion-inputs (text)
  "Reconstruct structured bindings from visible TEXT after editing or recall."
  (let (result)
    (dolist (entry opencode-ide-completion-bindings)
      (let ((token (car entry)) (offset 0))
        (while (string-match (concat "\\(?:\\`\\|[ \t\n]\\)\\(" (regexp-quote token) "\\)\\(?:[ \t\n]\\|\\'\\)") text offset)
          (let* ((begin (match-beginning 1)) (end (match-end 1))
                 (kind (cadr entry)) (payload (copy-tree (cddr entry)))
                 (mention (list (cons 'start (opencode-ide-completion-utf16-length (substring text 0 begin)))
                                (cons 'end (opencode-ide-completion-utf16-length (substring text 0 end))) (cons 'text token))))
            (push (cons 'mention mention) payload)
            (push payload (alist-get kind result))
            (setq offset end)))))
    (mapcar (lambda (entry) (cons (car entry) (nreverse (cdr entry)))) result)))
(defun opencode-ide-completion-dispatch (instance text delivery)
  "Handle known slash TEXT; return non-nil only when dispatched."
  (if-let* ((bounds (and (equal text (opencode-ide-prompt-text)) (opencode-ide-completion-inline-at-point))))
      (opencode-ide-completion-inline-dispatch instance
        (substring (buffer-substring-no-properties (car bounds) (cdr bounds)) 1) bounds)
   (when (string-match "\\`[ \t]*?/\\([^ \t\n]+\\)\\(?:[ \t\n]+\\(\\(?:.\\|\n\\)*\\)\\)?\\'" text)
    (let* ((name (match-string 1 text)) (arguments (or (match-string 2 text) ""))
           (local (cdr (assoc name opencode-ide-completion-local)))
           (submission (opencode-ide-composer-submission-capture text))
           (native (cl-find name (opencode-ide-catalog-items instance "command") :key (lambda (item) (plist-get item :name)) :test #'equal)))
      (cond ((member name opencode-ide-completion-inline-actions)
             (opencode-ide-completion-inline-dispatch instance name
               (when (equal text (opencode-ide-prompt-text))
                 (cons (+ opencode-ide-prompt-start (string-match "/" text))
                       (+ opencode-ide-prompt-start (string-match "/" text) 1 (length name))))))
            (local
             (unless (string-empty-p arguments) (user-error "/%s takes no arguments" name))
             (call-interactively local)
             (unless (member name '("undo" "redo"))
               (opencode-ide-composer-local-complete instance text submission)) t)
            (native
             (when (gethash instance opencode-ide-completion-commands) (user-error "Native command admission is still pending"))
             (puthash instance t opencode-ide-completion-commands)
             (opencode-ide-client-command instance (opencode-ide-mcp-session-v2-id instance)
              (let ((bindings (opencode-ide-completion-inputs arguments)))
                (when (opencode-ide-mcp-session-input-files instance)
                  (setf (alist-get 'files bindings)
                        (append (copy-tree (opencode-ide-mcp-session-input-files instance)) (alist-get 'files bindings))))
                (append (list (cons 'name name) (cons 'text arguments) (cons 'delivery (or delivery "steer")))
                        bindings))
              (lambda (_response error)
                (remhash instance opencode-ide-completion-commands)
                (if error (opencode-ide-transcript-notice instance error)
                  (opencode-ide-prompt-admitted instance text nil submission)))) t))))))
(provide 'opencode-ide-completion)
