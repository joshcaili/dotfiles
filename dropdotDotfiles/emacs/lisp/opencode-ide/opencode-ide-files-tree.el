;;; opencode-ide-files-tree.el --- Project-rooted changes presentation -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'subr-x)
(require 'opencode-ide-git)
(require 'opencode-ide-core)
(require 'nerd-icons nil t)
(defvar opencode-ide-files-mode-map)
(defvar nerd-icons-font-family)
(defvar opencode-ide-files-preview--control)
(declare-function opencode-ide-files-label "opencode-ide-files")
(declare-function nerd-icons-icon-for-file "nerd-icons" (file &rest args))
(declare-function nerd-icons-faicon "nerd-icons" (name &rest args))

(defcustom opencode-ide-files-use-icons t
  "Show file and folder icons when Nerd Fonts are available."
  :type 'boolean :group 'opencode-ide)
(defcustom opencode-ide-files-compact-directories t
  "Combine directories containing only one subdirectory into a single row."
  :type 'boolean :group 'opencode-ide)

(defface opencode-ide-files-directory-face
  '((t :weight bold))
  "Directory names in the OpenCode changes tree." :group 'opencode-ide)
(defface opencode-ide-files-active-face
  '((t :weight bold :underline t))
  "File currently displayed in the comparison panes." :group 'opencode-ide)
(defface opencode-ide-files-review-face
  '((t :inherit shadow :weight bold))
  "AI changes awaiting Ediff acceptance, independently of Git status."
  :group 'opencode-ide)

(defun opencode-ide-files-tree-icons-available-p ()
  "Whether the current frame can use the installed Nerd Fonts."
  (and (display-graphic-p) (featurep 'nerd-icons)
       (find-font (font-spec :family nerd-icons-font-family))))

(defun opencode-ide-files-tree-icon (name folder folded &optional face)
  "Return a displayable icon for NAME, a FOLDER if non-nil, possibly FOLDED.
Folder glyphs are chosen directly, without inspecting the filesystem."
  (or (when (and opencode-ide-files-use-icons (opencode-ide-files-tree-icons-available-p))
        (let ((icon (if folder
                        (nerd-icons-faicon (if folded "nf-fa-folder" "nf-fa-folder_open")
                                           :face 'opencode-ide-files-directory-face)
                      (nerd-icons-icon-for-file name))))
          (when (and (stringp icon) (cl-every #'char-displayable-p (string-to-list icon)))
            (concat (if face (propertize icon 'face face) icon) " "))))
      (if folder "" (propertize "· " 'face (or face 'shadow)))))

(defun opencode-ide-files-tree-chain (node)
  "Return NODE's compact directory chain, never combining project roots."
  (let ((chain (list node)) children)
    (when (and opencode-ide-files-compact-directories
               (plist-get node :directory) (plist-get node :name))
      (while (and (= 1 (length (setq children (opencode-ide-files-tree-children node))))
                  (plist-get (car children) :directory))
        (setq node (car children))
        (push node chain)))
    (nreverse chain)))

(defun opencode-ide-files-tree-active-p (record instance)
  "Whether RECORD's comparison in INSTANCE currently has both panes visible."
  (let ((path (plist-get record :path)) found)
    (cl-labels ((visible (control)
                 (and (buffer-live-p control)
                      (with-current-buffer control
                        (and (boundp 'ediff-buffer-A) (boundp 'ediff-buffer-B)
                             (buffer-live-p ediff-buffer-A) (buffer-live-p ediff-buffer-B)
                             (get-buffer-window ediff-buffer-A t)
                             (get-buffer-window ediff-buffer-B t))))))
      (when-let* ((diffs (opencode-ide-mcp-session-active-diffs instance)))
        (maphash (lambda (_ info)
                   (when (and (member path (list (alist-get 'old-file-path info)
                                                (alist-get 'new-file-path info)))
                              (visible (alist-get 'control-buffer info)))
                     (setq found t))) diffs))
      (or found
          (and (boundp 'opencode-ide-files-preview--control)
               (visible opencode-ide-files-preview--control)
               (equal path (buffer-local-value 'opencode-ide-files-preview--path
                                               opencode-ide-files-preview--control)))))))

(defun opencode-ide-files-tree-node (name path directory)
  "Make a tree node for NAME at PATH, optionally a DIRECTORY."
  (list :name name :path path :directory directory :count 0
        :children (make-hash-table :test 'equal) :records nil :face nil :change-kind nil))

(defun opencode-ide-files-tree-build (records project)
  "Build project-rooted directories from RECORDS without filesystem access.
Merge identical paths across conversations.  External paths get their own root."
  (let ((roots (make-hash-table :test 'equal))
        (project (file-name-as-directory (expand-file-name project))))
    (puthash project (opencode-ide-files-tree-node nil project t) roots)
    (dolist (record records)
      (let* ((path (plist-get record :path))
             (directory (file-name-as-directory (expand-file-name (plist-get record :directory))))
             (relative (file-relative-name path project)))
        (if (or (file-name-absolute-p relative) (string-prefix-p "../" relative))
            (setq relative (file-relative-name path directory))
          (setq directory project))
        (when (or (file-name-absolute-p relative) (string-prefix-p "../" relative))
          (setq directory (file-name-directory path) relative (file-name-nondirectory path)))
        (let ((node (or (gethash directory roots)
                        (puthash directory (opencode-ide-files-tree-node nil directory t) roots)))
              (parts (split-string relative "/" t)) (prefix directory))
          (while parts
            (let* ((name (pop parts)) (folder (and parts t)) (key (cons name folder))
                   (children (plist-get node :children)))
              (setq prefix (expand-file-name name prefix))
              (when folder (setq prefix (file-name-as-directory prefix)))
              (setq node (or (gethash key children)
                             (puthash key (opencode-ide-files-tree-node name prefix folder) children)))))
          (push record (plist-get node :records)))))
    (cl-labels ((count-files (node)
                 (setf (plist-get node :count)
                       (if (plist-get node :directory)
                           (let ((total 0))
                             (maphash (lambda (_ child) (cl-incf total (count-files child)))
                                      (plist-get node :children)) total)
                         1))))
      (maphash (lambda (_ node) (count-files node)) roots))
    (opencode-ide-files-tree-children (list :children roots))))

(defun opencode-ide-files-tree-children (node)
  "Return NODE's children with folders first, then names in stable order."
  (let (children)
    (maphash (lambda (_ child) (push child children)) (plist-get node :children))
    (sort children
          (lambda (a b)
            (if (eq (plist-get a :directory) (plist-get b :directory))
                (string< (plist-get a :path) (plist-get b :path))
              (plist-get a :directory))))))

(defun opencode-ide-files-tree-name (name)
  "Make NAME safe for a single tree row."
  (replace-regexp-in-string "[\n\r\t]"
                            (lambda (s) (if (equal s "\t") "⇥" "↵")) name t t))

(defun opencode-ide-files-tree-record (records instance)
  "Choose a file action from RECORDS, preferring an active Ediff in INSTANCE."
  (or (cl-find-if (lambda (record)
                    (let* ((diffs (opencode-ide-mcp-session-active-diffs instance))
                           (info (and diffs (gethash (plist-get record :review) diffs))))
                      (buffer-live-p (alist-get 'control-buffer info)))) records)
      (cl-find (opencode-ide-mcp-session-v2-id instance) records
               :key (lambda (r) (plist-get r :conversation)) :test #'equal)
      (car records)))

(defun opencode-ide-files-tree-decorate (node instance git errors)
  "Color NODE and descendants using cached Git and proposal states only."
  (if (plist-get node :directory)
      (let (kinds)
        (maphash (lambda (_ child)
                   (opencode-ide-files-tree-decorate child instance git errors)
                   (when-let* ((kind (plist-get child :change-kind)))
                     (cl-pushnew kind kinds))) (plist-get node :children))
        (let ((kind (cond ((memq 'conflict kinds) 'conflict)
                          ((cdr kinds) 'modified) (t (car kinds)))))
          (setf (plist-get node :change-kind) kind
                (plist-get node :face)
                (pcase kind
                  ('added 'opencode-ide-git-added-face)
                  ('deleted 'opencode-ide-git-deleted-face)
                  ('modified 'opencode-ide-git-modified-face)
                  ('conflict 'opencode-ide-git-conflict-face)))))
    (let* ((records (plist-get node :records))
           (pending (cl-find-if (lambda (r) (member (plist-get r :status) '("proposed" "waiting"))) records))
           (record (or pending (opencode-ide-files-tree-record records instance)))
           (entry (unless (gethash (plist-get record :directory) errors)
                    (opencode-ide-git-cached-entry (plist-get node :path) git)))
           (face (cond
                  ((and entry (not pending)) (opencode-ide-git-face entry))
                  ((member (plist-get record :status) '("conflicting" "failed")) 'opencode-ide-git-conflict-face)
                  ((member (plist-get record :status) '("proposed" "waiting" "accepted" "running" "applied" "recorded"))
                   (pcase (plist-get record :kind)
                     ((or "add" "added") 'opencode-ide-git-added-face)
                     ((or "delete" "deleted") 'opencode-ide-git-deleted-face)
                     (_ 'opencode-ide-git-modified-face)))
                  (t 'default))))
      (setf (plist-get node :face) face
            (plist-get node :change-kind)
            (pcase face
              ((or 'opencode-ide-git-added-face 'opencode-ide-git-untracked-face) 'added)
              ('opencode-ide-git-deleted-face 'deleted)
              ((or 'opencode-ide-git-modified-face 'opencode-ide-git-renamed-face) 'modified)
              ('opencode-ide-git-conflict-face 'conflict))))))

(defun opencode-ide-files-tree-insert (node root depth instance folds git errors &optional parent)
  "Insert NODE below ROOT at DEPTH using cached presentation state only."
  (let* ((chain (opencode-ide-files-tree-chain node))
         (tail (car (last chain)))
         (folder (plist-get node :directory)) (path (plist-get node :path))
         (face (or (plist-get node :face) 'default))
         (key (list (if folder 'directory 'file) root path))
         (keys (mapcar (lambda (part) (list (if folder 'directory 'file) root (plist-get part :path))) chain))
         (folded (cl-some (lambda (alias) (gethash alias folds)) keys))
         (records (plist-get node :records))
         (record (and records (opencode-ide-files-tree-record records instance)))
         (pending-review (and (not folder)
                              (cl-some (lambda (r)
                                         (member (plist-get r :status) '("proposed" "waiting")))
                                       records)))
         (entry (and record (opencode-ide-git-cached-entry path git)))
         (git-error (and record (gethash (plist-get record :directory) errors)))
         (detail (when record
                   (concat path "\n"
                           (if git-error (concat "Git: " git-error) (opencode-ide-git-label entry))
                           (mapconcat (lambda (r)
                                        (concat "\nOpenCode " (opencode-ide-files-label r)
                                                " · " (plist-get r :conversation)
                                                (when (plist-get r :old-path)
                                                  (concat "\nRenamed from " (plist-get r :old-path))))) records ""))))
         (name (opencode-ide-files-tree-name
                (if (plist-get node :name)
                    (mapconcat (lambda (part) (plist-get part :name)) chain "/")
                    (let ((base (file-name-nondirectory (directory-file-name path))))
                      (if (string-empty-p base) path base)))))
         (start (point)))
    (insert (propertize (format "%-2s " (if git-error "" (opencode-ide-git-badge entry)))
                        'face (opencode-ide-git-face entry))
            (propertize (if pending-review "⊡ " "  ")
                        'face 'opencode-ide-files-review-face)
            (make-string (* 2 depth) ?\s))
    (if folder
        (progn
          (insert (propertize (if folded "▸ " "▾ ") 'face 'shadow)
                  (opencode-ide-files-tree-icon name t folded (list 'opencode-ide-files-directory-face face))
                  (propertize (concat name "/") 'face (list 'opencode-ide-files-directory-face face)))
          (when folded
            (insert (propertize (format "  (%d)" (plist-get node :count)) 'face 'shadow))))
      (insert "  " (opencode-ide-files-tree-icon name nil nil face)
              (propertize name 'face (if (opencode-ide-files-tree-active-p record instance)
                                        (list 'opencode-ide-files-active-face face) face))))
    (insert "\n")
    (add-text-properties start (point)
                         (list 'opencode-files-key key 'opencode-files-keys keys
                               'opencode-files-parent-key parent 'opencode-files-folded folded
                               'opencode-files-directory folder
                               'opencode-files-record record 'opencode-files-records records
                               'opencode-files-detail detail 'help-echo (or detail path)
                               'mouse-face 'highlight 'keymap opencode-ide-files-mode-map))
    (when pending-review
      (put-text-property (+ start 3) (+ start 4) 'help-echo
                         "Local agent: AI changes awaiting Ediff acceptance."))
    (when (and folder (not folded))
      (dolist (child (opencode-ide-files-tree-children tail))
        (opencode-ide-files-tree-insert child root (1+ depth) instance folds git errors key)))))

(provide 'opencode-ide-files-tree)
;;; opencode-ide-files-tree.el ends here
