;;; opencode-ide-files-preview.el --- Follow the Changes tree cursor -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'ediff)
(require 'opencode-ide-client)
(require 'opencode-ide-progress-view)
(require 'opencode-ide-review-display)
(require 'opencode-ide-review-actions)
(defvar opencode-ide-files-mode-map)
(defvar opencode-ide-files--views)
(defvar opencode-ide--session)
(defvar opencode-ide-v2--reviews)
(declare-function opencode-ide-files-close "opencode-ide-files")
(declare-function opencode-ide-files-show "opencode-ide-files" (buffer))
(declare-function opencode-ide-files-render "opencode-ide-files" ())
(declare-function opencode-ide-files-visit "opencode-ide-files")
(declare-function opencode-ide-v2-show-review "opencode-ide-v2" (key))
(declare-function opencode-ide-files-tree-active-p "opencode-ide-files-tree" (record instance))

(defcustom opencode-ide-files-follow-cursor t
  "Preview a file's comparison when point moves onto its Changes tree row.
Every comparison retains an editable After draft. Browsing never starts,
approves, rejects, or reorders pending reviews."
  :type 'boolean :group 'opencode-ide)
(defvar-local opencode-ide-files-preview--selection nil)
(defvar-local opencode-ide-files-preview--explicit nil
  "Conversation/path explicitly selected by mouse, even with cursor follow off.")
(defvar-local opencode-ide-files-preview--generation 0)
(defvar-local opencode-ide-files-preview--timer nil)
(defvar-local opencode-ide-files-preview--request nil)
(defvar-local opencode-ide-files-preview--control nil)
(defvar-local opencode-ide-files-preview--path nil)
(defvar-local opencode-ide-files-preview--error nil)
(defvar opencode-ide-files-preview--switching nil)
(defvar opencode-ide-files-preview--snapshots (make-hash-table :test 'eq :weakness 'key))
(defvar opencode-ide-files-preview--revision 0)

(defun opencode-ide-files-preview--snapshot (session record)
  "Find SESSION's snapshot for RECORD, including either side of a rename."
  (let ((cache (gethash session opencode-ide-files-preview--snapshots)) found)
    (when cache
      (maphash
       (lambda (key snapshot)
         (when (and (equal (car key) (plist-get record :conversation))
                    (equal (plist-get snapshot :tool) (plist-get record :tool))
                    (cl-intersection (delq nil (list (plist-get record :path) (plist-get record :old-path)))
                                     (list (cadr key) (plist-get snapshot :source)) :test #'equal))
           (setq found snapshot))) cache))
    found))

(defun opencode-ide-files-preview-notice (session data)
  "Consume private proposal snapshots in DATA for SESSION.
Return metadata without snapshot contents for sidebar and transcript observers."
  (let* ((conversation (or (alist-get 'sessionID data) (opencode-ide-mcp-session-v2-id session)))
         (tool (alist-get 'toolID data))
         (status (alist-get 'status data))
         (cache (or (gethash session opencode-ide-files-preview--snapshots)
                    (puthash session (make-hash-table :test 'equal) opencode-ide-files-preview--snapshots))))
    (dolist (item (alist-get 'previews data))
      (when (and (stringp (alist-get 'path item))
                 (stringp (alist-get 'before item)) (stringp (alist-get 'after item)))
        (let* ((source (expand-file-name (alist-get 'path item) (opencode-ide-mcp-session-project-dir session)))
               (target (if (alist-get 'destination item)
                           (expand-file-name (alist-get 'destination item) (opencode-ide-mcp-session-project-dir session))
                         source)) stale)
          ;; A new mutation owns both paths, even when it renames a previous target.
          (maphash (lambda (key snapshot)
                     (when (and (equal (car key) conversation)
                                (cl-intersection (list source target)
                                                 (list (cadr key) (plist-get snapshot :source)) :test #'equal))
                       (push key stale))) cache)
          (dolist (key stale) (remhash key cache))
          (puthash (list conversation target)
                   (list :source source :tool tool :before (alist-get 'before item) :after (alist-get 'after item)
                         :operation (alist-get 'operationID item) :index (alist-get 'fileIndex item)
                         :kind (alist-get 'kind item)
                         :revision (cl-incf opencode-ide-files-preview--revision)) cache))))
    (let (stale)
      (maphash
       (lambda (key snapshot)
         (when (and (equal (car key) conversation) (equal (plist-get snapshot :tool) tool)
                    (or (not (alist-get 'path data)) (alist-get 'files data)
                        (member (alist-get 'path data) (list (cadr key) (plist-get snapshot :source)))
                        (member (alist-get 'destination data) (list (cadr key) (plist-get snapshot :source)))))
           (cond
            ((member status '("rejected" "cancelled" "failed" "conflicting" "unchanged")) (push key stale))
            ((and (equal status "accepted") (stringp (alist-get 'content data)))
             (setf (plist-get snapshot :after) (alist-get 'content data)
                   (plist-get snapshot :revision) (cl-incf opencode-ide-files-preview--revision)))))) cache)
      (dolist (key stale) (remhash key cache)))
    (when-let* ((tree (and (boundp 'opencode-ide-files--views) (gethash session opencode-ide-files--views)))
                ((buffer-live-p tree)))
      (with-current-buffer tree (opencode-ide-files-preview-at-point)))
    (assq-delete-all 'previews (copy-alist data))))

(defun opencode-ide-files-preview-lifecycle (session kind)
  "Release SESSION's snapshots and pending previews when KIND ends its transport."
  (when (memq kind '(transport-stopped server-exited))
    (remhash session opencode-ide-files-preview--snapshots)
    (when-let* ((tree (and (boundp 'opencode-ide-files--views) (gethash session opencode-ide-files--views)))
                ((buffer-live-p tree)))
      (with-current-buffer tree (opencode-ide-files-preview-cancel)))))

(defun opencode-ide-files-preview--unavailable (record failure)
  "Explain why RECORD's comparison failed without relabeling the visible diff."
  (setq opencode-ide-files-preview--error
        (format "%s: %s" (plist-get record :path) (error-message-string failure)))
  (force-mode-line-update)
  (message "OpenCode preview unavailable for %s" opencode-ide-files-preview--error))

(defun opencode-ide-files-preview--stop ()
  "Release this tree's disposable preview without answering any review."
  (let ((control opencode-ide-files-preview--control)
        (opencode-ide-files-preview--switching t)
        ;; Ediff moves the mouse while quitting when this is non-nil.  A
        ;; preview replacement tears down before its creation-time binding.
        (ediff-grab-mouse nil))
    (setq opencode-ide-files-preview--control nil)
    (when (buffer-live-p control)
      (with-current-buffer control (ediff-really-quit nil)))))

(defun opencode-ide-files-preview-cancel ()
  "Cancel pending cursor work and release this tree's disposable preview."
  (cl-incf opencode-ide-files-preview--generation)
  (when (timerp opencode-ide-files-preview--timer)
    (cancel-timer opencode-ide-files-preview--timer))
  (setq opencode-ide-files-preview--timer nil)
  (when opencode-ide-files-preview--request
    (opencode-ide-protocol-cancel-request opencode-ide-files-preview--request))
  (setq opencode-ide-files-preview--request nil)
  (opencode-ide-files-preview--stop))

(defun opencode-ide-files-preview--current-p (tree generation)
  "Whether TREE still wants the result of GENERATION and has focus."
  (and (buffer-live-p tree)
       (eq (window-buffer (selected-window)) tree)
       (with-current-buffer tree
         (and (or opencode-ide-files-follow-cursor opencode-ide-files-preview--explicit)
              (= generation opencode-ide-files-preview--generation)))))

(defun opencode-ide-files-preview--live-review (record)
  "Find RECORD's existing editable review without changing its queue."
  (let ((diffs (opencode-ide-mcp-session-active-diffs opencode-ide--session)) found)
    (when (hash-table-p diffs)
      (maphash
       (lambda (key info)
         (when (and (buffer-live-p (alist-get 'control-buffer info))
                    (or (equal key (plist-get record :review))
                        (cl-intersection (delq nil (list (plist-get record :path) (plist-get record :old-path)))
                                         (list (alist-get 'old-file-path info) (alist-get 'new-file-path info))
                                         :test #'equal)))
           (setq found key))) diffs))
    found))

(defun opencode-ide-files-preview--draft (record before after)
  "Resolve RECORD's retained editable draft from complete BEFORE and AFTER."
  (let* ((session opencode-ide--session)
         (snapshot (opencode-ide-files-preview--snapshot session record))
         (review (and (boundp 'opencode-ide-v2--reviews)
                      (gethash (plist-get record :review) opencode-ide-v2--reviews)))
         (item (and (eq session (plist-get review :session)) (plist-get review :item)))
         (historical (not (member (plist-get record :status)
                                   '("proposed" "pending" "waiting" "accepted" "running")))))
    (or (and (not historical) (plist-get review :draft))
        (opencode-ide-review-actions-draft
         session (or (and (not historical) item)
                     `((path . ,(or (plist-get record :old-path) (plist-get record :path)))
                       (destination . ,(and (plist-get record :old-path) (plist-get record :path)))
                       (sessionID . ,(plist-get record :conversation)) (toolID . ,(plist-get record :tool))
                       (operationID . ,(unless historical (plist-get snapshot :operation)))
                       (fileIndex . ,(plist-get snapshot :index))
                       (kind . ,(or (plist-get snapshot :kind) (plist-get record :kind)))
                       (before . ,before) (after . ,after))) historical))))

(defun opencode-ide-files-preview--show (tree generation record before after)
  "Show retained BEFORE and AFTER drafts for RECORD, keeping focus in TREE."
  (when (and (opencode-ide-files-preview--current-p tree generation)
             (or (not (opencode-ide-progress-hidden-p))
                 (member (plist-get record :status) '("pending" "waiting"))))
    (with-current-buffer tree
      (opencode-ide-files-preview--stop)
      (let ((draft (opencode-ide-files-preview--draft record before after))
            (left (generate-new-buffer " *OpenCode preview before*"))
            (right (generate-new-buffer " *OpenCode preview after*"))
            (ediff-window-setup-function #'ediff-setup-windows-plain)
            (ediff-split-window-function #'split-window-horizontally)
            (ediff-grab-mouse nil)
            (side-windows
             (cl-loop for w in (window-list)
                      when (window-parameter w 'window-side)
                      collect (list (window-buffer w) (window-dedicated-p w)
                                    `((side . ,(window-parameter w 'window-side))
                                      (slot . ,(window-parameter w 'window-slot))
                                      (window-width . ,(window-total-width w))
                                      (window-height . ,(window-total-height w))
                                      (window-parameters . ,(window-parameters w))))))
            control)
        (condition-case failure
            (save-selected-window
              (cl-mapc
               (lambda (buffer text label)
                 (with-current-buffer buffer
                   (insert text)
                   (opencode-ide-review-actions-set-mode (plist-get record :path))
                   (setq buffer-read-only (equal label "Before"))
                   (unless (member (plist-get record :status) '("pending" "waiting"))
                     (setq opencode-ide-progress--preview t)
                     (opencode-ide-progress-watch-diff))
                   (set-buffer-modified-p nil)
                   (setq-local header-line-format
                               (format " %s — %s (%s)"
                                       (file-name-nondirectory (plist-get record :path)) label
                                       (if (equal label "Before") "read-only" "editable")))))
               (list left right) (list (opencode-ide-review-draft-before draft)
                                      (opencode-ide-review-draft-after draft)) '("Before" "After"))
              (when-let* ((window (cl-find-if (lambda (w) (not (window-parameter w 'window-side)))
                                            (window-list))))
                (select-window window))
              (let ((ignore-window-parameters t))
                (setq control (ediff-buffers left right)))
              (with-current-buffer tree (setq opencode-ide-files-preview--control control))
              (with-current-buffer control
                (unless (member (plist-get record :status) '("pending" "waiting"))
                  (setq opencode-ide-progress--preview t)
                  (opencode-ide-progress-watch-diff))
                (setq-local opencode-ide-files-preview--path (plist-get record :path))
                ;; These are disposable snapshots, never entries in active-diffs.
                (opencode-ide-review-display-attach control)
                (opencode-ide-review-actions-attach control draft)
                (setq-local ediff-keep-variants t)
                (add-hook 'ediff-after-quit-hook-internal
                          (lambda ()
                            (dolist (buffer (list left right))
                              (when (buffer-live-p buffer)
                                (with-current-buffer buffer (set-buffer-modified-p nil))
                                (kill-buffer buffer)))
                            (when (buffer-live-p tree)
                              (with-current-buffer tree
                                (when (eq opencode-ide-files-preview--control control)
                                  (setq opencode-ide-files-preview--control nil))
                                (unless opencode-ide-files-preview--switching
                                  (opencode-ide-files-close))))) nil t))
              (dolist (entry side-windows)
                (when (buffer-live-p (car entry))
                  (let ((w (display-buffer-in-side-window (car entry) (nth 2 entry))))
                    (set-window-dedicated-p w (nth 1 entry)))))
              (opencode-ide-files-show tree)
              (with-current-buffer tree (opencode-ide-files-render)))
          (error
           (when (buffer-live-p control)
             (with-current-buffer tree (opencode-ide-files-preview--stop)))
           (dolist (buffer (list left right))
             (when (buffer-live-p buffer) (kill-buffer buffer)))
           (opencode-ide-files-preview--unavailable record failure)))
      (when-let* ((window (get-buffer-window tree))) (select-window window))))))

(defun opencode-ide-files-preview--patch-text (patch)
  "Extract both complete texts from a full-context unified PATCH.
Reject partial patches instead of presenting incomplete files as snapshots."
  (let (before after started previous)
    (dolist (line (split-string patch "\n"))
      (cond
       ((string-prefix-p "@@ " line)
        (when (or started (not (string-match-p "^@@ -[01]\\(?:,\\| \\)" line))
                  (not (string-match-p " [+][01]\\(?:,\\| \\)" line)))
          (error "Full-file preview unavailable"))
        (setq started t))
       ((and started (string-prefix-p "\\ No newline" line))
        (when (memq previous '(?\s ?-)) (setcar before (string-remove-suffix "\n" (car before))))
        (when (memq previous '(?\s ?+)) (setcar after (string-remove-suffix "\n" (car after)))))
       ((and started (> (length line) 0))
        (setq previous (aref line 0))
        (when (memq previous '(?\s ?-)) (push (concat (substring line 1) "\n") before))
        (when (memq previous '(?\s ?+)) (push (concat (substring line 1) "\n") after)))))
    (unless started (error "No text comparison available"))
    (list (apply #'concat (nreverse before)) (apply #'concat (nreverse after)))))

(defun opencode-ide-files-preview--run (tree generation record)
  "Resolve RECORD for TREE's cursor GENERATION without altering review state."
  (when (and (opencode-ide-files-preview--current-p tree generation)
             (or (not (opencode-ide-progress-hidden-p))
                 (member (plist-get record :status) '("pending" "waiting"))))
    (with-current-buffer tree
      (setq opencode-ide-files-preview--timer nil)
      (setq opencode-ide-files-preview--error nil)
      (condition-case failure
          (if-let* ((key (opencode-ide-files-preview--live-review record)))
              (progn
                (opencode-ide-files-preview--stop)
                (save-selected-window (opencode-ide-v2-show-review key))
                (select-window (opencode-ide-files-show tree))
                (opencode-ide-files-render))
            (let* ((session opencode-ide--session)
                   (review (and (boundp 'opencode-ide-v2--reviews)
                                (gethash (plist-get record :review) opencode-ide-v2--reviews)))
                   (result (plist-get review :result))
                   (item (and (eq session (plist-get review :session))
                              (member (alist-get 'status result) '("pending" "accepted"))
                              (plist-get review :item)))
                   (snapshot (opencode-ide-files-preview--snapshot session record))
                   (before (or (plist-get snapshot :before) (alist-get 'before item)))
                   (after (or (plist-get snapshot :after)
                              (if (and (equal (alist-get 'status result) "accepted")
                                   (stringp (alist-get 'content result)))
                                  (alist-get 'content result) (alist-get 'after item)))))
              (if (and (stringp before) (stringp after))
                  (opencode-ide-files-preview--show tree generation record before after)
                (setq opencode-ide-files-preview--request
                      (opencode-ide-client-get-diff
                       session (plist-get record :conversation)
                       (lambda (files failure)
                         (when (opencode-ide-files-preview--current-p tree generation)
                           (condition-case err
                               (progn
                                 (when failure (error "%s" (opencode-ide-error-text failure)))
                                 (let* ((file (cl-find-if
                                               (lambda (file)
                                                 (and (stringp (plist-get file :file))
                                                      (member (expand-file-name (plist-get file :file)
                                                                                (plist-get record :directory))
                                                              (list (plist-get record :path) (plist-get record :old-path))))) files))
                                        (texts (if (and (stringp (plist-get file :before))
                                                        (stringp (plist-get file :after)))
                                                   (list (plist-get file :before) (plist-get file :after))
                                                 (opencode-ide-files-preview--patch-text (or (plist-get file :patch) "")))))
                                   (opencode-ide-files-preview--show tree generation record (car texts) (cadr texts))))
                             (error (with-current-buffer tree
                                      (opencode-ide-files-preview--unavailable record err))))))
                       :context 1000000)))))
        (error (opencode-ide-files-preview--unavailable record failure))))))

(defun opencode-ide-files-preview-at-point ()
  "Follow the file row under the keyboard cursor, retaining tree focus."
  (when (eq (window-buffer (selected-window)) (current-buffer))
    (let* ((row (get-text-property (line-beginning-position) 'opencode-files-record))
           (identity (and row (list (plist-get row :conversation) (plist-get row :path))))
           (_ (unless (equal identity opencode-ide-files-preview--explicit)
                (setq opencode-ide-files-preview--explicit nil)))
           (record (and (or opencode-ide-files-follow-cursor opencode-ide-files-preview--explicit)
                        (not (get-text-property (line-beginning-position) 'opencode-files-directory)) row))
           (selection (and record (list (plist-get record :conversation) (plist-get record :path)
                                        (plist-get record :review) (plist-get record :status) (plist-get record :tool)
                                        (plist-get (opencode-ide-files-preview--snapshot opencode-ide--session record)
                                                   :revision)))))
      (unless (equal selection opencode-ide-files-preview--selection)
        (setq opencode-ide-files-preview--selection selection)
        (setq opencode-ide-files-preview--error nil)
        (when (timerp opencode-ide-files-preview--timer) (cancel-timer opencode-ide-files-preview--timer))
        (cl-incf opencode-ide-files-preview--generation)
        (when opencode-ide-files-preview--request
          (opencode-ide-protocol-cancel-request opencode-ide-files-preview--request)
          (setq opencode-ide-files-preview--request nil))
        (when record
          (setq opencode-ide-files-preview--timer
                (run-with-idle-timer 0.1 nil #'opencode-ide-files-preview--run (current-buffer)
                                     opencode-ide-files-preview--generation record)))))))

(defun opencode-ide-files-preview-select ()
  "Open the selected file's comparison now without visiting its source.
Explicit selection works even when automatic cursor previews are disabled."
  (interactive)
  (when-let* ((record (get-text-property (line-beginning-position) 'opencode-files-record)))
    (setq opencode-ide-files-preview--explicit
          (list (plist-get record :conversation) (plist-get record :path)))
    (when (or opencode-ide-files-preview--error
              (not (opencode-ide-files-tree-active-p record opencode-ide--session)))
      (setq opencode-ide-files-preview--selection nil))
    (opencode-ide-files-preview-at-point)
    (when (timerp opencode-ide-files-preview--timer)
      (cancel-timer opencode-ide-files-preview--timer)
      (setq opencode-ide-files-preview--timer nil)
      (opencode-ide-files-preview--run (current-buffer) opencode-ide-files-preview--generation record))))

(defun opencode-ide-files-preview-init ()
  "Follow cursor movement locally in a Changes tree."
  (add-hook 'post-command-hook #'opencode-ide-files-preview-at-point nil t)
  (add-hook 'kill-buffer-hook #'opencode-ide-files-preview-cancel nil t))

(defun opencode-ide-files-preview-progress ()
  "Apply activity visibility to already open historical comparisons.
Retain their buffers and edited drafts; never mask a pending approval Ediff."
  (maphash
   (lambda (_ tree)
     (when (buffer-live-p tree)
       (let ((control (buffer-local-value 'opencode-ide-files-preview--control tree)))
         (when (buffer-live-p control)
           (with-current-buffer control
             (when (and (opencode-ide-review-draft-p opencode-ide-review-actions--draft)
                        (opencode-ide-review-draft-historical opencode-ide-review-actions--draft))
               (dolist (view (list control ediff-buffer-A ediff-buffer-B))
                 (when (buffer-live-p view)
                   (with-current-buffer view
                     (setq opencode-ide-progress--preview t)
                     (opencode-ide-progress-watch-diff))))))))))
   opencode-ide-files--views))
(add-hook 'opencode-ide-files-mode-hook #'opencode-ide-files-preview-init)
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-files-preview-lifecycle 100)
(when (and (boundp 'opencode-ide-files--views) (hash-table-p opencode-ide-files--views))
  (maphash (lambda (_ tree)
             (when (buffer-live-p tree)
               (with-current-buffer tree (opencode-ide-files-preview-init))))
           opencode-ide-files--views))
(provide 'opencode-ide-files-preview)
;;; opencode-ide-files-preview.el ends here
