;;; opencode-ide-git.el --- Asynchronous Git decorations -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'subr-x)
(require 'opencode-ide-diff-colors)

(defgroup opencode-ide-git nil
  "Git decorations in the OpenCode changes tree."
  :group 'opencode-ide)

;; Status still comes from Git; its palette is shared with OpenCode diffs.
(defface opencode-ide-git-added-face
  '((t :inherit opencode-ide-change-added-face))
  "Added files in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-untracked-face
  '((t :inherit opencode-ide-change-added-face))
  "Untracked files in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-renamed-face
  '((t :inherit opencode-ide-change-modified-face))
  "Renamed files in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-modified-face
  '((t :inherit opencode-ide-change-modified-face))
  "Modified files in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-deleted-face
  '((t :inherit opencode-ide-change-deleted-face))
  "Deleted files in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-conflict-face
  '((t :inherit opencode-ide-change-deleted-face :weight bold))
  "Files with Git conflicts in the changes tree." :group 'opencode-ide-git)
(defface opencode-ide-git-ignored-face
  '((((class color) (min-colors 88) (background light)) :foreground "#8e8e90")
    (((class color) (min-colors 88)) :foreground "#8c8c8c")
    (t :inherit shadow))
  "Ignored files in the changes tree." :group 'opencode-ide-git)

(defun opencode-ide-git-parse (text root)
  "Parse NUL-delimited porcelain v1 TEXT under ROOT into absolute path records."
  (let ((parts (split-string text "\0" t)) (table (make-hash-table :test 'equal)))
    (while parts
      (let ((entry (pop parts)))
        (when (>= (length entry) 4)
          (let* ((index (substring entry 0 1)) (worktree (substring entry 1 2))
                 (path (expand-file-name (substring entry 3) root))
                 (original (when (string-match-p "[RC]" (concat index worktree)) (pop parts)))
                 (value (list :index index :worktree worktree :original original)))
            (puthash path value table)
            (when original (puthash (expand-file-name original root) value table)))))) table))

(defun opencode-ide-git-refresh (directory callback)
  "Read Git status for DIRECTORY asynchronously, then call CALLBACK(TABLE ERROR).
Return a cancellation function.  Never modify a repository or visit files."
  (let (process cancelled finished)
    (cl-labels
        ((finish (table error)
           (unless (or cancelled finished) (setq finished t) (funcall callback table error)))
         (run (args done)
           (let ((default-directory directory) (output (generate-new-buffer " *opencode git*")))
             (condition-case err
                 (setq process
                       (make-process :name "opencode-git" :buffer output :noquery t :connection-type 'pipe
                         :coding 'utf-8-unix :command (cons "git" args)
                         :sentinel
                         (lambda (p _event)
                           (when (memq (process-status p) '(exit signal))
                             (let ((text (when (buffer-live-p output)
                                           (with-current-buffer output (buffer-string)))))
                               (when (buffer-live-p output) (kill-buffer output))
                               (unless cancelled (funcall done (process-exit-status p) text)))))))
               (error (kill-buffer output) (finish nil (error-message-string err)))))))
      (if (or (file-remote-p directory) (not (file-directory-p directory)) (not (executable-find "git")))
          (finish nil "Git status unavailable")
        (run '("rev-parse" "--show-toplevel")
             (lambda (code text)
               (if (/= code 0) (finish nil "Not a Git working tree")
                 (let ((root (string-remove-suffix "\n" text)))
                   (run '("--no-optional-locks" "status" "--porcelain=v1" "-z" "--untracked-files=all" "--ignored=matching")
                        (lambda (status body)
                          (if (= status 0)
                              (let ((table (opencode-ide-git-parse body root)) aliases)
                                ;; Git canonicalizes macOS /tmp and symlinked
                                ;; worktree roots; buffers may use the alias.
                                (maphash (lambda (path value)
                                           (push (cons (expand-file-name (file-relative-name path (file-truename directory)) directory) value) aliases)) table)
                                (dolist (entry aliases) (puthash (car entry) (cdr entry) table))
                                (finish table nil))
                            (finish nil "Git status failed")))))))))
      (lambda ()
        (setq cancelled t)
        (when (process-live-p process)
          (let ((buffer (process-buffer process)))
            (delete-process process)
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

(defun opencode-ide-git-label (entry)
  "Format ENTRY with explicit index and working-tree distinctions."
  (if (null entry) "Git clean"
    (let ((index (plist-get entry :index)) (worktree (plist-get entry :worktree)))
      (cond ((equal index "?") "Git ??") ((equal index "!") "Git ignored")
            (t (format "Git %s%s" (if (equal index " ") "" (concat "index:" index))
                       (if (equal worktree " ") "" (concat (unless (equal index " ") " ") "work:" worktree))))))))

(defun opencode-ide-git-badge (entry)
  "Return a compact source-control badge for cached ENTRY.
Two columns retain the distinction between staged and unstaged changes."
  (if (null entry) ""
    (let ((index (plist-get entry :index)) (worktree (plist-get entry :worktree)))
      (cond ((equal index "?") "U") ((equal index "!") "I")
            ((string-match-p "U" (concat index worktree)) "!")
            (t (string-trim (concat index worktree)))))))

(defun opencode-ide-git-cached-entry (path table)
  "Look up PATH in TABLE without filesystem access, including ignored parents."
  (or (gethash path table)
      (let ((directory (file-name-directory path)) found)
        (while (and directory (not found))
          (let ((entry (gethash directory table)))
            (when (equal (plist-get entry :index) "!") (setq found entry)))
          (let ((parent (file-name-directory (directory-file-name directory))))
            (setq directory (unless (equal parent directory) parent)))) found)))

(defun opencode-ide-git-entry (path table)
  "Find PATH in TABLE, including Git's collapsed ignored-directory entries."
  (unless (file-remote-p path)
   (or (gethash path table) (gethash (file-truename path) table)
      (let ((directory (file-name-directory path)) found)
        (while (and directory (not found))
          (let ((entry (or (gethash directory table) (gethash (file-truename directory) table))))
            (when (equal (plist-get entry :index) "!") (setq found entry)))
          (let ((parent (file-name-directory (directory-file-name directory))))
            (setq directory (unless (equal parent directory) parent)))) found))))

(defun opencode-ide-git-face (entry)
  "Return the shared OpenCode decoration face for Git ENTRY."
  (let ((status (concat (plist-get entry :index) (plist-get entry :worktree))))
    (cond ((or (string-match-p "U" status) (member status '("AA" "DD")))
           'opencode-ide-git-conflict-face)
          ((string-match-p "D" status) 'opencode-ide-git-deleted-face)
          ((string-match-p "[MT]" status) 'opencode-ide-git-modified-face)
          ((string-match-p "R" status) 'opencode-ide-git-renamed-face)
          ((string-match-p "[AC]" status) 'opencode-ide-git-added-face)
          ((string-match-p "?" status) 'opencode-ide-git-untracked-face)
          ((string-match-p "!" status) 'opencode-ide-git-ignored-face)
          (t 'shadow))))
(provide 'opencode-ide-git)
;;; opencode-ide-git.el ends here
