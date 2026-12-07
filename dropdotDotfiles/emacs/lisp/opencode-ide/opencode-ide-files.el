;;; opencode-ide-files.el --- Decorated OpenCode changes tree -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'button)
(require 'hl-line)
(require 'opencode-ide-session)
(require 'opencode-ide-git)
(require 'opencode-ide-files-tree)
(require 'opencode-ide-section)
(require 'opencode-ide-progress)
(defvar opencode-ide--session)
(defvar ediff-buffer-B)
(defvar opencode-ide-files-preview--error)
(defvar opencode-ide-files--stores (make-hash-table :test 'eq :weakness 'key))
(defvar opencode-ide-files--views (make-hash-table :test 'eq))
(defvar-local opencode-ide-files--folds nil)
(defvar-local opencode-ide-files--git nil)
(defvar-local opencode-ide-files--git-errors nil)
(defvar-local opencode-ide-files--cancels nil)
(defvar-local opencode-ide-files--requests nil)
(defvar-local opencode-ide-files--epoch 0)
(defvar-local opencode-ide-files--timer nil)
(defvar-local opencode-ide-files--subscription nil)
(defvar-local opencode-ide-files--loading nil)
(defvar-local opencode-ide-files--errors nil)
(defvar-local opencode-ide-files--enabled t)
(defcustom opencode-ide-files-width 38 "Width of the changed-files sidebar."
  :type 'integer :group 'opencode-ide)
(defcustom opencode-ide-files-auto-show t
  "Show the changes tree when OpenCode starts file mutations or requests review.
Opening the tree does not select it or change the existing Ediff workflow."
  :type 'boolean :group 'opencode-ide)
(declare-function opencode-ide--resolve-session "opencode-ide")
(declare-function opencode-ide-protocol-cancel-request "opencode-ide-protocol")
(declare-function opencode-ide-session-diff "opencode-ide-diff-view")
(declare-function opencode-ide-v2-show-review "opencode-ide-v2")
(declare-function opencode-ide-review-recovery-owns-conversation-p "opencode-ide-review-recovery" (session conversation))
(declare-function opencode-ide-files-preview-select "opencode-ide-files-preview" ())
(declare-function evil-define-key* "evil")

(defun opencode-ide-files-store (instance)
  "Return INSTANCE's independent file history."
  (or (gethash instance opencode-ide-files--stores)
      (puthash instance (make-hash-table :test 'equal) opencode-ide-files--stores)))

(defun opencode-ide-files-record (instance conversation path kind status &optional destination tool review)
  "Record file activity without confusing approved proposals with applied edits."
  (when (and (stringp path) (not (string-empty-p path)))
    (let* ((state (opencode-ide-mcp-session-model instance))
           (c (and state (opencode-ide-state-conversation state conversation)))
           (directory (or (and c (plist-get (opencode-ide-conversation-state-location c) :directory))
                          (opencode-ide-mcp-session-project-dir instance)))
           (old (expand-file-name path directory))
           (target (if destination (expand-file-name destination directory) old))
           (key (list conversation target)) (store (opencode-ide-files-store instance))
           (record (copy-sequence (gethash key store))))
      (setq record (plist-put record :conversation conversation)
            record (plist-put record :path target)
            record (plist-put record :directory directory)
            record (plist-put record :kind (if (equal status "recorded") (or (plist-get record :kind) kind "update")
                                            (if destination "rename" (or kind "update")))))
      (when destination (setq record (plist-put record :old-path old)))
      (when (or (not (equal status "recorded")) (not (plist-get record :status)))
        (setq record (plist-put record :status status)))
      (when (member status '("applied" "recorded")) (setq record (plist-put record :applied t)))
      (when tool
        (unless (equal tool (plist-get record :tool)) (setq record (plist-put record :review nil)))
        (setq record (plist-put record :tool tool)))
      (when review (setq record (plist-put record :review review)))
      (puthash key record store))))

(defun opencode-ide-files-tool-paths (name input)
  "Return file records described by mutation tool NAME and complete INPUT."
  (when (stringp input)
    (setq input (condition-case nil
                    (json-parse-string input :object-type 'alist :array-type 'list)
                  (error nil))))
  (when (listp input)
    (cond
     ((member name '("edit" "write"))
      (when-let* ((path (or (alist-get 'path input) (alist-get 'filePath input)))
                  ((stringp path)) ((not (string-empty-p path))))
        (list (list :path path :kind "update"))))
     ((member name '("patch" "apply_patch"))
      (when-let* ((patch (or (alist-get 'patchText input) (alist-get 'patch input)))
                  ((stringp patch)))
        (let ((offset 0) files current)
          (while (string-match "^\\*\\*\\* \\(Add File\\|Update File\\|Delete File\\|Move to\\): \\(.+\\)$" patch offset)
            (let ((action (match-string 1 patch))
                  (path (string-trim (match-string 2 patch))))
              (setq offset (match-end 0))
              (if (equal action "Move to")
                  (when current (setf (plist-get current :destination) path))
                (setq current (list :path path :destination nil :kind
                                    (pcase action ("Add File" "add")
                                           ("Delete File" "delete") (_ "update"))))
                (push current files))))
          (nreverse files)))))))

(defun opencode-ide-files-tool-notice (instance event)
  "Observe mutation EVENT even when no review-bridge notification arrives."
  (when (memq (opencode-ide-event-kind event)
              '(tool-input-replaced tool-updated tool-finished))
    (let* ((conversation (opencode-ide-event-conversation-id event))
           (state (opencode-ide-mcp-session-model instance))
           (owner (and state (opencode-ide-state-conversation state conversation)))
           (message (and owner (gethash (opencode-ide-event-message-id event)
                                       (opencode-ide-conversation-state-messages owner))))
           (segment (and message (cl-find (opencode-ide-event-segment-id event)
                                         (opencode-ide-message-segments message)
                                         :key #'opencode-ide-segment-id :test #'equal)))
           (tool (and segment (opencode-ide-segment-tool-id segment)))
           (finished (eq (opencode-ide-event-kind event) 'tool-finished))
           (status (if finished
                       (if (and segment (eq (opencode-ide-segment-status segment) 'completed))
                           "applied" "failed")
                     "running"))
           (files (and segment (opencode-ide-files-tool-paths
                                (opencode-ide-segment-name segment)
                                (opencode-ide-segment-input segment))))
           bridge-record)
      (when (and files tool (opencode-ide-files-member-p instance conversation))
        ;; Review notifications are authoritative.  In particular, a failed
        ;; tool must not replace a rejected or conflicting review status.
        (maphash (lambda (_ record)
                   (when (and (equal conversation (plist-get record :conversation))
                              (equal tool (plist-get record :tool))
                              (not (equal "running" (plist-get record :status))))
                     (setq bridge-record t)))
                 (opencode-ide-files-store instance))
        (unless bridge-record
          (dolist (file files)
            (opencode-ide-files-record instance conversation (plist-get file :path)
                                      (plist-get file :kind) status
                                      (plist-get file :destination) tool))
          (when (and opencode-ide-files-auto-show (not (opencode-ide-progress-hidden-p))
                     (not (equal status "failed")))
            (opencode-ide-files-open instance t))
          (opencode-ide-files-schedule instance))))))

(defun opencode-ide-files-notice (kind instance data)
  "Observe structured file DATA without participating in approval or execution."
  (when (eq kind 'state)
    (opencode-ide-files-tool-notice instance data))
  (when (and (eq kind 'state) (eq (opencode-ide-event-kind data) 'connection-changed)
             (eq (opencode-ide-mcp-session-connection instance) 'connected))
    (when-let* ((buffer (gethash instance opencode-ide-files--views)) ((buffer-live-p buffer)))
      (with-current-buffer buffer (opencode-ide-files-subscribe))
      (opencode-ide-files-schedule instance)))
  (when (eq kind 'files)
    (let ((conversation (or (alist-get 'sessionID data) (opencode-ide-mcp-session-v2-id instance)))
          (tool (alist-get 'toolID data)) (status (alist-get 'status data))
          (items (or (alist-get 'files data) (when (alist-get 'path data) (list data)))))
      (dolist (item items)
        (opencode-ide-files-record instance conversation (alist-get 'path item) (alist-get 'kind item)
                                  status (alist-get 'destination item) tool (alist-get 'reviewID data)))
      ;; Cancellation/failure messages may contain only the tool identity.
      (when (and tool (or (alist-get 'files data) (not (alist-get 'path data))))
        (maphash (lambda (_ record)
                   (when (and (equal conversation (plist-get record :conversation))
                              (equal tool (plist-get record :tool)))
                     (setf (plist-get record :status) status))) (opencode-ide-files-store instance)))
      (if (and opencode-ide-files-auto-show (member status '("proposed" "waiting"))
               (or (not (opencode-ide-progress-hidden-p)) (equal status "waiting"))
               (opencode-ide-files-member-p instance conversation)
               (cl-some (lambda (item)
                          (let ((path (alist-get 'path item)))
                            (and (stringp path) (not (string-empty-p path))))) items))
          ;; Render the notice immediately; hydration stays outside the bridge
          ;; request.  Never use the interactive toggle for repeated tool events.
          (opencode-ide-files-open instance t)
        (when-let* ((buffer (gethash instance opencode-ide-files--views))
                    ((buffer-live-p buffer)))
          (with-current-buffer buffer (opencode-ide-files-render)))))
    (opencode-ide-files-schedule instance)))

(defun opencode-ide-files-member-p (instance id)
  "Whether ID belongs to the conversation currently displayed by INSTANCE."
  (let ((bound (opencode-ide-mcp-session-v2-id instance)) seen
        (found (and (fboundp 'opencode-ide-review-recovery-owns-conversation-p)
                    (opencode-ide-review-recovery-owns-conversation-p instance id))))
    (while (and id (not (member id seen)) (not found))
      (push id seen)
      (if (equal id bound) (setq found t)
        (setq id (when-let* ((c (opencode-ide-state-conversation (opencode-ide-session-init instance) id)))
                   (opencode-ide-conversation-state-parent-id c))))) found))

(defun opencode-ide-files-records (instance)
  "Return stable sorted records in INSTANCE's bound conversation family."
  (let (records)
    (maphash (lambda (_ r) (when (opencode-ide-files-member-p instance (plist-get r :conversation)) (push r records)))
             (opencode-ide-files-store instance))
    (sort records (lambda (a b) (string< (concat (plist-get a :conversation) (plist-get a :path))
                                       (concat (plist-get b :conversation) (plist-get b :path)))))))

(defvar opencode-ide-files-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "RET") #'opencode-ide-files-visit)
    (define-key map (kbd "TAB") #'opencode-ide-files-toggle-node)
    (define-key map (kbd "<left>") #'opencode-ide-files-parent)
    (define-key map (kbd "<right>") #'opencode-ide-files-expand)
    (define-key map (kbd "g") #'opencode-ide-files-refresh)
    (define-key map (kbd "q") #'opencode-ide-files-close)
    (define-key map (kbd "D") #'opencode-ide-session-diff)
    map))

;; Install on reload too: an existing session already has its mode map.
(dolist (binding '(([down-mouse-1] . mouse-set-point)
                   ([mouse-1] . opencode-ide-files-mouse)
                   ([double-down-mouse-1] . ignore)
                   ([double-mouse-1] . opencode-ide-files-mouse)
                   ([triple-down-mouse-1] . ignore)
                   ([triple-mouse-1] . ignore)
                   ([drag-mouse-1] . ignore)))
  (define-key opencode-ide-files-mode-map (car binding) (cdr binding)))

(defun opencode-ide-files--configure-display ()
  "Keep the tree compact even when global display modes enable themselves."
  (when (bound-and-true-p visual-line-mode) (visual-line-mode -1))
  (when (bound-and-true-p display-line-numbers-mode) (display-line-numbers-mode -1))
  (setq-local truncate-lines t truncate-partial-width-windows t
              word-wrap nil display-line-numbers nil)
  (hl-line-mode 1))

(define-derived-mode opencode-ide-files-mode special-mode "OpenCode-Files"
  "Changes-only tree.  Git badges describe current repository state."
  (opencode-ide-files--configure-display)
  (add-hook 'after-change-major-mode-hook #'opencode-ide-files--configure-display 100 t)
  (setq-local mode-line-format
              '(" " mode-name (:eval (opencode-ide-files-details))))
  (setq opencode-ide-files--folds (make-hash-table :test 'equal)
        opencode-ide-files--git (make-hash-table :test 'equal)
        opencode-ide-files--git-errors (make-hash-table :test 'equal))
  (add-hook 'kill-buffer-hook #'opencode-ide-files-release nil t))
(with-eval-after-load 'evil
  (evil-define-key* '(normal motion) opencode-ide-files-mode-map
    (kbd "RET") #'opencode-ide-files-visit (kbd "TAB") #'opencode-ide-files-toggle-node
    "h" #'opencode-ide-files-parent "l" #'opencode-ide-files-expand
    (kbd "<left>") #'opencode-ide-files-parent (kbd "<right>") #'opencode-ide-files-expand
    "g" #'opencode-ide-files-refresh "q" #'opencode-ide-files-close "D" #'opencode-ide-session-diff
    [down-mouse-1] #'mouse-set-point [mouse-1] #'opencode-ide-files-mouse
    [double-down-mouse-1] #'ignore [double-mouse-1] #'opencode-ide-files-mouse
    [triple-down-mouse-1] #'ignore [triple-mouse-1] #'ignore
    [drag-mouse-1] #'ignore))

(defun opencode-ide-files-close ()
  "Close this sidebar and release its work, retaining observed file history."
  (interactive)
  (setq opencode-ide-files--enabled nil)
  (let ((buffer (current-buffer))) (delete-windows-on buffer) (kill-buffer buffer)))

(defun opencode-ide-files-close-review (instance)
  "Close INSTANCE's changes panel when its Ediff review exits."
  (when-let* ((buffer (gethash instance opencode-ide-files--views))
              ((buffer-live-p buffer)))
    (with-current-buffer buffer (opencode-ide-files-close))))
(defun opencode-ide-files-mouse (event)
  "Select EVENT's row; double-click to open its diff or toggle its folder.
Keep focus in the tree.  Headers and empty space have no file action."
  (interactive "e")
  (let* ((position (event-end event))
         (window (posn-window position))
         (point (posn-point position)))
    (when (and (window-live-p window) (integer-or-marker-p point)
               (not (posn-area position))
               (with-current-buffer (window-buffer window)
                 (derived-mode-p 'opencode-ide-files-mode)))
      (select-window window)
      (with-current-buffer (window-buffer window)
        (goto-char point)
        (let ((double (memq 'double (event-modifiers event)))
              (button (button-at (point))))
          (cond
           (button (unless double (button-activate button)))
           ((get-text-property (line-beginning-position) 'opencode-files-key)
            (beginning-of-line)
            (when double
              (if (get-text-property (point) 'opencode-files-directory)
                  (opencode-ide-files-toggle-node)
                (opencode-ide-files-preview-select))))))))))

(defun opencode-ide-files-show (buffer)
  "Redisplay BUFFER without selecting it or splitting a side window."
  (display-buffer-in-side-window buffer
    `((side . left) (slot . -2) (window-width . ,opencode-ide-files-width)
      (window-parameters . ((no-delete-other-windows . t) (opencode-files . t))))))

(defun opencode-ide-files-subscribe ()
  "Attach this view to its instance once, including after server restart."
  (unless opencode-ide-files--subscription
    (setq opencode-ide-files--subscription
          (opencode-ide-session-subscribe opencode-ide--session
            (lambda (owner event _changes)
              (when (memq (opencode-ide-event-kind event)
                          '(session-bound message-upserted tool-finished execution-ended turn-finished snapshot-loaded))
                (opencode-ide-files-schedule owner)))))))

(defun opencode-ide-files-open (instance &optional cached)
  "Ensure INSTANCE's changes tree is visible without taking focus.
With CACHED, render known files immediately without starting history requests."
  (let ((buffer (gethash instance opencode-ide-files--views)))
    (unless (buffer-live-p buffer)
      (setq buffer (generate-new-buffer (format "*opencode files %s*" (opencode-ide-mcp-session-session-id instance))))
      (puthash instance buffer opencode-ide-files--views)
      (with-current-buffer buffer
        (opencode-ide-files-mode)
        (setq-local opencode-ide--session instance default-directory (opencode-ide-mcp-session-project-dir instance))))
    (with-current-buffer buffer
      (opencode-ide-files-subscribe)
      (setq opencode-ide-files--enabled t)
      (if cached (opencode-ide-files-render) (opencode-ide-files-refresh)))
    (save-selected-window (opencode-ide-files-show buffer))
    buffer))

(defun opencode-ide-files (&optional instance)
  "Toggle the changed-files tree for INSTANCE, preserving existing diff actions."
  (interactive)
  (let* ((instance (or instance opencode-ide--session (opencode-ide--resolve-session 'auto)))
         (buffer (gethash instance opencode-ide-files--views)))
    (unless instance (user-error "No OpenCode instance"))
    (if (and (buffer-live-p buffer) (get-buffer-window buffer t))
        (with-current-buffer buffer (opencode-ide-files-close))
      (opencode-ide-files-open instance))))

(defun opencode-ide-files-label (record)
  "Describe RECORD's applied and proposal states separately."
  (format "%s%s%s" (pcase (plist-get record :kind) ((or "add" "added") "A")
                       ((or "delete" "deleted") "D") ((or "rename" "renamed") "R") (_ "M"))
          (if (plist-get record :applied) " applied" "")
          (let ((status (plist-get record :status)))
            (if (member status '("recorded" "applied")) "" (concat " · " (or status "proposed"))))))

(defun opencode-ide-files-details ()
  "Return the selected file's review details for the sidebar mode line."
  (let* ((record (get-text-property (line-beginning-position) 'opencode-files-record))
         (label (and record (concat " OpenCode: " (opencode-ide-files-label record)))))
   (unless (opencode-ide-progress-hidden-p)
    (if opencode-ide-files-preview--error
        (propertize " Preview unavailable" 'face 'warning 'help-echo opencode-ide-files-preview--error)
      (when label
        (propertize label 'help-echo (get-text-property (line-beginning-position) 'opencode-files-detail)))))))

(defun opencode-ide-files-render ()
  "Render a project-rooted tree, retaining selected identities and window anchors."
  (let* ((records (cl-remove-if-not
                   (lambda (record)
                     (if (opencode-ide-progress-hidden-p)
                         (member (plist-get record :status) '("pending" "waiting"))
                      (or (plist-get record :applied)
                         (member (plist-get record :status)
                                 '("proposed" "running" "waiting" "accepted")))))
                   (opencode-ide-files-records opencode-ide--session)))
         (roots (opencode-ide-files-tree-build records (opencode-ide-mcp-session-project-dir opencode-ide--session)))
         (position (point)) (key (get-text-property (line-beginning-position) 'opencode-files-key))
         (windows (mapcar (lambda (w) (list w (opencode-ide-files-anchor (window-start w))
                                             (opencode-ide-files-anchor (window-point w)))) (get-buffer-window-list nil nil t)))
         (inhibit-read-only t))
    (erase-buffer)
    (insert (propertize "Changes " 'face 'bold)
            (propertize (format "(%d)  " (apply #'+ (mapcar (lambda (r) (plist-get r :count)) roots))) 'face 'shadow))
    (insert-text-button "↻" 'action (lambda (_) (opencode-ide-files-refresh))
                        'help-echo "Refresh changes and Git status (g)" 'follow-link t)
    (insert "\n\n")
    (dolist (root roots)
      (opencode-ide-files-tree-decorate root opencode-ide--session
                                        opencode-ide-files--git opencode-ide-files--git-errors)
      (opencode-ide-files-tree-insert root (plist-get root :path) 0 opencode-ide--session
                                     opencode-ide-files--folds opencode-ide-files--git opencode-ide-files--git-errors))
    (unless records (insert (propertize (if (opencode-ide-progress-hidden-p)
                                           "  Intermediate activity hidden (Progress: Off).\n"
                                         "  No session changes\n") 'face 'shadow)))
    (unless (opencode-ide-progress-hidden-p)
    (when (and (numberp opencode-ide-files--loading) (> opencode-ide-files--loading 0))
      (insert (propertize "\nFetching history…\n" 'face 'shadow)))
    (dolist (error (delete-dups (copy-sequence opencode-ide-files--errors)))
      (insert (propertize (concat "\nHistory: " error "\n") 'face 'warning)))
    (let (seen)
      (maphash
       (lambda (directory error)
         (when (and error (not (member error seen)))
           (push error seen)
           (insert (propertize (concat "\nGit: " error)
                               'face (if (equal error "Git status loading") 'shadow 'warning)
                               'help-echo (concat directory "\n" error "\nPress g to retry Git status.")))
           (unless (equal error "Git status loading")
             (insert "  ")
             (insert-text-button "Retry" 'action (lambda (_) (opencode-ide-files-refresh))
                                 'help-echo "Retry history and Git status (g)" 'follow-link t))
           (insert "\n"))) opencode-ide-files--git-errors)))
    (goto-char (min position (point-max)))
    (when key (goto-char (opencode-ide-files-restore-anchor (list key 0 position))))
    (dolist (entry windows) (when (window-live-p (car entry))
                            (set-window-point (car entry) (opencode-ide-files-restore-anchor (nth 2 entry)))
                            (set-window-start (car entry) (opencode-ide-files-restore-anchor (cadr entry)) t)))
    (when (fboundp 'opencode-ide-files-preview-at-point)
      (opencode-ide-files-preview-at-point))))

(defun opencode-ide-files-anchor (position)
  "Capture POSITION using its stable file/directory identity and line offset."
  (save-excursion
    (goto-char position)
    (list (get-text-property (line-beginning-position) 'opencode-files-key)
          (- position (line-beginning-position)) position)))
(defun opencode-ide-files-restore-anchor (anchor)
  "Restore ANCHOR in the latest tree, falling back to a bounded position."
  (or (when (car anchor)
        (save-excursion
          (goto-char (point-min))
          (let (found)
            (while (and (not found) (< (point) (point-max)))
              (if (or (equal (car anchor) (get-text-property (point) 'opencode-files-key))
                      (member (car anchor) (get-text-property (point) 'opencode-files-keys)))
                  (setq found (min (line-end-position) (+ (point) (cadr anchor))))
                (forward-line 1))) found)))
      (min (or (nth 2 anchor) 1) (point-max))))

(defun opencode-ide-files-toggle-node ()
  "Toggle the directory at point; file nodes visit their existing source."
  (interactive)
  (if (get-text-property (line-beginning-position) 'opencode-files-directory)
      (let ((key (get-text-property (line-beginning-position) 'opencode-files-key))
            (keys (get-text-property (line-beginning-position) 'opencode-files-keys))
            (folded (get-text-property (line-beginning-position) 'opencode-files-folded)))
        (dolist (alias keys) (remhash alias opencode-ide-files--folds))
        (unless folded (puthash key t opencode-ide-files--folds))
        (opencode-ide-files-render))
    (opencode-ide-files-visit)))

(defun opencode-ide-files-expand ()
  "Expand the current directory or move to its first child."
  (interactive)
  (let ((key (get-text-property (line-beginning-position) 'opencode-files-key)))
    (when (get-text-property (line-beginning-position) 'opencode-files-directory)
      (if (get-text-property (line-beginning-position) 'opencode-files-folded)
          (opencode-ide-files-toggle-node)
        (let* ((next (save-excursion (forward-line 1) (point)))
               (child (get-text-property next 'opencode-files-key)))
          (when (and child (equal (nth 1 key) (nth 1 child))
                     (string-prefix-p (nth 2 key) (nth 2 child)))
            (goto-char next)))))))

(defun opencode-ide-files-parent ()
  "Collapse an open directory, otherwise move to its parent."
  (interactive)
  (let* ((key (get-text-property (line-beginning-position) 'opencode-files-key))
         (folder (get-text-property (line-beginning-position) 'opencode-files-directory))
         (parent (get-text-property (line-beginning-position) 'opencode-files-parent-key)))
    (when key
      (if (and folder (not (get-text-property (line-beginning-position) 'opencode-files-folded)))
          (opencode-ide-files-toggle-node)
        (when parent
          (goto-char (opencode-ide-files-restore-anchor (list parent 0 (point)))))))))

(defun opencode-ide-files-visit ()
  "Visit a source or restore its paired proposal Ediff.
Never replace one pane of a pending review with a different source file."
  (interactive)
  (if (get-text-property (line-beginning-position) 'opencode-files-directory)
      (opencode-ide-files-toggle-node)
    (let* ((record (get-text-property (line-beginning-position) 'opencode-files-record))
           (path (plist-get record :path))
           (diffs (opencode-ide-mcp-session-active-diffs opencode-ide--session))
           (review (plist-get record :review))
           (info (and diffs (gethash review diffs)))
           (control (alist-get 'control-buffer info)) active)
      (unless record (user-error "Choose a file"))
      ;; A newer mutation can replace the row's review ID.  Recover the
      ;; currently displayed review by path rather than opening its source.
      (dolist (instance (delete-dups (cons opencode-ide--session
                                          (hash-table-values opencode-ide-mcp--sessions))))
         (when-let* ((reviews (opencode-ide-mcp-session-active-diffs instance)))
           (maphash
            (lambda (id entry)
              (when (buffer-live-p (alist-get 'control-buffer entry))
                (setq active t)
                (when (and (eq instance opencode-ide--session)
                           (member path (list (alist-get 'old-file-path entry)
                                              (alist-get 'new-file-path entry))))
                  (setq review id control (alist-get 'control-buffer entry))))) reviews)))
      (cond ((buffer-live-p control) (opencode-ide-v2-show-review review))
            ((member (plist-get record :status) '("waiting" "proposed" "pending" "accepted"))
             (message "Proposal is queued; the existing review workflow will open its Ediff"))
            (active (message "Finish or cancel the active review before opening another file; its comparison panes are preserved"))
            ((or (get-file-buffer path) (file-exists-p path)) (find-file-other-window path))
            (t (message "%s is absent; recorded changes remain available through Session changes" path))))))

(defun opencode-ide-files-current-p (buffer epoch)
  "Whether BUFFER still owns asynchronous work from EPOCH."
  (and (buffer-live-p buffer) (= epoch (buffer-local-value 'opencode-ide-files--epoch buffer))))
(defun opencode-ide-files-own (request)
  "Own a cancellable HTTP REQUEST, if one was returned."
  (when (opencode-ide-request-p request) (push request opencode-ide-files--requests)))

(defun opencode-ide-files-hydrate (conversation)
  "Hydrate recorded changed paths for CONVERSATION without rebinding it."
  (let ((buffer (current-buffer)) (epoch opencode-ide-files--epoch) (instance opencode-ide--session)
        (state (opencode-ide-state-create conversation)) cursors)
    (cl-labels
        ((valid () (opencode-ide-files-current-p buffer epoch))
         (diffs (turns)
           (when (valid)
             (with-current-buffer buffer
               (if (null turns) (progn (cl-decf opencode-ide-files--loading) (opencode-ide-files-refresh-git) (opencode-ide-files-render))
                 (let ((inputs (plist-get (car turns) :inputs)))
                   (opencode-ide-files-own
                    (opencode-ide-client-get-diff instance conversation
                     (lambda (files error)
                       (when (valid)
                         (with-current-buffer buffer
                           (if error (push (opencode-ide-error-text error) opencode-ide-files--errors)
                             (dolist (file files)
                               (opencode-ide-files-record instance conversation (plist-get file :file)
                                 (plist-get file :status) "recorded")))
                           (diffs (cdr turns))))) :from (car inputs) :to (car (last inputs)) :context 0)))))))
         (page (cursor)
           (when (valid)
             (with-current-buffer buffer
               (opencode-ide-files-own
                (opencode-ide-client-list-messages instance conversation
                 (lambda (result error)
                   (when (valid)
                     (with-current-buffer buffer
                       (if error (progn (push (opencode-ide-error-text error) opencode-ide-files--errors) (diffs nil))
                         (dolist (message (plist-get result :items))
                           (setq state (car (opencode-ide-state-reduce state (make-opencode-ide-event :kind 'message-upserted
                             :conversation-id conversation :message-id (opencode-ide-message-id message) :source 'snapshot
                             :data (list :message message))))))
                         (let ((next (plist-get result :next)))
                           (if (and next (not (member next cursors))) (progn (push next cursors) (page next))
                             (diffs (cl-remove-if-not (lambda (turn) (plist-get turn :inputs))
                                      (when-let* ((c (opencode-ide-state-conversation state conversation)))
                                        (opencode-ide-conversation-state-turns c))))))))))
                 :order "asc" :limit 100 :cursor cursor))))))
      (page nil))))

(defun opencode-ide-files-refresh-git ()
  "Refresh only Git decorations for the displayed session's directories."
  (mapc #'funcall opencode-ide-files--cancels)
  (setq opencode-ide-files--cancels nil)
  (let ((buffer (current-buffer)) (epoch opencode-ide-files--epoch) directories)
    (dolist (record (opencode-ide-files-records opencode-ide--session))
      (cl-pushnew (plist-get record :directory) directories :test #'equal))
    (dolist (directory directories)
      (puthash directory "Git status loading" opencode-ide-files--git-errors)
      (push (opencode-ide-git-refresh directory
              (lambda (table error)
                (when (opencode-ide-files-current-p buffer epoch)
                  (with-current-buffer buffer
                    (puthash directory error opencode-ide-files--git-errors)
                    (let (stale)
                      (maphash (lambda (path _value) (when (file-in-directory-p path directory) (push path stale))) opencode-ide-files--git)
                      (dolist (path stale) (remhash path opencode-ide-files--git)))
                    (when table (maphash (lambda (path entry) (puthash path entry opencode-ide-files--git)) table))
                    (opencode-ide-files-render))))) opencode-ide-files--cancels))))

(defun opencode-ide-files-refresh ()
  "Refresh the sidebar asynchronously without changing conversation or cwd."
  (interactive)
  (opencode-ide-files-cancel)
  (setq opencode-ide-files--errors nil opencode-ide-files--loading 0)
  (clrhash opencode-ide-files--git)
  (clrhash opencode-ide-files--git-errors)
  (let ((ids (list (opencode-ide-mcp-session-v2-id opencode-ide--session))))
    (maphash (lambda (id _c) (when (opencode-ide-files-member-p opencode-ide--session id) (cl-pushnew id ids :test #'equal)))
             (opencode-ide-state-conversations (opencode-ide-session-init opencode-ide--session)))
    (when (eq (opencode-ide-mcp-session-connection opencode-ide--session) 'connected)
      (setq opencode-ide-files--loading (length ids))
      (dolist (id ids) (opencode-ide-files-hydrate id))))
  (opencode-ide-files-refresh-git)
  (opencode-ide-files-render))

(defun opencode-ide-files-schedule (instance)
  "Coalesce INSTANCE's refreshes independently from transcript rendering."
  (when-let* ((buffer (gethash instance opencode-ide-files--views)) ((buffer-live-p buffer)))
    (with-current-buffer buffer
      (unless (timerp opencode-ide-files--timer)
        (setq opencode-ide-files--timer
              (run-at-time 0.3 nil (lambda () (when (buffer-live-p buffer)
                (with-current-buffer buffer (setq opencode-ide-files--timer nil) (opencode-ide-files-refresh))))))))))
(defun opencode-ide-files-cancel ()
  "Cancel this view's work and invalidate late callbacks."
  (cl-incf opencode-ide-files--epoch)
  (when (timerp opencode-ide-files--timer) (cancel-timer opencode-ide-files--timer))
  (setq opencode-ide-files--timer nil)
  (mapc #'funcall opencode-ide-files--cancels)
  (setq opencode-ide-files--cancels nil)
  (let ((requests opencode-ide-files--requests))
    (setq opencode-ide-files--requests nil)
    (dolist (request requests) (opencode-ide-protocol-cancel-request request))))
(defun opencode-ide-files-release ()
  "Release the sidebar without stopping its OpenCode instance."
  (opencode-ide-files-cancel)
  (opencode-ide-session-unsubscribe opencode-ide--session opencode-ide-files--subscription)
  (remhash opencode-ide--session opencode-ide-files--views))
(defun opencode-ide-files-lifecycle (instance kind)
  "Release only sidebar resources when INSTANCE stops or exits."
  (when (memq kind '(transport-stopped server-exited))
    (when-let* ((buffer (gethash instance opencode-ide-files--views)) ((buffer-live-p buffer)))
      (with-current-buffer buffer (opencode-ide-files-cancel) (setq opencode-ide-files--loading 0)
        (opencode-ide-session-unsubscribe instance opencode-ide-files--subscription)
        (setq opencode-ide-files--subscription nil)
        (opencode-ide-files-render)))))
(defun opencode-ide-files-ediff ()
  "Restore the owning sidebar after Ediff sets up or rebuilds its windows."
  (maphash
   (lambda (instance buffer)
     (when (and (buffer-live-p buffer) (buffer-local-value 'opencode-ide-files--enabled buffer))
       (let ((diffs (opencode-ide-mcp-session-active-diffs instance)) owned)
         (when (hash-table-p diffs)
           (maphash
            (lambda (_ info)
              (let ((source (alist-get 'buffer-A info))
                    (proposal (alist-get 'buffer-B info))
                    (control (alist-get 'control-buffer info)))
                (when (and (buffer-live-p proposal)
                           (or (eq ediff-buffer-B proposal)
                               ;; An earlier startup hook can select the
                               ;; composer, leaving Ediff's buffer-local
                               ;; variables unavailable in the current buffer.
                               (and (buffer-live-p control) (buffer-live-p source)
                                    (get-buffer-window source (selected-frame))
                                    (get-buffer-window proposal (selected-frame)))))
                  (setq owned t))))
            diffs))
         (when (and owned (not (get-buffer-window buffer (selected-frame))))
           (save-selected-window (opencode-ide-files-show buffer)))))) opencode-ide-files--views))
(defun opencode-ide-files-after-save ()
  "Refresh visible decorations after a relevant source is saved or reverted."
  (when buffer-file-name
    (let ((path (expand-file-name buffer-file-name)))
      (maphash (lambda (instance buffer)
                 (when (and (buffer-live-p buffer) (get-buffer-window buffer t)
                            (cl-some (lambda (r) (equal path (plist-get r :path))) (opencode-ide-files-records instance)))
                   (opencode-ide-files-schedule instance))) opencode-ide-files--views))))
(add-hook 'opencode-ide-session-event-hook #'opencode-ide-files-notice)
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-files-lifecycle)
(add-hook 'after-save-hook #'opencode-ide-files-after-save)
(add-hook 'after-revert-hook #'opencode-ide-files-after-save)
(with-eval-after-load 'ediff
  (add-hook 'ediff-startup-hook #'opencode-ide-files-ediff 90)
  (add-hook 'ediff-after-setup-windows-hook #'opencode-ide-files-ediff 90))
(require 'opencode-ide-files-preview)
(provide 'opencode-ide-files)
;;; opencode-ide-files.el ends here
