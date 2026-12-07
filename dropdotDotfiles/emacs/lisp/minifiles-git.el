;;; minifiles-git.el --- Cached asynchronous MiniFiles Git status -*- lexical-binding: t; -*-

;;; Commentary:
;; Inspired by malewicz1337/oil-git.nvim: asynchronous snapshots, debounced
;; invalidation, indexed directory summaries, and unchanged-overlay reuse.
;; Git never runs from a row lookup.  Only displayed views subscribe to work.

;;; Code:
(require 'cl-lib)
(require 'subr-x)

(defvar minifiles--session)
(declare-function minifiles--line "minifiles" ())
(declare-function minifiles--session-baseline "minifiles" (session))
(declare-function minifiles--session-closing "minifiles" (session))
(declare-function minifiles--entry-path "minifiles" (entry))
(declare-function minifiles--entry-kind "minifiles" (entry))

(defgroup minifiles-git nil "Git decorations for MiniFiles." :group 'minifiles)

(defun minifiles-git--set-enabled (symbol value)
  "Set SYMBOL to VALUE and update existing directory views."
  (set-default symbol value)
  (when (fboundp 'minifiles-git--visible)
    (dolist (buffer (buffer-list))
      (with-current-buffer buffer
        (when (derived-mode-p 'minifiles-mode)
          (if value (minifiles-git--visible) (minifiles-git--detach)))))))

(defcustom minifiles-git-enabled t "Show Git badges and filename colors."
  :type 'boolean :set #'minifiles-git--set-enabled)
(defcustom minifiles-git-debounce 0.05 "Seconds used to coalesce Git refreshes."
  :type 'number)
(defcustom minifiles-git-cache-ttl 0.5 "Seconds a snapshot stays fresh on view entry."
  :type 'number)
(defcustom minifiles-git-symbols
  '((added . "+") (modified-staged . "~") (modified-unstaged . "~")
    (renamed . "->") (deleted . "D") (copied . "C") (conflict . "!")
    (untracked . "?") (directory . "*"))
  "Display-only Git badges.  Directory conflicts use the conflict badge."
  :type '(alist :key-type symbol :value-type string))

(defface minifiles-git-added '((t :inherit success)) "Added names." :group 'minifiles-git)
(defface minifiles-git-modified-staged '((t :inherit warning))
  "Names with staged modifications." :group 'minifiles-git)
(defface minifiles-git-modified-unstaged
  '((((class color) (background light)) :foreground "#956000")
    (((class color)) :foreground "#e5c890") (t :inherit warning))
  "Names with unstaged modifications." :group 'minifiles-git)
(defface minifiles-git-deleted '((t :inherit error)) "Deleted names." :group 'minifiles-git)
(defface minifiles-git-renamed '((t :inherit font-lock-constant-face))
  "Renamed names." :group 'minifiles-git)
(defface minifiles-git-copied '((t :inherit minifiles-git-renamed))
  "Copied names." :group 'minifiles-git)
(defface minifiles-git-conflict '((t :inherit error :weight bold))
  "Conflicted names." :group 'minifiles-git)
(defface minifiles-git-untracked '((t :inherit font-lock-type-face))
  "Untracked names." :group 'minifiles-git)

(cl-defstruct (minifiles-git--repo (:constructor minifiles-git--repo-create))
  root buffers process timer parser parse-timer (generation 0) dirty
  (timestamp 0) (revision 0) files directories)
(cl-defstruct (minifiles-git--discovery (:constructor minifiles-git--discovery-create))
  directory buffers process done root (timestamp 0))
(cl-defstruct (minifiles-git--parser (:constructor minifiles-git--parser-create))
  buffer (position 1) rename files directories)

(defvar minifiles-git--repos (make-hash-table :test 'equal))
(defvar minifiles-git--discoveries (make-hash-table :test 'equal))
(defvar minifiles-git--buffers nil)
(defvar minifiles-git--focus-timer nil)
(defvar minifiles-git--emacs-focused
  (cl-some (lambda (frame) (eq (frame-focus-state frame) t)) (frame-list)))
(defvar minifiles-git--work-budget 0.008)
(defvar-local minifiles-git--directory nil)
(defvar-local minifiles-git--canonical-directory nil)
(defvar-local minifiles-git--root-alias nil)
(defvar-local minifiles-git--discovery nil)
(defvar-local minifiles-git--repo nil)
(defvar-local minifiles-git--overlays nil)
(defvar-local minifiles-git--paint-timer nil)
(defvar-local minifiles-git--paint-key nil)
(defvar-local minifiles-git--was-visible nil)

(defun minifiles-git--status (xy)
  "Return (KIND XY PRIORITY) for porcelain XY, or nil for clean/ignored."
  (let* ((index (aref xy 0)) (work (aref xy 1))
         (kind (cond
                ((or (memq ?U (list index work))
                     (member xy '("AA" "DD" "AU" "UA" "DU" "UD"))) 'conflict)
                ((equal xy "??") 'untracked)
                ((equal xy "!!") nil)
                ((memq index '(?M ?T)) 'modified-staged)
                ((eq index ?A) 'added) ((eq index ?D) 'deleted)
                ((eq index ?R) 'renamed) ((eq index ?C) 'copied)
                ((memq work '(?M ?T)) 'modified-unstaged)
                ((eq work ?D) 'deleted))))
    (when kind
      (list kind xy (alist-get kind '((conflict . 8) (modified-staged . 7)
                                     (modified-unstaged . 6) (deleted . 5)
                                     (added . 4) (renamed . 3) (copied . 3)
                                     (untracked . 2)))))))

(defun minifiles-git--aggregate (table path status)
  "Propagate STATUS into PATH's parent directory summaries in TABLE."
  (let ((directory (file-name-directory path)))
    (while directory
      (let* ((key (directory-file-name directory)) (old (gethash key table)))
        (when (or (null old) (> (nth 2 status) (nth 2 old)))
          (puthash key status table)))
      (setq directory (unless (equal directory "./")
                        (file-name-directory (directory-file-name directory)))))))

(defun minifiles-git--parse-step (parser)
  "Parse a bounded batch from PARSER, returning non-nil when finished.
Only complete NUL-delimited records are consumed.  Rename/copy destinations
precede their source record in porcelain v1 -z.  No filesystem access."
  (with-current-buffer (minifiles-git--parser-buffer parser)
    (save-excursion
      (goto-char (minifiles-git--parser-position parser))
      (let ((deadline (+ (float-time) minifiles-git--work-budget)) processed)
        (while (and (< (point) (point-max))
                    (or (not processed)
                        (and (< (float-time) deadline) (not (input-pending-p)))))
          (let ((start (point)))
            (if (not (search-forward "\0" nil t))
                (goto-char (point-max))
              (let ((record (buffer-substring-no-properties start (1- (point)))))
                (if-let ((rename (minifiles-git--parser-rename parser)))
                    (progn
                      ;; The old directory loses an entry on a rename.  A copy
                      ;; leaves its source clean, so do not mark that parent.
                      (when (string-search "R" (cadr rename))
                        (minifiles-git--aggregate
                         (minifiles-git--parser-directories parser) record rename))
                      (setf (minifiles-git--parser-rename parser) nil))
                  (when (>= (length record) 4)
                    (let* ((xy (substring record 0 2)) (path (substring record 3))
                           (status (minifiles-git--status xy)))
                      (when status
                        (puthash path status (minifiles-git--parser-files parser))
                        (minifiles-git--aggregate
                         (minifiles-git--parser-directories parser) path status))
                      (when (string-match-p "[RC]" xy)
                        (setf (minifiles-git--parser-rename parser) status)))))))
            (setq processed t)))
        (setf (minifiles-git--parser-position parser) (point))
        (>= (point) (point-max))))))

(defun minifiles-git--visible-p (buffer)
  "Whether BUFFER is a live, displayed, open MiniFiles view."
  (and (buffer-live-p buffer)
       (get-buffer-window buffer 'visible)
       (with-current-buffer buffer
         (and minifiles-git-enabled minifiles--session
              (not (minifiles--session-closing minifiles--session))))))

(defun minifiles-git--repo-visible-p (repo)
  (cl-some #'minifiles-git--visible-p (minifiles-git--repo-buffers repo)))

(defun minifiles-git--kill-process (process)
  "Dispose PROCESS and both its output buffers without running its sentinel."
  (when (processp process)
    (let ((buffer (process-buffer process)) (stderr (process-get process 'minifiles-git-stderr)))
      (set-process-sentinel process #'ignore)
      (when (process-live-p process) (delete-process process))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (when (buffer-live-p stderr) (kill-buffer stderr)))))

(defun minifiles-git--run (directory arguments callback)
  "Run Git asynchronously in DIRECTORY and pass (PROCESS CODE) to CALLBACK.
The callback owns the stdout buffer; stderr is discarded on completion."
  (let ((default-directory directory)
        (output (generate-new-buffer " *minifiles git*"))
        (stderr (generate-new-buffer " *minifiles git stderr*")))
    (condition-case nil
        (let ((process
               (make-process
                :name "minifiles-git" :buffer output :stderr stderr :noquery t
                :connection-type 'pipe :coding 'utf-8-unix
                :command (cons "git" arguments)
                :sentinel (lambda (process _event)
                            (when (memq (process-status process) '(exit signal))
                              (when (buffer-live-p stderr) (kill-buffer stderr))
                              (funcall callback process (process-exit-status process)))))))
          (process-put process 'minifiles-git-stderr stderr)
          process)
      (error (kill-buffer output) (kill-buffer stderr) nil))))

(defun minifiles-git--request (repo &optional force)
  "Coalesce a snapshot request for REPO.  FORCE invalidates an in-flight one."
  (when force
    (cl-incf (minifiles-git--repo-generation repo))
    (setf (minifiles-git--repo-dirty repo) t))
  (when (and (minifiles-git--repo-visible-p repo)
             (not (or (minifiles-git--repo-process repo)
                      (minifiles-git--repo-parser repo)
                      (minifiles-git--repo-timer repo)))
             (or force (minifiles-git--repo-dirty repo)
                 (> (- (float-time) (minifiles-git--repo-timestamp repo))
                    minifiles-git-cache-ttl)))
    (setf (minifiles-git--repo-timer repo)
          (run-with-timer minifiles-git-debounce nil #'minifiles-git--start repo))))

(defun minifiles-git--finish (repo generation &optional parser)
  "Publish PARSER if GENERATION still belongs to REPO, then release output."
  (when (and (= generation (minifiles-git--repo-generation repo))
             (eq repo (gethash (minifiles-git--repo-root repo) minifiles-git--repos)))
    (setf (minifiles-git--repo-files repo) (and parser (minifiles-git--parser-files parser))
          (minifiles-git--repo-directories repo) (and parser (minifiles-git--parser-directories parser))
          (minifiles-git--repo-timestamp repo) (float-time))
    (cl-incf (minifiles-git--repo-revision repo))
    (dolist (buffer (minifiles-git--repo-buffers repo))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer (minifiles-git--queue-paint)))))
  (when (and parser (buffer-live-p (minifiles-git--parser-buffer parser)))
    (kill-buffer (minifiles-git--parser-buffer parser)))
  (setf (minifiles-git--repo-parser repo) nil
        (minifiles-git--repo-parse-timer repo) nil)
  (when (minifiles-git--repo-dirty repo) (minifiles-git--request repo)))

(defun minifiles-git--parse (repo generation)
  "Process another cooperative batch for REPO's GENERATION."
  (setf (minifiles-git--repo-parse-timer repo) nil)
  (when-let ((parser (minifiles-git--repo-parser repo)))
    (if (or (/= generation (minifiles-git--repo-generation repo))
            (not (minifiles-git--repo-visible-p repo)))
        (progn
          (setf (minifiles-git--repo-dirty repo) t)
          (minifiles-git--finish repo -1 parser))
      (if (minifiles-git--parse-step parser)
          (minifiles-git--finish repo generation parser)
        (setf (minifiles-git--repo-parse-timer repo)
              (run-with-timer 0.01 nil #'minifiles-git--parse repo generation))))))

(defun minifiles-git--start (repo)
  "Start at most one asynchronous status command for REPO."
  (setf (minifiles-git--repo-timer repo) nil)
  (when (and minifiles-git-enabled (minifiles-git--repo-visible-p repo))
    (let* ((generation (minifiles-git--repo-generation repo))
           (process
            (minifiles-git--run
             (minifiles-git--repo-root repo)
             '("--no-optional-locks" "status" "--porcelain=v1" "-z" "--untracked-files=all")
             (lambda (process code)
               (setf (minifiles-git--repo-process repo) nil)
               (if (or (/= code 0) (/= generation (minifiles-git--repo-generation repo)))
                   (progn
                     (when (buffer-live-p (process-buffer process))
                       (kill-buffer (process-buffer process)))
                     (minifiles-git--finish repo generation))
                 (setf (minifiles-git--repo-parser repo)
                       (minifiles-git--parser-create
                        :buffer (process-buffer process)
                        :files (make-hash-table :test 'equal)
                        :directories (make-hash-table :test 'equal)))
                 (minifiles-git--parse repo generation))))))
      (setf (minifiles-git--repo-dirty repo) nil
            (minifiles-git--repo-process repo) process)
      (unless process (minifiles-git--finish repo generation)))))

(defun minifiles-git--subscribe (buffer root)
  "Subscribe BUFFER to the shared snapshot for canonical ROOT."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (let ((repo (or (gethash root minifiles-git--repos)
                      (puthash root (minifiles-git--repo-create :root root :dirty t)
                               minifiles-git--repos))))
        (setq minifiles-git--repo repo)
        ;; Resolve the alias once per view, never during a row lookup.  This
        ;; covers /tmp versus /private/tmp and symlinked project directories.
        (setq minifiles-git--root-alias
              (file-name-as-directory
               (expand-file-name (file-relative-name root minifiles-git--canonical-directory)
                                 minifiles-git--directory)))
        (cl-pushnew buffer (minifiles-git--repo-buffers repo))
        (minifiles-git--queue-paint)
        (minifiles-git--request repo)))))

(defun minifiles-git--discover (&optional force)
  "Find this view's root once, sharing asynchronous directory discoveries."
  (when (and minifiles-git--canonical-directory (executable-find "git"))
    (let* ((directory minifiles-git--canonical-directory)
           (discovery (or (gethash directory minifiles-git--discoveries)
                          (puthash directory
                                   (minifiles-git--discovery-create :directory directory)
                                   minifiles-git--discoveries))))
      (setq minifiles-git--discovery discovery)
      (cl-pushnew (current-buffer) (minifiles-git--discovery-buffers discovery))
      (cond
       ((and (minifiles-git--discovery-done discovery)
             (minifiles-git--discovery-root discovery))
        (minifiles-git--subscribe (current-buffer) (minifiles-git--discovery-root discovery)))
       ((or (minifiles-git--discovery-process discovery)
            (and (not force) (minifiles-git--discovery-done discovery)
                 (< (- (float-time) (minifiles-git--discovery-timestamp discovery))
                    minifiles-git-cache-ttl))))
       (t
        (setf (minifiles-git--discovery-process discovery)
              (minifiles-git--run
               directory '("rev-parse" "--show-toplevel")
               (lambda (process code)
                 (let ((root (when (= code 0)
                               (with-current-buffer (process-buffer process)
                                 (file-name-as-directory
                                  (string-remove-suffix "\n" (buffer-string)))))))
                   (kill-buffer (process-buffer process))
                   (setf (minifiles-git--discovery-process discovery) nil
                         (minifiles-git--discovery-done discovery) t
                         (minifiles-git--discovery-root discovery) root
                         (minifiles-git--discovery-timestamp discovery) (float-time))
                   (when root
                     (dolist (buffer (minifiles-git--discovery-buffers discovery))
                       (when (and (buffer-live-p buffer)
                                  (eq discovery (buffer-local-value 'minifiles-git--discovery buffer)))
                         (minifiles-git--subscribe buffer root)))))))))))))

(defun minifiles-git--clear ()
  (mapc #'delete-overlay minifiles-git--overlays)
  (setq minifiles-git--overlays nil minifiles-git--paint-key nil))

(defun minifiles-git--detach ()
  "Unsubscribe this view and release work belonging to its last subscriber."
  (minifiles-git--clear)
  (when (timerp minifiles-git--paint-timer) (cancel-timer minifiles-git--paint-timer))
  (setq minifiles-git--paint-timer nil)
  (when-let ((discovery minifiles-git--discovery))
    (setf (minifiles-git--discovery-buffers discovery)
          (delq (current-buffer) (minifiles-git--discovery-buffers discovery)))
    (unless (minifiles-git--discovery-buffers discovery)
      (minifiles-git--kill-process (minifiles-git--discovery-process discovery))
      (remhash (minifiles-git--discovery-directory discovery) minifiles-git--discoveries)))
  (when-let ((repo minifiles-git--repo))
    (setf (minifiles-git--repo-buffers repo) (delq (current-buffer) (minifiles-git--repo-buffers repo)))
    (unless (minifiles-git--repo-buffers repo)
      (cl-incf (minifiles-git--repo-generation repo))
      (dolist (timer (list (minifiles-git--repo-timer repo) (minifiles-git--repo-parse-timer repo)))
        (when (timerp timer) (cancel-timer timer)))
      (minifiles-git--kill-process (minifiles-git--repo-process repo))
      (when-let ((parser (minifiles-git--repo-parser repo)))
        (when (buffer-live-p (minifiles-git--parser-buffer parser))
          (kill-buffer (minifiles-git--parser-buffer parser))))
      (remhash (minifiles-git--repo-root repo) minifiles-git--repos)))
  (setq minifiles-git--buffers (delq (current-buffer) minifiles-git--buffers)
        minifiles-git--directory nil minifiles-git--canonical-directory nil
        minifiles-git--root-alias nil
        minifiles-git--repo nil minifiles-git--discovery nil minifiles-git--was-visible nil)
  (when (and (null minifiles-git--buffers) (timerp minifiles-git--focus-timer))
    (cancel-timer minifiles-git--focus-timer)
    (setq minifiles-git--focus-timer nil)))

(defun minifiles-git--attach ()
  "Register a local directory view after its session and directory are set."
  (when (and minifiles-git-enabled minifiles--session (not (file-remote-p default-directory))
             (not (equal default-directory minifiles-git--directory)))
    (minifiles-git--detach)
    (setq minifiles-git--directory default-directory
          minifiles-git--canonical-directory
          (condition-case nil (file-name-as-directory (file-truename default-directory))
            (file-error nil)))
    (cl-pushnew (current-buffer) minifiles-git--buffers)
    (add-hook 'kill-buffer-hook #'minifiles-git--detach nil t)
    (add-hook 'after-change-functions #'minifiles-git--changed nil t)
    (add-hook 'window-buffer-change-functions #'minifiles-git--entered nil t)))

(defun minifiles-git--windows ()
  "Return windows and viewport geometry without forcing image redisplay."
  (mapcar (lambda (window)
            (list window (window-start window) (window-body-height window t)
                  (window-point window)))
          (get-buffer-window-list (current-buffer) nil 'visible)))

(defun minifiles-git--paint-row (repo old start end entry)
  "Return a Git overlay for ENTRY between START and END, reusing OLD."
  (let* ((path (minifiles--entry-path entry))
         (canonical-path (if (string-prefix-p minifiles-git--directory path)
                             (concat minifiles-git--canonical-directory
                                     (substring path (length minifiles-git--directory)))
                           path))
         (root (minifiles-git--repo-root repo))
         (relative (cond
                    ((string-prefix-p root canonical-path) (substring canonical-path (length root)))
                    ((and minifiles-git--root-alias (string-prefix-p minifiles-git--root-alias path))
                     (substring path (length minifiles-git--root-alias)))))
         (directory-p (eq (minifiles--entry-kind entry) 'directory))
         (table (if directory-p (minifiles-git--repo-directories repo)
                  (minifiles-git--repo-files repo)))
         (status (and relative table (gethash relative table))))
    (when (and status (< start end))
      (let* ((kind (car status)) (key (list path status directory-p minifiles-git-symbols))
             (face (intern (format "minifiles-git-%s" kind)))
             (badge (alist-get (if (and directory-p (not (eq kind 'conflict)))
                                  'directory kind) minifiles-git-symbols))
             (overlay (or old (make-overlay start end nil t nil))))
        (unless (and old (equal key (overlay-get old 'minifiles-git-key))
                     (= start (overlay-start old)) (= end (overlay-end old)))
          (move-overlay overlay start end)
          (overlay-put overlay 'minifiles-git t)
          (overlay-put overlay 'minifiles-git-key key)
          (overlay-put overlay 'priority 1)
          (overlay-put overlay 'face face)
          (overlay-put overlay 'after-string
                       (propertize (concat " " (or badge "")) 'face face))
          (overlay-put overlay 'help-echo (format "Git %s (index: %c, worktree: %c)"
                                                kind (aref (cadr status) 0) (aref (cadr status) 1))))
        overlay))))

(defun minifiles-git--paint (buffer)
  "Update only BUFFER's visible rows; never query Git or read the filesystem."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (setq minifiles-git--paint-timer nil)
      (if (not (and minifiles-git-enabled minifiles-git--repo
                    (minifiles-git--visible-p buffer)))
          (minifiles-git--clear)
        (let* ((repo minifiles-git--repo) (windows (minifiles-git--windows))
               (key (list (minifiles-git--repo-revision repo) (buffer-chars-modified-tick)
                          windows minifiles-git-symbols)))
          (unless (equal key minifiles-git--paint-key)
            (let ((old (make-hash-table :test 'eql)) (seen (make-hash-table :test 'eql)) overlays)
              (dolist (overlay minifiles-git--overlays)
                (when (overlay-buffer overlay)
                  ;; A silent listing replacement can collapse several old
                  ;; overlays onto the same position.  Release every duplicate.
                  (when-let ((duplicate (gethash (overlay-start overlay) old)))
                    (delete-overlay duplicate))
                  (puthash (overlay-start overlay) overlay old)))
              (save-excursion
                (dolist (view windows)
                  (pcase-let ((`(,window ,start ,height ,_) view))
                    (goto-char start) (beginning-of-line)
                    (let ((remaining height) (line-height (frame-char-height (window-frame window))))
                      (while (and (> remaining 0) (< (point) (point-max)))
                        (pcase-let* ((`(,id ,_name ,name-start) (minifiles--line))
                                    (entry (and id (gethash id (minifiles--session-baseline minifiles--session))))
                                    (end (line-end-position))
                                    (row-height (cl-loop for ov in (overlays-in name-start (min (point-max) (1+ end)))
                                                         when (overlay-get ov 'minifiles-row-pixels)
                                                         return (overlay-get ov 'minifiles-row-pixels))))
                          (unless (gethash name-start seen)
                            (puthash name-start t seen)
                            (when entry
                              (when-let ((overlay (minifiles-git--paint-row
                                                   repo (gethash name-start old) name-start end entry)))
                                (remhash name-start old)
                                (push overlay overlays))))
                          (cl-decf remaining (max line-height (or row-height line-height))))
                        (forward-line 1))))))
              (maphash (lambda (_ overlay) (delete-overlay overlay)) old)
              (setq minifiles-git--overlays overlays minifiles-git--paint-key key))))))))

(defun minifiles-git--queue-paint ()
  (when (and minifiles-git--repo (not minifiles-git--paint-timer)
             (minifiles-git--visible-p (current-buffer)))
    (setq minifiles-git--paint-timer
          (run-with-timer 0.01 nil #'minifiles-git--paint (current-buffer)))))

(defun minifiles-git--visible ()
  "Reconcile viewport decorations without refreshing an existing snapshot."
  (when minifiles--session
    (if (not minifiles-git-enabled) (minifiles-git--clear)
      (minifiles-git--attach)
      (if (not (minifiles-git--visible-p (current-buffer)))
          (progn (setq minifiles-git--was-visible nil) (minifiles-git--clear))
        (unless minifiles-git--was-visible
          (setq minifiles-git--was-visible t)
          (if minifiles-git--repo (minifiles-git--request minifiles-git--repo)
            (minifiles-git--discover)))
        (minifiles-git--queue-paint)))))

(defun minifiles-git--changed (&rest _)
  "Discard old viewport overlays after editing, without querying Git."
  (minifiles-git--clear)
  (minifiles-git--queue-paint))

(defun minifiles-git--entered (window)
  (when (window-live-p window)
    (with-current-buffer (window-buffer window)
      (when (derived-mode-p 'minifiles-mode)
        (minifiles-git--visible)
        (if minifiles-git--repo (minifiles-git--request minifiles-git--repo)
          (when (minifiles-git--visible-p (current-buffer)) (minifiles-git--discover)))))))

(defun minifiles-git--invalidate-directory (directory)
  "Invalidate subscribed repositories containing local DIRECTORY."
  (when (and minifiles-git-enabled directory (not (file-remote-p directory)))
    (let ((canonical (condition-case nil (file-truename directory) (file-error directory))))
      (maphash (lambda (root repo)
                 (when (or (equal canonical (directory-file-name root))
                           (string-prefix-p root canonical))
                   (minifiles-git--request repo t))) minifiles-git--repos))))

(defun minifiles-git--saved ()
  (when (and minifiles-git--buffers buffer-file-name)
    (minifiles-git--invalidate-directory (file-name-directory buffer-file-name))))

(defun minifiles-git--magit-refreshed ()
  (when minifiles-git--buffers (minifiles-git--invalidate-directory default-directory)))

(defun minifiles-git--focus-settled ()
  "Refresh on application focus return, allowing column focus events to settle."
  (setq minifiles-git--focus-timer nil)
  (let ((focused (cl-some (lambda (frame) (eq (frame-focus-state frame) t)) (frame-list))))
    (when (and focused (not minifiles-git--emacs-focused) minifiles-git-enabled)
      (maphash (lambda (_ repo)
                 (when (minifiles-git--repo-visible-p repo) (minifiles-git--request repo t)))
               minifiles-git--repos)
      (dolist (buffer minifiles-git--buffers)
        (when (minifiles-git--visible-p buffer)
          (with-current-buffer buffer
            (unless minifiles-git--repo (minifiles-git--discover t))))))
    (setq minifiles-git--emacs-focused focused)))

(defun minifiles-git--focus-changed ()
  (when (and minifiles-git-enabled minifiles-git--buffers (not minifiles-git--focus-timer))
    (setq minifiles-git--focus-timer
          (run-with-timer 0.05 nil #'minifiles-git--focus-settled))))

;;;###autoload
(defun minifiles-git-refresh ()
  "Refresh this MiniFiles view's Git badges without discarding pending edits."
  (interactive)
  (unless (and (derived-mode-p 'minifiles-mode) minifiles--session)
    (user-error "Run this command in a MiniFiles directory view"))
  (minifiles-git--attach)
  (if minifiles-git--repo (minifiles-git--request minifiles-git--repo t)
    (minifiles-git--discover t)))

(add-hook 'after-save-hook #'minifiles-git--saved)
(with-eval-after-load 'magit-mode
  (add-hook 'magit-post-refresh-hook #'minifiles-git--magit-refreshed))
(add-function :after after-focus-change-function #'minifiles-git--focus-changed)

(provide 'minifiles-git)
;;; minifiles-git.el ends here
