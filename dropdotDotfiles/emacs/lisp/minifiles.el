;;; minifiles.el --- Floating editable Miller columns -*- lexical-binding: t; -*-

;; Directory buffers are desired state, not files.  Only `minifiles-synchronize'
;; writes to disk.  IDs are concealed TEXT so Evil registers and the kill ring
;; preserve identity even when they strip text properties.  Icons are overlays.

;;; Code:
(require 'cl-lib)
(require 'subr-x)
(require 'dforderless-rename)

(declare-function bufferlo-snipe-close "bufferlo-snipe" (&optional restore-origin))
(declare-function evil-set-initial-state "evil-core" (mode state))
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function evil-ex-define-cmd "evil-ex" (cmd function))
(declare-function evil-next-line "evil-commands")
(declare-function evil-previous-line "evil-commands")
(declare-function evil-insert "evil-commands" (count &optional vcount skip-empty-lines))
(declare-function nerd-icons-icon-for-dir "nerd-icons" (dir &rest args))
(declare-function my/house-toggle-avatars "house-avatar-ui" ())
(declare-function my/house-avatar-ui--image-string "house-avatar-ui" (path))
(declare-function my/house-avatar-ui-icon-for-folder "house-avatar-ui" (folder))
(declare-function my/house-avatar-ui-icon-sidecars-for-folder "house-avatar-ui" (folder))
(declare-function my/house-avatar-ui-invalidate-icon-caches "house-avatar-ui" ())
(declare-function my/house--refresh-avatar-consumers "house-avatar-ui" (&optional dired-already-refreshed))
(defvar my/house-avatar-ui-thumbnail-size)
(defvar my/house-show-avatars)
(defvar bufferlo-bookmark-frame-save-on-delete)
(defvar tab-bar-new-tab-choice)
(defvar bufferlo-bookmark-buffers-exclude-filters)

(defgroup minifiles nil "Floating editable directory columns." :group 'files)
(require 'minifiles-git)
(defcustom minifiles-width-focus 50 "Focused column width in characters."
  :type 'integer)
(defcustom minifiles-width-nofocus 15 "Other column width in characters."
  :type 'integer)
(defcustom minifiles-width-preview 25 "Preview width in characters."
  :type 'integer)
(defcustom minifiles-preview nil "Show a preview to the right of the branch."
  :type 'boolean)

(defface minifiles-sync-create '((t :inherit success :weight bold))
  "Creation labels in synchronization reports." :group 'minifiles)
(defface minifiles-sync-trash '((t :inherit error :weight bold))
  "Trash labels in synchronization reports." :group 'minifiles)
(defface minifiles-sync-move '((t :inherit warning :weight bold))
  "Move labels in synchronization reports." :group 'minifiles)
(defface minifiles-sync-rename '((t :inherit minifiles-sync-move))
  "Rename labels in synchronization reports." :group 'minifiles)
(defface minifiles-sync-copy '((t :inherit link :underline nil :weight bold))
  "Copy labels in synchronization reports." :group 'minifiles)
(defface minifiles-sync-heading '((t :inherit font-lock-function-name-face :weight bold))
  "Directory headings in synchronization reports." :group 'minifiles)

;;; Shared Oil-style sort menu and persistent ordinary-explorer preference.

(defconst minifiles--sort-columns '(name size atime mtime ctime birthtime))

(defun minifiles--valid-sort-p (spec)
  (and (consp spec) (memq (car spec) minifiles--sort-columns)
       (memq (cdr spec) '(asc desc))))

(defun minifiles--load-sort ()
  "Read the saved sort preference, defaulting to name ascending."
  (or (condition-case nil
          (with-temp-buffer
            (insert-file-contents (expand-file-name "minifiles-sort.eld" user-emacs-directory))
            (let ((spec (read (current-buffer))))
              (and (minifiles--valid-sort-p spec) spec)))
        (error nil))
      '(name . asc)))

(defvar minifiles-sort (minifiles--load-sort)
  "Persistent sort preference for ordinary MiniFiles explorers.
A pair (COLUMN . DIRECTION); use `minifiles-change-sort' to change it.")
(defvar-local minifiles--display-sort nil
  "Sort used to render this column, which may still have pending edits.")

(defun minifiles--save-sort (spec)
  "Atomically save SPEC before applying it to open explorers."
  (let* ((file (expand-file-name "minifiles-sort.eld" user-emacs-directory))
         (temporary (make-temp-file (concat file "."))))
    (unwind-protect
        (progn
          (with-temp-file temporary (prin1 spec (current-buffer)) (insert "\n"))
          (rename-file temporary file t))
      (when (file-exists-p temporary) (delete-file temporary)))))

(defun minifiles--read-sort (spec)
  "Offer Oil's two sort menus, returning a new spec or nil on cancellation."
  (condition-case nil
      (let ((column (completing-read "Sort by: "
                                     (mapcar #'symbol-name minifiles--sort-columns)
                                     nil t nil nil (symbol-name (car spec)))))
        (unless (string-empty-p column)
          (let ((order (completing-read "Sort order: " '("ascending" "descending")
                                       nil t nil nil
                                       (if (eq (cdr spec) 'asc) "ascending" "descending"))))
            (unless (string-empty-p order)
              (cons (intern column) (if (equal order "ascending") 'asc 'desc))))))
    (quit nil)))

(defun minifiles--birthtime (path)
  "Return PATH's macOS creation time, or zero when unavailable."
  (if (eq system-type 'darwin)
      (condition-case nil
          (string-to-number (car (process-lines "stat" "-f" "%B" path)))
        (error 0))
    0))

(defun minifiles--sort-paths (paths spec &optional birthtime-function)
  "Return sorted PATHS using Oil's directories-first SPEC.
Cache attributes and sort keys once per path.  BIRTHTIME-FUNCTION allows
adapters to provide their own creation-time lookup."
  (let ((keys (make-hash-table :test 'equal))
        (directories (make-hash-table :test 'equal)))
    (dolist (path paths)
      (let ((attrs (unless (memq (car spec) '(name birthtime))
                     (ignore-errors (file-attributes path)))))
        (puthash path (file-directory-p path) directories)
        (puthash path
                 (pcase (car spec)
                   ('name (downcase (file-name-nondirectory path)))
                   ('size (if attrs (file-attribute-size attrs) 0))
                   ('atime (if attrs (file-attribute-access-time attrs) 0))
                   ('mtime (if attrs (file-attribute-modification-time attrs) 0))
                   ('ctime (if attrs (file-attribute-status-change-time attrs) 0))
                   ('birthtime (funcall (or birthtime-function #'minifiles--birthtime) path)))
                 keys)))
    (sort (copy-sequence paths)
          (lambda (left right)
            (let ((ld (gethash left directories)) (rd (gethash right directories))
                  (lk (gethash left keys)) (rk (gethash right keys)))
              (cond
               ((not (eq ld rd)) ld)
               ((equal lk rk) (string-lessp left right))
               (t (when (eq (cdr spec) 'desc) (cl-rotatef lk rk))
                  (if (stringp lk) (string-lessp lk rk) (time-less-p lk rk)))))))))

(cl-defstruct (minifiles--entry (:constructor minifiles--entry-create))
  id path kind signature)
(cl-defstruct (minifiles--operation (:constructor minifiles--operation-create))
  kind source destination entry)
(cl-defstruct (minifiles--session (:constructor minifiles--session-create))
  anchor cwd target parent frame branch focus buffers baseline preview-buffer
  preview timer failure report closing frames layout-generation height-passes
  visible-buffers timer-kind owner owner-window suspended
  column-windows spacer-windows spacer-buffer owner-geometry adapter marks
  replace-on-open)

;; Specialized views can supply session-local behavior without advising the
;; ordinary explorer globally.  Each callback receives the normal arguments.
(defun minifiles--adapter-call (session operation fallback &rest arguments)
  "Dispatch OPERATION to SESSION's adapter, or FALLBACK, with ARGUMENTS."
  (apply (or (plist-get (minifiles--session-adapter session) operation) fallback)
         arguments))

(defvar minifiles--sessions nil)
(defvar minifiles--next-id 0
  "Monotonic IDs shared across sessions so pastes can still resolve sources.")
(defvar minifiles--rendering nil)
(defvar minifiles--pending-focus nil
  "When non-nil, (SESSION . GENERATION) reclaiming focus after native switch-frame.
Sibling `make-frame-visible' calls queue switch-frame events that can arrive after
`select-frame-set-input-focus', stealing input from a leftward go-out.  Any
reclaim must first confirm Emacs itself still holds OS input focus, or it
will fight Cmd-Tab / Aerospace and hijack application switching.")
(defvar minifiles--parent-sizes (make-hash-table :test 'eq :weakness 'key)
  "Last parent dimensions, to ignore notifications caused by child layouts.")
(defvar minifiles--applied-sizes (make-hash-table :test 'eq :weakness 'key)
  "Native column geometry and font metrics most recently applied by minifiles.")
(defvar-local minifiles--session nil)
(defvar-local minifiles--owner-state nil)
(defvar-local minifiles--decorating nil)
(defvar-local minifiles--artwork-timer nil)
(defvar-local minifiles--artwork-generation 0)
(defvar-local minifiles--artwork-pending nil)
(defvar-local minifiles--artwork-loaded nil)
(defvar-local minifiles--artwork-cache nil)
(defvar minifiles--artwork-work-budget 0.008
  "Seconds spent loading artwork before returning to keyboard input.")
(defvar-local minifiles--last-point nil)
(defvar-local minifiles--preview-path nil)
(defvar-local minifiles--window-start nil)
(defvar-local minifiles--title nil)
(defvar-local minifiles--distance 0)
(defvar-local minifiles--layout-tick nil)

(defun minifiles--directory (path)
  (file-name-as-directory (expand-file-name path)))

(defun minifiles--exists-p (path)
  (or (file-exists-p path) (file-symlink-p path)))

(defun minifiles--signature (path)
  "Snapshot PATH without following symlinks or recording access time."
  (when-let ((attrs (file-attributes path 'integer)))
    (list (nth 0 attrs) (nth 1 attrs) (nth 2 attrs) (nth 3 attrs)
          (nth 5 attrs) (nth 6 attrs) (nth 7 attrs) (nth 8 attrs)
          (nth 10 attrs) (nth 11 attrs))))

(defun minifiles--kind (path)
  (cond ((file-symlink-p path) 'symlink)
        ((file-directory-p path) 'directory)
        (t 'file)))

(defun minifiles--new-session (directory &optional target)
  "Create session state without displaying windows."
  (let ((root (minifiles--directory directory)))
    (when (file-remote-p root) (user-error "Minifiles supports local paths only"))
    (unless (file-directory-p root) (user-error "Not a directory: %s" root))
    (minifiles--session-create
     :anchor root :cwd root :target (or target (selected-window))
     :parent (window-frame (or target (selected-window)))
     :branch (list root) :focus 0 :preview minifiles-preview
     :buffers (make-hash-table :test 'equal)
     :baseline (make-hash-table :test 'eql)
     :marks (make-hash-table :test 'eql))))

(defun minifiles--buffers (session)
  (let (result)
    (maphash (lambda (_ buffer) (when (buffer-live-p buffer) (push buffer result)))
             (minifiles--session-buffers session))
    (sort result (lambda (a b) (string-lessp (buffer-local-value 'default-directory a)
                                          (buffer-local-value 'default-directory b))))))

(defun minifiles--buffer (session directory)
  "Return DIRECTORY's persistent editable buffer in SESSION."
  (let* ((root (minifiles--directory directory))
         (known (gethash root (minifiles--session-buffers session))))
    (if (buffer-live-p known) known
      (let ((buffer (generate-new-buffer
                     (format "*minifiles: %s*" (abbreviate-file-name root)))))
        (condition-case err
            (with-current-buffer buffer
              (minifiles-mode)
              ;; This configuration enables visual-line-mode globally.  Its
              ;; wrapping makes narrow avatar columns look taller than the
              ;; measured rows and breaks one-entry-per-line navigation.
              (when (bound-and-true-p visual-line-mode) (visual-line-mode -1))
              (setq-local truncate-lines t word-wrap nil)
              (setq-local minifiles--session session default-directory root)
              (minifiles-git--attach)
              (minifiles--read-directory)
              (puthash root buffer (minifiles--session-buffers session))
              buffer)
          (error
           (with-current-buffer buffer (setq minifiles--session nil))
           (kill-buffer buffer)
           (signal (car err) (cdr err))))))))

(defun minifiles--junk-name-p (name)
  "Return non-nil for temporary metadata hidden from explorers.
`.DS_Store' and AppleDouble `._*' files are easy to open with go-in, after
which Desktop/Bufferlo persist them in place of the explorer.
Emacs lock files (`.#*') are dangling symlinks managed by the visiting
buffer, and auto-save files are recovery data rather than editable rows."
  (or (equal name ".DS_Store")
      (string-prefix-p "._" name)
      (string-prefix-p ".#" name)
      (auto-save-file-name-p name)))

(defun minifiles--read-directory ()
  "Read this column, assigning new identities to its entries."
  (let* ((inhibit-read-only t)
         (inhibit-modification-hooks t)
         (buffer-undo-list t)
         (baseline (minifiles--session-baseline minifiles--session))
         (files (cl-remove-if
                 (lambda (path) (minifiles--junk-name-p (file-name-nondirectory path)))
                 (directory-files default-directory t directory-files-no-dot-files-regexp)))
         (saved-line (line-number-at-pos)))
    (when (cl-some (lambda (file) (string-match-p "[\n\r]" file)) files)
      (user-error "Directory contains a newline in a filename: %s" default-directory))
    (setq files
          (if-let ((sorter (plist-get (minifiles--session-adapter minifiles--session) :sort)))
              (funcall sorter files)
            (setq minifiles--display-sort minifiles-sort)
            (minifiles--sort-paths files minifiles-sort)))
    (erase-buffer)
    (dolist (path files)
      (let* ((id (cl-incf minifiles--next-id))
             (entry (minifiles--entry-create
                     :id id :path path :kind (minifiles--kind path)
                     :signature (minifiles--signature path))))
        (puthash id entry baseline)
        (insert (format "/%d %s\n" id (file-name-nondirectory path)))))
    ;; A terminal newline creates a selectable empty row after the listing.
    ;; Evil's o still creates a new entry line when explicitly requested.
    (when (> (point-max) (point-min)) (delete-char -1))
    (goto-char (point-min))
    (forward-line (1- saved-line))
    (set-buffer-modified-p nil))
  (setq buffer-undo-list nil)
  (minifiles--decorate))

(defun minifiles--line ()
  "Return (ID NAME NAME-START) for the current line, without properties."
  (save-excursion
    (beginning-of-line)
    (let ((id nil) (start (point)) (end (line-end-position)))
      (when (looking-at "/\\([0-9]+\\) ")
        (setq id (string-to-number (match-string 1)) start (match-end 0)))
      (list id (buffer-substring-no-properties start end) start))))

(defun minifiles--name-path (name directory)
  "Validate editable NAME and resolve it relative to DIRECTORY."
  (when (or (string-empty-p name) (file-name-absolute-p name)
            (string-match-p "[\0\n\r]" name)
            (cl-some (lambda (part) (member part '("." ".." "")))
                     (split-string (directory-file-name name) "/")))
    (user-error "Invalid entry name: %S" name))
  ;; Concatenation keeps a literal leading ~ from becoming a home expansion.
  (directory-file-name (expand-file-name (concat directory name))))

(defun minifiles--find-entry (id &optional session)
  "Return the baseline entry for ID in SESSION, or any live session."
  (or (and session (gethash id (minifiles--session-baseline session)))
      (cl-loop for live in minifiles--sessions
               for entry = (gethash id (minifiles--session-baseline live))
               when entry return entry)))

(defun minifiles--scan (session)
  "Collect desired rows from every SESSION buffer, including hidden ones."
  (let ((baseline (minifiles--session-baseline session)) rows)
    (dolist (buffer (minifiles--buffers session))
      (with-current-buffer buffer
        (save-excursion
          (goto-char (point-min))
          (while (< (point) (point-max))
            (pcase-let ((`(,id ,name ,_) (minifiles--line)))
              (unless (and (not id) (string-match-p "\\`[ \t]*\\'" name))
                (let* ((original (and id (gethash id baseline)))
                       (foreign (and id (not original) (minifiles--find-entry id)))
                       (kind (cond
                              (original (minifiles--entry-kind original))
                              (foreign (minifiles--entry-kind foreign))
                              ((string-suffix-p "/" name) 'directory)
                              (t 'file))))
                  (when (and id (not original) (not foreign))
                    (user-error
                     "Stale entry ID %s in %s; re-yank the source after refreshing"
                     id default-directory))
                  (when (and original (eq kind 'file) (string-suffix-p "/" name))
                    (user-error "Cannot turn a file into a directory by renaming: %s" name))
                  ;; Foreign IDs (other explorers) become Finder-style copies:
                  ;; keep the destination name, copy from the resolved source.
                  (if foreign
                      (push (list :id nil
                                  :path (minifiles--name-path name default-directory)
                                  :kind kind
                                  :copy-from (minifiles--entry-path foreign)
                                  :entry foreign)
                            rows)
                    (push (list :id id
                                :path (minifiles--name-path name default-directory)
                                :kind kind)
                          rows)))))
            (forward-line 1)))))
    (nreverse rows)))

(defun minifiles--operations (session)
  "Collect SESSION operations using its view's baseline semantics."
  (minifiles--adapter-call session :operations #'minifiles--directory-operations session))

(defun minifiles--directory-operations (session)
  "Infer operations solely from SESSION's baseline and desired rows."
  (let ((claims (make-hash-table :test 'eql))
        (destinations (make-hash-table :test 'equal)) operations)
    (dolist (row (minifiles--scan session))
      (let ((id (plist-get row :id)) (path (plist-get row :path)))
        (when (gethash path destinations)
          (user-error "Multiple entries claim destination: %s" path))
        (puthash path t destinations)
        (cond
         ((plist-get row :copy-from)
          (push (minifiles--operation-create
                 :kind 'copy
                 :source (plist-get row :copy-from)
                 :destination path
                 :entry (plist-get row :entry))
                operations))
         (id (push row (gethash id claims)))
         (t (push (minifiles--operation-create
                   :kind 'create :destination path
                   :entry (minifiles--entry-create :path path :kind (plist-get row :kind)))
                  operations)))))
    (maphash
     (lambda (id original)
       (let* ((rows (nreverse (gethash id claims)))
              (source (minifiles--entry-path original))
              (keeper (or (cl-find source rows :test #'equal
                                   :key (lambda (row) (plist-get row :path)))
                          (car rows))))
         (if (not keeper)
             (push (minifiles--operation-create :kind 'delete :source source :entry original)
                   operations)
           (unless (equal source (plist-get keeper :path))
             (push (minifiles--operation-create
                    :kind 'move :source source :destination (plist-get keeper :path)
                    :entry original) operations))
           (dolist (row (delq keeper rows))
             (push (minifiles--operation-create
                    :kind 'copy :source source :destination (plist-get row :path)
                    :entry original) operations)))))
     (minifiles--session-baseline session))
    (minifiles--order-operations operations)))

(defun minifiles--inside-p (path directory)
  "Whether PATH is strictly below DIRECTORY.
PATH and DIRECTORY need not exist yet; comparison is textual after expansion.
Unlike `file-in-directory-p', a path is not considered inside itself."
  (let* ((directory (file-name-as-directory (expand-file-name directory)))
         (path (expand-file-name path)))
    (and (not (equal path (directory-file-name directory)))
         (not (equal (file-name-as-directory path) directory))
         (string-prefix-p directory path))))

(defun minifiles--evacuates-p (op directory)
  "Return non-nil when OP moves or copies its source out of DIRECTORY."
  (let ((src (minifiles--operation-source op))
        (dst (minifiles--operation-destination op)))
    (and src dst
         (memq (minifiles--operation-kind op) '(move copy))
         (minifiles--inside-p src directory)
         (not (minifiles--inside-p dst directory))
         (not (equal (expand-file-name dst) (expand-file-name directory)))
         (not (equal (file-name-as-directory (expand-file-name dst))
                     (file-name-as-directory (expand-file-name directory)))))))

(defun minifiles--immigrates-p (op directory)
  "Return non-nil when OP creates, moves, or copies its destination into
DIRECTORY, arriving from outside it rather than already living there.
This is `minifiles--evacuates-p' in reverse: it is what lets a rename of
DIRECTORY and a paste into DIRECTORY's still-live buffer share one sync, the
same way DIRECTORY's own contents already ride along with an OS rename."
  (let ((src (minifiles--operation-source op))
        (dst (minifiles--operation-destination op)))
    (and dst
         (memq (minifiles--operation-kind op) '(create copy move))
         (minifiles--inside-p dst directory)
         (or (not src)
             (and (not (minifiles--inside-p src directory))
                  (not (equal (expand-file-name src) (expand-file-name directory)))
                  (not (equal (file-name-as-directory (expand-file-name src))
                              (file-name-as-directory (expand-file-name directory)))))))))

(defun minifiles--operation-directory-p (op)
  "Whether OP's entry is a directory."
  (eq (minifiles--entry-kind (minifiles--operation-entry op)) 'directory))

(defun minifiles--operation-less-p (a b)
  "Deterministic tie-break between OPERATIONS absent a dependency between them.
Groups by create/copy/move/delete, then favors the deeper source so unrelated
same-kind edits still order predictably; actual evacuate/immigrate ordering
around a directory move, copy, or delete comes from `minifiles--order-operations'."
  (let ((ar (cl-position (minifiles--operation-kind a) '(create copy move delete)))
        (br (cl-position (minifiles--operation-kind b) '(create copy move delete))))
    (if (/= ar br)
        (< ar br)
      (let* ((as (minifiles--operation-source a))
             (bs (minifiles--operation-source b))
             (ad (or as (minifiles--operation-destination a)))
             (bd (or bs (minifiles--operation-destination b))))
        (if (and as bs (/= (length as) (length bs)))
            (> (length as) (length bs))
          (string-lessp ad bd))))))

(defun minifiles--order-operations (operations)
  "Order OPERATIONS respecting filesystem dependencies between them.
Anything that must leave or arrive at a directory before that directory is
itself moved, copied, or deleted runs first (see `minifiles--evacuates-p'
and `minifiles--immigrates-p'); anything nested under a freshly created,
copied, or moved directory runs after it, mirroring how nested creates
already build on each other.  Unconstrained ties fall back to
`minifiles--operation-less-p'."
  (let* ((vector (vconcat operations))
         (n (length vector))
         (dependents (make-vector n nil))
         (indegree (make-vector n 0)))
    (dotimes (i n)
      (let* ((a (aref vector i))
             (a-directory-p (minifiles--operation-directory-p a))
             (a-kind (minifiles--operation-kind a))
             (a-src (minifiles--operation-source a))
             (a-dst (minifiles--operation-destination a)))
        (dotimes (j n)
          (unless (= i j)
            (let* ((b (aref vector j))
                   (b-src (minifiles--operation-source b))
                   (b-dst (minifiles--operation-destination b)))
              (when (and a-directory-p a-src (memq a-kind '(move copy delete))
                         (or (minifiles--evacuates-p b a-src)
                             (minifiles--immigrates-p b a-src)))
                ;; B leaves or arrives at A's old location; B must run first.
                (push i (aref dependents j))
                (cl-incf (aref indegree i)))
              (when (and a-directory-p a-dst (memq a-kind '(create copy move))
                         (or (and b-src (minifiles--inside-p b-src a-dst))
                             (and b-dst (minifiles--inside-p b-dst a-dst))))
                ;; B is nested under A's new location; A must run first.
                (push j (aref dependents i))
                (cl-incf (aref indegree j))))))))
    (let ((ready (cl-loop for i below n unless (> (aref indegree i) 0) collect i))
          result)
      (while ready
        (setq ready (sort ready (lambda (i j)
                                  (minifiles--operation-less-p (aref vector i) (aref vector j)))))
        (let ((i (pop ready)))
          (push (aref vector i) result)
          (dolist (k (aref dependents i))
            (cl-decf (aref indegree k))
            (when (zerop (aref indegree k)) (push k ready)))))
      (if (= (length result) n)
          (nreverse result)
        ;; Path nesting alone cannot cycle; only mutually-inconsistent
        ;; operations reach here, and they deserve the same message the
        ;; overlap check below gives other unresolved conflicts.
        (user-error "Overlapping operations could not be ordered; synchronize in separate steps")))))

(defun minifiles--validate (operations)
  "Reject stale sources, collisions and overlapping operations before writes."
  (let ((destinations (make-hash-table :test 'equal))
        (consumed (make-hash-table :test 'equal)))
    (dolist (op operations)
      (when-let ((dest (minifiles--operation-destination op)))
        (let ((real (file-truename dest)))
          (when (gethash real destinations)
            (user-error "Destinations resolve to the same filesystem entry: %s" dest))
          (puthash real t destinations)))
      (when (memq (minifiles--operation-kind op) '(move delete))
        (let* ((source (minifiles--operation-source op))
               ;; Resolve the parent, not the final symlink itself.
               (real (concat (file-truename (file-name-directory source))
                             (file-name-nondirectory source))))
          (when (gethash real consumed)
            (user-error "Multiple operations consume the same filesystem entry: %s" source))
          (puthash real t consumed)))))
  (dolist (op operations)
    (let ((source (minifiles--operation-source op))
          (dest (minifiles--operation-destination op))
          (entry (minifiles--operation-entry op)))
      (when (and source
                 (or (not (minifiles--exists-p source))
                     (not (equal (minifiles--entry-signature entry)
                                 (minifiles--signature source)))))
        (user-error "Source changed externally; refresh before editing: %s" source))
      (when dest
        (when (minifiles--exists-p dest)
          (user-error "Destination already exists (no overwrites): %s" dest))
        (let ((parent (directory-file-name (file-name-directory dest))))
          (while (not (file-directory-p parent))
            (when (minifiles--exists-p parent)
              (user-error "Destination ancestor is not a directory: %s" parent))
            (let ((next (directory-file-name (file-name-directory parent))))
              (when (equal parent next) (user-error "Unavailable destination: %s" dest))
              (setq parent next))))
        (when (and source (eq (minifiles--entry-kind entry) 'directory)
                   (minifiles--inside-p dest source))
          (user-error "Cannot copy or move a directory inside itself: %s" source)))))
  ;; Nested creates, copies, and moves may build on each other's destination.
  ;; Other nested edits around a directory copy/move/delete's old location are
  ;; rejected, except evacuations and immigrations: a child moving or copying
  ;; out, or something new moving, copying, or being created in, before that
  ;; parent is moved, copied, or deleted.  `minifiles--order-operations'
  ;; sequences whichever of these apply so the parent's own rename or copy
  ;; still runs atomically relative to them.
  (dolist (ancestor operations)
    (let* ((kind (minifiles--operation-kind ancestor))
           (directory-p (eq (minifiles--entry-kind (minifiles--operation-entry ancestor))
                            'directory))
           (src (minifiles--operation-source ancestor))
           (dst (minifiles--operation-destination ancestor)))
      (dolist (other operations)
        (unless (eq other ancestor)
          (dolist (path (delq nil (list (minifiles--operation-source other)
                                        (minifiles--operation-destination other))))
            (when (or (and directory-p src (minifiles--inside-p path src)
                           (not (minifiles--evacuates-p other src))
                           (not (minifiles--immigrates-p other src)))
                      (and dst (minifiles--inside-p path dst)
                           (not (and directory-p (memq kind '(create copy move))))
                           (not (minifiles--evacuates-p other dst))))
              (user-error "Overlapping operations around %s; synchronize in separate steps"
                          (or src dst))))))))
  operations)

(defun minifiles--description (op)
  (let ((source (minifiles--operation-source op))
        (dest (minifiles--operation-destination op)))
    (pcase (minifiles--operation-kind op)
      ('create (format "Create  %s%s" dest
                       (if (eq (minifiles--entry-kind (minifiles--operation-entry op)) 'directory)
                           "/" "")))
      ('delete (format "Trash   %s" source))
      ('copy (format "Copy    %s → %s" source dest))
      ('move (format "%s  %s → %s"
                     (if (equal (file-name-directory source) (file-name-directory dest))
                         "Rename" "Move  ") source dest)))))

(defun minifiles--synchronization-display-settings ()
  "Keep synchronization reports free of editing gutters and word wrapping."
  ;; Global visual-line and line-number settings are intended for editing.
  ;; Word wrapping would leave unused space before long destination paths.
  (when (bound-and-true-p visual-line-mode) (visual-line-mode -1))
  (when (bound-and-true-p display-line-numbers-mode) (display-line-numbers-mode -1))
  (setq-local truncate-lines nil truncate-partial-width-windows nil word-wrap nil
              display-line-numbers nil left-margin-width 0 right-margin-width 0))

(define-derived-mode minifiles-synchronization-mode special-mode "Minifiles sync"
  "Review pending file operations with wrapping at the window edge."
  (minifiles--synchronization-display-settings)
  ;; Globalized modes run after the derived-mode body.  Apply these settings
  ;; again after their hooks, including when the mode is enabled on reload.
  (add-hook 'after-change-major-mode-hook
            #'minifiles--synchronization-display-settings t t))

(defun minifiles--confirmation-description (op directory)
  "Describe OP relative to its report heading DIRECTORY, with label faces.
Recovery journals use `minifiles--description' instead, retaining full paths."
  (let* ((kind (minifiles--operation-kind op))
         (source (minifiles--operation-source op))
         (dest (minifiles--operation-destination op))
         (label (pcase kind
                  ('create "CREATE") ('delete "TRASH") ('copy "COPY")
                  ('move (if (equal (file-name-directory source) (file-name-directory dest))
                             "RENAME" "MOVE"))))
         (face (pcase label
                 ("CREATE" 'minifiles-sync-create) ("TRASH" 'minifiles-sync-trash)
                 ("COPY" 'minifiles-sync-copy) ("RENAME" 'minifiles-sync-rename)
                 ("MOVE" 'minifiles-sync-move))))
    (concat (propertize (format "%-6s" label) 'face face) "  "
            (if source (file-relative-name source directory)
              (concat (file-relative-name dest directory)
                      (when (eq (minifiles--entry-kind (minifiles--operation-entry op))
                                'directory)
                        "/")))
            (when (and source dest)
              (concat (propertize " → " 'face 'shadow) (abbreviate-file-name dest))))))

(defun minifiles--render-confirmation (buffer operations)
  "Render grouped OPERATIONS in BUFFER without modifying their paths."
  (let ((groups (make-hash-table :test 'equal)))
    (dolist (op operations)
      (push op (gethash (file-name-directory (or (minifiles--operation-source op)
                                                (minifiles--operation-destination op))) groups)))
    (with-current-buffer buffer
      (minifiles-synchronization-mode)
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert (propertize "Minifiles synchronization" 'face 'bold) "\n\n"
                (propertize "n discards pending edits and refreshes. C-g keeps edits."
                            'face 'shadow)
                "\n\n")
        (dolist (dir (sort (hash-table-keys groups) #'string-lessp))
          (insert (propertize (abbreviate-file-name dir) 'face 'minifiles-sync-heading) "\n")
          (dolist (op (nreverse (gethash dir groups)))
            (insert (propertize (concat "  " (minifiles--confirmation-description op dir))
                                'wrap-prefix "          ")
                    "\n"))
          (insert "\n"))
        (goto-char (point-min))
        (set-buffer-modified-p nil)))))

(defun minifiles--confirm (session operations)
  "Show grouped OPERATIONS and confirm them for SESSION."
  (let ((buffer (get-buffer-create "*minifiles synchronization*")))
    (minifiles--render-confirmation buffer operations)
    (setf (minifiles--session-report session) buffer)
    (minifiles--display-report session buffer)
    (unwind-protect
        (y-or-n-p "Apply these operations? (n discards edits and refreshes) ")
      (minifiles--show session))))

(defun minifiles--display-report (session buffer)
  "Display BUFFER using SESSION's presentation."
  (minifiles--adapter-call session :report #'minifiles--directory-display-report session buffer))

(defun minifiles--directory-display-report (session buffer)
  "Show BUFFER in SESSION's own frame, preserving the original layout."
  (with-current-buffer buffer
    (setq-local minifiles--session session)
    (use-local-map (copy-keymap (current-local-map)))
    (local-set-key (kbd "q") #'minifiles--dismiss-report))  ; Emacs state only; Evil uses C-g
  (when (minifiles--session-owner session)
    (minifiles--internal-collapse session buffer)
    (select-window (minifiles--session-owner-window session)))
  (dolist (column (unless (minifiles--session-owner session)
                    (minifiles--all-frames session)))
    (minifiles--remember-view column)
    (when (and (frame-live-p column) (not (eq column (minifiles--session-frame session))))
      (make-frame-invisible column)))
  (unless (minifiles--session-owner session)
    (let ((frame (minifiles--session-frame session)))
      (if (not (frame-live-p frame)) (display-buffer buffer)
      (let* ((minifiles--rendering t)
             (parent (minifiles--session-parent session))
             (synchronization (with-current-buffer buffer
                                (derived-mode-p 'minifiles-synchronization-mode)))
             (available (max 1 (- (frame-width parent) 4))))
        (minifiles--focus-frame frame)
        (set-frame-size frame (if synchronization available (min 100 available))
                        (min 22 (- (frame-height parent) 4)))
        ;; The focused column may have been near the parent's right edge.
        ;; Move a full-width report back inside the parent before showing it.
        (when synchronization
          (modify-frame-parameters frame `((left . ,(* 2 (frame-char-width parent))))))
        (delete-other-windows)
        (set-window-buffer (selected-window) buffer)
        (set-window-point (selected-window) (with-current-buffer buffer (point-min)))
        (minifiles--focus-frame frame))))))

(defun minifiles--dismiss-report ()
  "Return from help or a recovery report to the explorer."
  (interactive)
  (let ((session minifiles--session))
    (minifiles--show session)
    (minifiles--select-focus session)))

(defun minifiles--execute-one (op)
  "Execute OP without overwriting destinations; deletion always uses trash."
  (let ((source (minifiles--operation-source op))
        (dest (minifiles--operation-destination op))
        (entry (minifiles--operation-entry op)))
    (when dest
      (when (minifiles--exists-p dest) (error "Destination appeared: %s" dest))
      (make-directory (file-name-directory dest) t))
    (pcase (minifiles--operation-kind op)
      ('create
       (if (eq (minifiles--entry-kind entry) 'directory)
           (make-directory dest)
         (write-region "" nil dest nil 'silent nil 'excl)))
      ('copy
       (pcase (minifiles--entry-kind entry)
         ('symlink (make-symbolic-link (file-symlink-p source) dest))
         ('directory (copy-directory source dest nil nil t))
         (_ (copy-file source dest nil t))))
      ('move (rename-file source dest nil))
      ('delete
       ;; House folders have explicit artwork under icons/, separate from the
       ;; directory itself.  Resolve all sidecars while the House subtree
       ;; still exists, trash them first, then trash the folder.  The shared
       ;; placeholder is excluded by the House helper.
       (let ((sidecars (and (eq (minifiles--entry-kind entry) 'directory)
                            (fboundp 'my/house-avatar-ui-icon-sidecars-for-folder)
                            (my/house-avatar-ui-icon-sidecars-for-folder source))))
         (dolist (icon sidecars) (move-file-to-trash icon))
         (when (and sidecars
                    (fboundp 'my/house-avatar-ui-invalidate-icon-caches))
           (my/house-avatar-ui-invalidate-icon-caches))
         (move-file-to-trash source))))))

(defun minifiles--apply-operations (operations)
  "Apply OPERATIONS in order via `minifiles--execute-one'.
Return completed operations newest-first.  House Obsidian sync advises this
so managed moves/deletes share one prepare/commit transaction."
  (let (completed)
    (dolist (op operations)
      (minifiles--execute-one op)
      (push op completed))
    completed))
(defun minifiles--record-failure (session operations completed err)
  "Preserve a recovery journal and desired buffer text after ERR."
  (let ((buffer (get-buffer-create "*minifiles recovery*")))
    (setf (minifiles--session-failure session) err
          (minifiles--session-report session) buffer)
    (with-current-buffer buffer
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert "Minifiles synchronization failed\n\n" (error-message-string err)
                "\n\nCompleted operations (not rolled back):\n")
        (dolist (op (reverse completed)) (insert (minifiles--description op) "\n"))
        (insert "\nRequested operations:\n")
        (dolist (op operations) (insert (minifiles--description op) "\n"))
        (insert "\nDesired directory buffers, including entry IDs:\n")
        (dolist (source (minifiles--buffers session))
          (insert "\n" (buffer-local-value 'default-directory source) "\n"
                  (with-current-buffer source (buffer-substring-no-properties (point-min) (point-max)))))
        (insert "\nEdits remain in the explorer. Obsidian preparation failures can be\n"
                "retried with = or save after opening Obsidian. For execution failures,\n"
                "inspect the filesystem, then use\n"
                "M-x minifiles-recover to refresh; this journal remains available.\n"))
      (special-mode))
    (minifiles--display-report session buffer)))

(defun minifiles--refresh (session &optional operations)
  "Refresh SESSION through its view adapter after OPERATIONS."
  (minifiles--adapter-call session :refresh #'minifiles--directory-refresh session operations))

(defun minifiles--invalidate-house-artwork ()
  "Forget cached House artwork before rereading a synchronized explorer."
  (when (fboundp 'my/house-avatar-ui-invalidate-icon-caches)
    (my/house-avatar-ui-invalidate-icon-caches)))

(defun minifiles--refresh-house-artwork ()
  "Redraw House artwork consumers after a successful MiniFiles refresh."
  (when (fboundp 'my/house--refresh-avatar-consumers)
    (my/house--refresh-avatar-consumers)))

(defun minifiles--directory-refresh (session &optional operations)
  "Reload SESSION, updating directory paths affected by OPERATIONS."
  (dolist (buffer (minifiles--buffers session))
    (minifiles-git--invalidate-directory (buffer-local-value 'default-directory buffer)))
  (let ((old (minifiles--buffers session))
        (table (make-hash-table :test 'equal)))
    (cl-labels ((remap (path)
                 (dolist (op operations)
                   (when (and (eq (minifiles--operation-kind op) 'move)
                              (eq (minifiles--entry-kind (minifiles--operation-entry op)) 'directory))
                     (let ((src (minifiles--directory (minifiles--operation-source op))))
                       (when (string-prefix-p src path)
                         (setq path (concat (minifiles--directory (minifiles--operation-destination op))
                                            (substring path (length src))))))))
                 path))
      (clrhash (minifiles--session-baseline session))
      ;; Marks identify the rendered entry objects, which are rebuilt below.
      ;; Do not carry them across a sync/refresh to unrelated new identities.
      (clrhash (minifiles--session-marks session))
      (dolist (buffer old)
        (with-current-buffer buffer
          (setq default-directory (remap default-directory))
          (if (file-directory-p default-directory)
              (progn (minifiles--read-directory) (puthash default-directory buffer table))
            (set-buffer-modified-p nil)
            (let ((minifiles--session nil)) (kill-buffer buffer)))))
      (setf (minifiles--session-buffers session) table
            (minifiles--session-branch session)
            (cl-remove-if-not #'file-directory-p
                              (mapcar #'remap (minifiles--session-branch session)))))
    (unless (minifiles--session-branch session)
      (let ((path (minifiles--session-anchor session)))
        (while (not (file-directory-p path))
          (setq path (minifiles--directory (file-name-directory (directory-file-name path)))))
        (setf (minifiles--session-branch session) (list path))))
    (setf (minifiles--session-focus session)
          (min (minifiles--session-focus session) (1- (length (minifiles--session-branch session)))))
    (minifiles--show session)))

(defun minifiles-synchronize ()
  "Synchronize this session through its view adapter."
  (interactive)
  (minifiles--adapter-call minifiles--session :synchronize
                          #'minifiles--directory-synchronize))

(defun minifiles--directory-synchronize ()
  "Confirm pending edits across all columns, apply them, and refresh."
  (interactive)
  (let* ((session (or minifiles--session (user-error "Not in minifiles")))
         (operations (minifiles--operations session)))
    ;; Older versions locked even this known pre-mutation CLI failure.  Match
    ;; the complete error, never a substring that could describe a commit.
    (when (equal (minifiles--session-failure session)
                 '(user-error "House mutation blocked: Obsidian CLI failed (1): The CLI is unable to find Obsidian. Please make sure Obsidian is running and try again."))
      (setf (minifiles--session-failure session) nil))
    (when (minifiles--session-failure session)
      (user-error "Previous synchronization failed; inspect *minifiles recovery*, then run minifiles-recover"))
    (minifiles--validate operations)
    (minifiles--invalidate-house-artwork)
    (if (or (null operations) (not (minifiles--confirm session operations)))
        (progn
          (minifiles--refresh session)
          (minifiles--refresh-house-artwork)
          t)
      ;; Recheck after the confirmation: it may have been open for minutes.
      (minifiles--validate operations)
      (let (completed)
        (condition-case err
            (progn
              (setq completed (minifiles--apply-operations operations))
              (minifiles--refresh session operations)
              (minifiles--refresh-house-artwork)
              (message "Minifiles synchronized %d operations" (length operations))
              t)
          (my/house-obsidian-sync-prepare-error
           (user-error "%s; edits retained. No file operations started. Open Obsidian, then press = or save to retry."
                       (error-message-string err)))
          (error
           (minifiles--record-failure session operations completed err)
           (user-error "Synchronization failed: %s; edits and recovery journal retained"
                       (error-message-string err))))))))
(defun minifiles-recover ()
  "Recover this session through its view adapter."
  (interactive)
  (minifiles--adapter-call minifiles--session :recover #'minifiles--directory-recover))

(defun minifiles--directory-recover ()
  "Refresh after a partial failure, keeping the recovery journal."
  (interactive)
  (unless minifiles--session (user-error "Not in minifiles"))
  (when (yes-or-no-p "Discard pending buffer edits and reload actual filesystem state? ")
    (minifiles--refresh minifiles--session)
    (setf (minifiles--session-failure minifiles--session) nil)))

(defun minifiles--icon (path directory-p)
  "Use the shared House artwork helpers only for eligible directories."
  (or (and directory-p (not (file-remote-p path))
           (bound-and-true-p my/house-show-avatars)
           (fboundp 'my/house-avatar-ui--inside-root-p)
           (my/house-avatar-ui--inside-root-p path)
           (file-directory-p path)
           (when-let ((image (my/house-avatar-ui--image-string
                             (my/house-avatar-ui-icon-for-folder path))))
             (concat image " ")))
      (when (fboundp 'nerd-icons-icon-for-file)
        (concat (if directory-p
                    (nerd-icons-icon-for-dir (file-name-nondirectory (directory-file-name path)))
                  (nerd-icons-icon-for-file (file-name-nondirectory path))) " "))
      (if directory-p "▸ " "· ")))

(defun minifiles--ensure-house-artwork ()
  "Load House artwork helpers before decorating restored columns.
Interactive `minifiles' / `minifiles-buffer-visit' already require
`house-avatar-ui'.  Desktop and Bufferlo restore create owners without that
entry point, so without this load `minifiles--avatar-p' stays nil and
House rows keep ordinary icons until a later manual reopen."
  (unless (fboundp 'my/house-avatar-ui--inside-root-p)
    (condition-case err
        (require 'house-avatar-ui nil t)
      (error (message "Minifiles: House artwork unavailable: %s"
                      (error-message-string err))))))

(defun minifiles--avatar-p (path directory-p)
  "Whether PATH is eligible for the shared House artwork."
  (and directory-p (bound-and-true-p my/house-show-avatars)
       (not (file-remote-p path))
       (fboundp 'my/house-avatar-ui--inside-root-p)
       (my/house-avatar-ui--inside-root-p path)))

(defun minifiles--cancel-artwork ()
  "Cancel deferred artwork owned by this buffer."
  (cl-incf minifiles--artwork-generation)
  (when (timerp minifiles--artwork-timer)
    (cancel-timer minifiles--artwork-timer))
  (setq minifiles--artwork-timer nil minifiles--artwork-pending nil))

(defun minifiles--clear-decoration-cache ()
  "Invalidate this picker's row artwork after an explicit filesystem refresh."
  (minifiles--cancel-artwork)
  (setq minifiles--artwork-cache nil minifiles--artwork-loaded nil))

(defun minifiles--decorate-row-callback (overlay)
  "Refresh only OVERLAY's adapter decoration after its artwork changes."
  (when-let ((decorate (plist-get (minifiles--session-adapter minifiles--session)
                                  :decorate-row)))
    (funcall decorate (overlay-start overlay) (overlay-end overlay))))

(defun minifiles--decorate-region (beg end &optional reuse)
  "Decorate complete rows from BEG to END without loading uncached artwork.
With REUSE, retain existing same-entry row overlays.  Adapters may supply
:decorate-row to add marks, prefixes and highlights to each decorated row."
  (when minifiles--session
    (let ((minifiles--decorating t) (inhibit-modification-hooks t))
      (with-silent-modifications
        (save-excursion
          (goto-char beg)
          (beginning-of-line)
          (while (< (point) end)
            (pcase-let* ((`(,id ,name ,start) (minifiles--line))
                         (entry (and id (gethash id (minifiles--session-baseline minifiles--session))))
                         (path (or (and entry (minifiles--entry-path entry))
                                   (concat default-directory name)))
                         (existing (cl-find-if
                                    (lambda (ov)
                                      (and (overlay-get ov 'minifiles-decoration)
                                           (= (overlay-start ov) start)))
                                    (overlays-in (line-beginning-position)
                                                 (min (point-max) (1+ (line-end-position)))))))
              (when id
                (add-text-properties (line-beginning-position) start
                                     '(invisible minifiles-id minifiles-prefix t rear-nonsticky t)))
              (unless (and (string-empty-p name) (not entry))
                (let ((overlay
                       (if (and reuse existing
                                (equal id (overlay-get existing 'minifiles-entry-id))
                                (equal path (overlay-get existing 'minifiles-entry-path))
                                (equal name (overlay-get existing 'minifiles-entry-name)))
                           existing
                         (when existing (delete-overlay existing))
                         (let* ((directory-p (or (string-suffix-p "/" name)
                                                 (and entry (eq (minifiles--entry-kind entry) 'directory))))
                                (avatar-p (minifiles--avatar-p path directory-p))
                                (height (and avatar-p
                                             (max 1 (or (bound-and-true-p my/house-avatar-ui-thumbnail-size) 32))))
                                (icon (let ((my/house-show-avatars nil))
                                        (minifiles--icon path directory-p)))
                                (placeholder
                                 (if (not height) icon
                                   (concat (propertize " " 'display
                                                       `(space :width 0 :height
                                                               ,(/ (float height) (max 1 (frame-char-height)))))
                                           icon)))
                                (cached (and avatar-p minifiles--artwork-cache
                                             (gethash path minifiles--artwork-cache)))
                                (ov (make-overlay start (line-end-position) nil t nil)))
                           (overlay-put ov 'minifiles-decoration t)
                           (overlay-put ov 'minifiles-entry-id id)
                           (overlay-put ov 'minifiles-entry-path path)
                           (overlay-put ov 'minifiles-entry-name name)
                           (overlay-put ov 'minifiles-mark "")
                           (overlay-put ov 'before-string (or cached placeholder))
                           (overlay-put ov 'minifiles-icon (or cached placeholder))
                           (overlay-put ov 'face (if directory-p 'font-lock-function-name-face 'default))
                           (when avatar-p
                             (overlay-put ov 'minifiles-avatar-path path)
                             (overlay-put ov 'minifiles-placeholder placeholder)
                             (overlay-put ov 'minifiles-row-pixels height)
                             (when cached
                               (overlay-put ov 'minifiles-avatar-loaded t)
                               (push ov minifiles--artwork-loaded)))
                           ov))))
                  ;; Deleting and reinserting a partial result can collapse
                  ;; old overlays onto the next row.  Keep only this row's
                  ;; live identity and move its bounds with the current text.
                  (dolist (other (overlays-in (line-beginning-position)
                                              (min (point-max) (1+ (line-end-position)))))
                    (when (and (overlay-get other 'minifiles-decoration)
                               (not (eq other overlay)))
                      (delete-overlay other)))
                  (move-overlay overlay start (line-end-position))
                  (minifiles--decorate-row-callback overlay))))
            (forward-line 1)))))))

(defun minifiles--decorate-async-row (beg end)
  "Conceal a committed row's identity, deferring offscreen decoration.
Small result sets retain eager decoration; larger views decorate their
viewport when `minifiles--visible-avatars-async' next runs."
  (with-silent-modifications
    (save-excursion
      (goto-char beg)
      (let ((start (nth 2 (minifiles--line))))
        (add-text-properties (line-beginning-position) start
                             '(invisible minifiles-id minifiles-prefix t rear-nonsticky t)))))
  (when (<= (hash-table-count (minifiles--session-baseline minifiles--session))
            (or (plist-get (minifiles--session-adapter minifiles--session)
                           :eager-avatar-limit) 75))
    (minifiles--decorate-region beg end t)))

(defun minifiles--artwork-step (buffer generation)
  "Load a short batch for BUFFER if its artwork GENERATION is current."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (when (and (= generation minifiles--artwork-generation)
                 minifiles--session (not (minifiles--session-closing minifiles--session)))
        (setq minifiles--artwork-timer nil)
        (let ((deadline (+ (float-time) minifiles--artwork-work-budget))
              (minifiles--decorating t) processed)
          (while (and minifiles--artwork-pending
                      (or (not processed)
                          (and (< (float-time) deadline) (not (input-pending-p)))))
            (let* ((overlay (pop minifiles--artwork-pending))
                   (path (overlay-get overlay 'minifiles-avatar-path)))
              (setq processed t)
              (when (and path (eq (overlay-buffer overlay) buffer)
                         (not (overlay-get overlay 'minifiles-avatar-loaded)))
                (let ((icon (or (and minifiles--artwork-cache
                                     (gethash path minifiles--artwork-cache))
                                (condition-case nil (minifiles--icon path t) (error nil)))))
                  (unless minifiles--artwork-cache
                    (setq minifiles--artwork-cache (make-hash-table :test 'equal)))
                  (when icon (puthash path icon minifiles--artwork-cache))
                  (overlay-put overlay 'minifiles-icon
                               (concat (overlay-get overlay 'minifiles-mark)
                                       (or icon (overlay-get overlay 'minifiles-placeholder))))
                  (overlay-put overlay 'before-string (overlay-get overlay 'minifiles-icon))
                  (overlay-put overlay 'minifiles-avatar-loaded t)
                  (push overlay minifiles--artwork-loaded)
                  (minifiles--decorate-row-callback overlay)))))
          (when minifiles--artwork-pending
            (setq minifiles--artwork-timer
                  (run-with-timer 0.01 nil #'minifiles--artwork-step buffer generation))))))))

(defun minifiles--visible-avatars-async ()
  "Queue only viewport artwork, plus explicitly eager small result sets."
  (when (and minifiles--session (not minifiles--rendering)
             (not minifiles--decorating))
    (let ((visible (make-hash-table :test 'eq)) rows visible-rows
          (minifiles--decorating t))
      (dolist (window (get-buffer-window-list (current-buffer) nil 'visible))
        (let ((remaining (window-body-height window t))
              (line-height (frame-char-height (window-frame window))))
          (save-excursion
            (goto-char (window-start window))
            (beginning-of-line)
            (while (and (> remaining 0) (< (point) (point-max)))
              ;; Filtering can insert rows faster than artwork is loaded.
              ;; Decorate just the viewport, including newly visible rows.
              (minifiles--decorate-region (line-beginning-position) (line-end-position) t)
              (let* ((row (cl-find-if
                           (lambda (ov) (overlay-get ov 'minifiles-decoration))
                           (overlays-in (line-beginning-position)
                                        (min (point-max) (1+ (line-end-position))))))
                     (height (and row (overlay-get row 'minifiles-row-pixels))))
                (when (and row (overlay-get row 'minifiles-avatar-path))
                  (unless (gethash row visible) (push row visible-rows))
                  (puthash row t visible))
                (cl-decf remaining (max line-height (or height line-height))))
              (forward-line 1)))))
      (when-let ((limit (plist-get (minifiles--session-adapter minifiles--session)
                                   :eager-avatar-limit)))
        (when (<= (hash-table-count (minifiles--session-baseline minifiles--session)) limit)
          (dolist (overlay (overlays-in (point-min) (point-max)))
            (when (overlay-get overlay 'minifiles-avatar-path)
              (puthash overlay t visible)))))
      (setq minifiles--artwork-loaded
            (cl-delete-if
             (lambda (ov)
               (cond
                ((not (eq (overlay-buffer ov) (current-buffer))) t)
                ((not (gethash ov visible))
                 (overlay-put ov 'minifiles-avatar-loaded nil)
                 (overlay-put ov 'minifiles-icon (concat (overlay-get ov 'minifiles-mark)
                                                         (overlay-get ov 'minifiles-placeholder)))
                 (overlay-put ov 'before-string (overlay-get ov 'minifiles-icon))
                 (minifiles--decorate-row-callback ov)
                 t))) minifiles--artwork-loaded))
      (maphash (lambda (ov _)
                 (unless (or (overlay-get ov 'minifiles-avatar-loaded)
                             (memq ov visible-rows))
                   (push ov rows))) visible)
      (minifiles--cancel-artwork)
      (setq minifiles--artwork-pending
            (nconc (cl-delete-if (lambda (ov) (overlay-get ov 'minifiles-avatar-loaded))
                                 (nreverse visible-rows))
                   (nreverse rows)))
      (when minifiles--artwork-pending
        (setq minifiles--artwork-timer
              (run-with-timer 0 nil #'minifiles--artwork-step
                              (current-buffer) minifiles--artwork-generation))))))

(defun minifiles--visible-avatars (&rest arguments)
  "Update artwork with the current view adapter's scheduling policy."
  (if (and minifiles--session
           (plist-get (minifiles--session-adapter minifiles--session) :async-decoration))
      (minifiles--visible-avatars-async)
    (apply #'minifiles--visible-avatars-sync arguments))
  (minifiles-git--visible))

(defun minifiles--decorate (&rest arguments)
  "Refresh row decoration without blocking an asynchronous view on artwork."
  (if (and minifiles--session
           (plist-get (minifiles--session-adapter minifiles--session) :async-decoration))
      (unless minifiles--decorating
        (when (<= (hash-table-count (minifiles--session-baseline minifiles--session))
                  (or (plist-get (minifiles--session-adapter minifiles--session)
                                 :eager-avatar-limit) 75))
          (minifiles--decorate-region (point-min) (point-max) t))
        (minifiles--visible-avatars))
    (apply #'minifiles--decorate-sync arguments)))

(defun minifiles--visible-avatars-sync (&rest _)
  "Load artwork for rows fitting in displayed windows.
An adapter may set :eager-avatar-limit to load small result sets in full.
Do not call `window-end' or `image-size': either can force image decoding
while computing layout.  Placeholder rows already reserve the thumbnail
height, so replacing them cannot change the visible row budget."
  (when (and minifiles--session (not minifiles--rendering)
             (not minifiles--decorating))
    (let ((minifiles--decorating t)
          (visible (make-hash-table :test 'eq))
          (overlays (overlays-in (point-min) (point-max))))
      (dolist (window (get-buffer-window-list (current-buffer) nil 'visible))
        (let ((remaining (window-body-height window t))
              (line-height (frame-char-height (window-frame window))))
          (save-excursion
            (goto-char (window-start window))
            (beginning-of-line)
            (while (and (> remaining 0) (< (point) (point-max)))
              (let* ((row (cl-find-if
                           (lambda (overlay) (overlay-get overlay 'minifiles-decoration))
                           (overlays-in (line-beginning-position) (line-end-position))))
                     (height (and row (overlay-get row 'minifiles-row-pixels))))
                (when (and row (overlay-get row 'minifiles-avatar-path))
                  (puthash row t visible))
                (cl-decf remaining (max line-height (or height line-height))))
              (forward-line 1)))))
      (when-let ((limit (plist-get (minifiles--session-adapter minifiles--session)
                                  :eager-avatar-limit)))
        ;; A minibuffer-driven adapter can redraw its results while the
        ;; selected window is the minibuffer.  In that short interval the
        ;; results buffer is not reliably reported as visible, even though it
        ;; is about to be displayed.  Small result sets are explicitly opted
        ;; into eager loading, so do not make that behavior depend on the
        ;; transient viewport state.
        (when (<= (hash-table-count (minifiles--session-baseline minifiles--session))
                  limit)
          (dolist (overlay overlays)
            (when (overlay-get overlay 'minifiles-avatar-path)
              (puthash overlay t visible)))))
      (dolist (overlay overlays)
        (when-let ((path (overlay-get overlay 'minifiles-avatar-path)))
          (if (gethash overlay visible)
              (unless (overlay-get overlay 'minifiles-avatar-loaded)
                (let ((icon (condition-case nil (minifiles--icon path t)
                              (error nil))))
                  (overlay-put overlay 'before-string
                               (concat (overlay-get overlay 'minifiles-mark)
                                       (or icon (overlay-get overlay 'minifiles-placeholder))))
                  (overlay-put overlay 'minifiles-icon
                               (concat (overlay-get overlay 'minifiles-mark)
                                       (or icon (overlay-get overlay 'minifiles-placeholder))))
                  (overlay-put overlay 'minifiles-avatar-loaded t)))
            (when (overlay-get overlay 'minifiles-avatar-loaded)
              (overlay-put overlay 'before-string
                           (concat (overlay-get overlay 'minifiles-mark)
                                   (overlay-get overlay 'minifiles-placeholder)))
              (overlay-put overlay 'minifiles-icon
                           (concat (overlay-get overlay 'minifiles-mark)
                                   (overlay-get overlay 'minifiles-placeholder)))
              (overlay-put overlay 'minifiles-avatar-loaded nil))))))
    (when-let ((decorate (plist-get (minifiles--session-adapter minifiles--session)
                                   :decorate)))
      (funcall decorate))))

(defun minifiles--decorate-sync (&rest _)
  "Rebuild display-only decoration without altering editable text or undo."
  (when (and minifiles--session (not minifiles--decorating))
    (let ((minifiles--decorating t) (inhibit-modification-hooks t))
      (with-silent-modifications
        (remove-overlays (point-min) (point-max) 'minifiles-decoration t)
        (remove-text-properties (point-min) (point-max)
                                '(invisible nil minifiles-prefix nil rear-nonsticky nil))
        (save-excursion
          (goto-char (point-min))
          (while (< (point) (point-max))
            (pcase-let* ((`(,id ,name ,start) (minifiles--line))
                         (entry (and id (gethash id (minifiles--session-baseline minifiles--session)))))
              (when id
                (add-text-properties (line-beginning-position) start
                                     '(invisible minifiles-id minifiles-prefix t rear-nonsticky t)))
              (unless (and (string-empty-p name)
                           (not (and entry (plist-get (minifiles--session-adapter minifiles--session)
                                                      :decorate))))
                (let* ((path (or (and entry (minifiles--entry-path entry))
                                 (concat default-directory name)))
                       (directory-p (or (string-suffix-p "/" name)
                                        (and entry (eq (minifiles--entry-kind entry) 'directory))))
                       (avatar-p (minifiles--avatar-p path directory-p))
                       ;; Listing and editing must not open every artwork
                       ;; file.  Ordinary icons plus a height-only spacer are
                       ;; cheap; visible rows get their image after layout.
                       (height (and avatar-p
                                    (max 1 (or (bound-and-true-p my/house-avatar-ui-thumbnail-size) 32))))
                       (icon (let ((my/house-show-avatars nil))
                               (minifiles--icon path directory-p)))
                       ;; Filtered picker adapters provide their own mark gutter.
                       ;; Ordinary mini.files uses this one for batch deletion.
                       (mark (if (plist-get (minifiles--session-adapter minifiles--session) :decorate)
                                 ""
                               (if (and id (gethash id (minifiles--session-marks minifiles--session)))
                                   (propertize "* " 'face 'dired-mark)
                                 "  ")))
                       (placeholder
                        (if (not height) icon
                          (concat
                           (propertize " " 'display
                                       `(space :width 0 :height
                                               ,(/ (float height) (max 1 (frame-char-height)))))
                           icon)))
                       (overlay (make-overlay start (line-end-position) nil t nil)))
                  (overlay-put overlay 'minifiles-decoration t)
                  (overlay-put overlay 'before-string (concat mark placeholder))
                  (overlay-put overlay 'minifiles-icon (concat mark placeholder))
                  (overlay-put overlay 'minifiles-mark mark)
                  (when avatar-p
                    (overlay-put overlay 'minifiles-avatar-path path)
                    (overlay-put overlay 'minifiles-placeholder placeholder)
                    (overlay-put overlay 'minifiles-row-pixels height))
                  (overlay-put overlay 'face (if directory-p 'font-lock-function-name-face 'default)))))
            (forward-line 1))))))
  (minifiles--visible-avatars))

(defun minifiles--live-sessions ()
  "Return displayed MiniFiles and temporary picker sessions.
Recursive picker sessions intentionally do not join `minifiles--sessions':
they borrow the selected window and must not participate in explorer frame
management.  Their result buffers still need artwork redraws."
  (delete-dups
   (append minifiles--sessions
           (delq nil
                 (mapcar (lambda (buffer)
                           (with-current-buffer buffer
                             (and (derived-mode-p 'minifiles-mode)
                                  minifiles--session)))
                         (buffer-list))))))

(defun minifiles--refresh-icons (&rest _)
  "Rebuild live artwork without rereading or changing pending edits."
  (dolist (session (minifiles--live-sessions))
    (dolist (buffer (minifiles--buffers session))
      (with-current-buffer buffer
        (minifiles--clear-decoration-cache)
        ;; Async decoration reuses same-entry overlays.  Reset their artwork
        ;; while retaining the adapter's marks, parent text and highlights.
        ;; The usual small-view/viewport policy reloads only eligible rows.
        (dolist (overlay (overlays-in (point-min) (point-max)))
          (when (overlay-get overlay 'minifiles-avatar-path)
            (overlay-put overlay 'minifiles-avatar-loaded nil)
            (overlay-put overlay 'minifiles-icon
                         (concat (overlay-get overlay 'minifiles-mark)
                                 (overlay-get overlay 'minifiles-placeholder)))
            (overlay-put overlay 'before-string (overlay-get overlay 'minifiles-icon))
            (minifiles--decorate-row-callback overlay)))
        (minifiles--decorate)))
    (minifiles--show session)))

(defun minifiles--current-path ()
  (pcase-let* ((`(,id ,name ,_) (minifiles--line))
               (entry (and id (gethash id (minifiles--session-baseline minifiles--session)))))
    (cond (entry (minifiles--entry-path entry))
          ((not (string-empty-p name)) (minifiles--name-path name default-directory)))))

(defun minifiles--mark-current (mark)
  "MARK or unmark the current entry, or every entry in an Evil selection."
  (interactive)
  (let* ((visual (bound-and-true-p evil-visual-state-minor-mode))
         (range (when visual (evil-visual-refresh) (evil-visual-range)))
         (beg (cond (range (car range))
                    ((use-region-p) (region-beginning))
                    (t (line-beginning-position))))
         (end (if (or range (use-region-p))
                  (save-excursion
                    (goto-char (if range (cadr range) (region-end)))
                    (if (and (bolp) (> (point) beg)) (1- (point)) (point)))
                (line-end-position)))
         (count 0))
    (save-excursion
      (goto-char beg)
      (beginning-of-line)
      (while (and (< (point) (point-max)) (<= (point) end))
        (when-let ((id (car (minifiles--line))))
          (if mark
              (puthash id t (minifiles--session-marks minifiles--session))
            (remhash id (minifiles--session-marks minifiles--session)))
          (cl-incf count))
        (forward-line 1)))
    (unless (> count 0) (user-error "Only existing entries can be marked"))
    (when visual (evil-exit-visual-state))
    (deactivate-mark)
    (minifiles--constrain-point)
    (minifiles--decorate)))

(defun minifiles-mark-current ()
  "Mark the current mini.files entry for a batch deletion."
  (interactive)
  (minifiles--mark-current t))

(defun minifiles-unmark-current ()
  "Unmark the current mini.files entry."
  (interactive)
  (minifiles--mark-current nil))

(defun minifiles--marked-row-text (session ids)
  "Return complete editable lines for IDS in SESSION, in directory order."
  (let (rows)
    (dolist (buffer (minifiles--buffers session))
      (with-current-buffer buffer
        (save-excursion
          (goto-char (point-min))
          (while (< (point) (point-max))
            (when (memq (car (minifiles--line)) ids)
              (push (concat (buffer-substring (line-beginning-position)
                                             (line-end-position)) "\n")
                    rows))
            (forward-line 1)))))
    (apply #'concat (nreverse rows))))

(defun minifiles--store-linewise-register (text &optional register yank-handler)
  "Store complete rows as a linewise Evil register, with YANK-HANDLER.
Use Evil's native register handling so named and unnamed registers agree
and paste positions the rows below or above the current candidate."
  (when (and (not (string-empty-p text)) (fboundp 'evil-yank-lines))
    (with-temp-buffer
      (insert text)
      (evil-yank-lines (point-min) (point-max) register yank-handler))))

(defun minifiles--delete-marked-rows (session ids)
  "Remove every row in SESSION whose entry ID is in IDS.
This stages ordinary mini.files deletion; synchronization still confirms it."
  (dolist (buffer (minifiles--buffers session))
    (with-current-buffer buffer
      (let ((inhibit-modification-hooks t)
            (inhibit-read-only t))
        (save-excursion
          (goto-char (point-min))
          (while (< (point) (point-max))
            (let ((id (car (minifiles--line))))
              (if (memq id ids)
                  (delete-region (line-beginning-position)
                                 (min (point-max) (1+ (line-end-position))))
                (forward-line 1)))))
      (mapc (lambda (id) (remhash id (minifiles--session-marks session))) ids)
      (minifiles--decorate)
      (minifiles--constrain-point)))))

(defun minifiles-delete-line-or-marked (&optional beg end type register yank-handler)
  "Delete this line, or every marked row when the current row is marked.
This remaps Evil's `evil-delete-line', preserving other `d' motions."
  (interactive "<R><x>")
  (let* ((session minifiles--session)
         (id (car (minifiles--line)))
         (marks (minifiles--session-marks session)))
    (if (and id (gethash id marks))
        (let ((ids (hash-table-keys marks))
              (evil-was-yanked-without-register nil))
          (minifiles--store-linewise-register
           (minifiles--marked-row-text session ids) register)
          (minifiles--delete-marked-rows session ids))
      (evil-delete-line (or beg (line-beginning-position))
                        (or end (save-excursion (forward-line 1) (point)))
                        (or type 'line) register yank-handler))))

(defun minifiles--evil-delete-advice (original beg end &optional type register yank-handler)
  "Make Evil linewise deletion delete all marks in ordinary mini.files buffers.
Picker adapters keep their own mark state and interception." 
  (if (and (eq type 'line) (derived-mode-p 'minifiles-mode) minifiles--session
           (not (plist-get (minifiles--session-adapter minifiles--session) :decorate))
           (let ((id (car (minifiles--line))))
             (and id (gethash id (minifiles--session-marks minifiles--session)))))
      (let ((ids (hash-table-keys (minifiles--session-marks minifiles--session)))
            (evil-was-yanked-without-register nil))
        (minifiles--store-linewise-register (minifiles--marked-row-text minifiles--session ids)
                                             register)
        (minifiles--delete-marked-rows minifiles--session ids))
    (funcall original beg end type register yank-handler)))

(defun minifiles--evil-yank-advice (original beg end &optional type register yank-handler)
  "Keep characterwise yanks out of identities; linewise yanks carry entries."
  (when (and (derived-mode-p 'minifiles-mode) (not (eq type 'line)))
    (minifiles--before-change beg end))
  (funcall original beg end type register yank-handler))

(defun minifiles--focus-directory (session)
  (nth (minifiles--session-focus session) (minifiles--session-branch session)))

(defun minifiles--select-entry (buffer path)
  (with-current-buffer buffer
    (save-restriction
      (widen)
      (goto-char (point-min))
      (catch 'found
        (while (< (point) (point-max))
          (when (equal (minifiles--current-path) (directory-file-name path))
            (goto-char (nth 2 (minifiles--line))) (throw 'found t))
          (forward-line 1))))))

(defun minifiles--go-out-once ()
  "Focus the parent column, preserving the right-hand branch."
  (interactive)
  (let* ((session minifiles--session)
         (focus (minifiles--session-focus session))
         (current (minifiles--focus-directory session)))
    (if (> focus 0) (cl-decf (minifiles--session-focus session))
      (let ((parent (minifiles--directory (file-name-directory (directory-file-name current)))))
        (unless (equal current parent)
          (minifiles--select-entry (minifiles--buffer session parent) current)
          (push parent (minifiles--session-branch session)))))))

(defun minifiles--select-focus (session)
  "Commit SESSION's selected buffer after temporary buffer bindings unwind."
  (if (minifiles--session-owner session)
      (when-let ((window (cdr (assq (minifiles--buffer session (minifiles--focus-directory session))
                                    (minifiles--session-column-windows session)))))
        (when (window-live-p window)
          (minifiles--focus-frame (window-frame window))
          (select-window window)))
    (when (frame-live-p (minifiles--session-frame session))
      (minifiles--focus-frame (minifiles--session-frame session))
      (select-window (frame-selected-window (minifiles--session-frame session))))))

(defun minifiles--emacs-has-os-focus-p ()
  "Whether any Emacs frame currently holds real OS input focus.
`frame-focus-state' reflects actual windowDidBecomeKey/ResignKey
notifications, unlike `selected-frame' which is pure Lisp bookkeeping and
does not change merely because the user Cmd-Tabbed to another application."
  (cl-some (lambda (frame) (eq (frame-focus-state frame) t)) (frame-list)))

(defvar minifiles--quiet-focus nil
  "Non-nil while restoring panes after a save; select frames without OS focus.")

(defun minifiles--focus-frame (frame)
  "Select FRAME, taking OS input focus only while Emacs is the active app.
`select-frame-set-input-focus' activates Emacs on macOS, so any redraw that
runs while another application is frontmost would pull Emacs back."
  (if (and (not minifiles--quiet-focus) (minifiles--emacs-has-os-focus-p))
      (select-frame-set-input-focus frame)
    (select-frame frame)))

(defun minifiles--schedule-focus-reclaim (session)
  "Re-assert SESSION's focused column after queued NS switch-frame events.
Making sibling columns visible can deliver switch-frame events after the
destination was focused.  Rightward go-in is usually reinforced by the last
visible column; leftward go-out is stolen back to the rightmost sibling.
Only schedule this while Emacs still holds OS focus; if the user is in the
middle of Cmd-Tab / an Aerospace workspace switch there is nothing here to
correct, and reclaiming anyway would hijack that switch."
  (when (minifiles--emacs-has-os-focus-p)
    (let ((generation (or (minifiles--session-layout-generation session) 0)))
      (setq minifiles--pending-focus (cons session generation))
      (run-with-timer 0 nil #'minifiles--reclaim-focus session generation)
      ;; Drop the guard so intentional clicks on other columns keep working.
      (run-with-timer 0.08 nil #'minifiles--clear-focus-pending session generation))))

(defun minifiles--clear-focus-pending (session generation)
  (when (and (eq (car-safe minifiles--pending-focus) session)
             (eql (cdr-safe minifiles--pending-focus) generation))
    (setq minifiles--pending-focus nil)))

(defun minifiles--reclaim-focus (session generation)
  "Restore SESSION's focused column if GENERATION is still the pending reclaim.
Bail out unless Emacs still holds real OS focus: a stray switch-frame from
making sibling columns visible looks identical, at the Lisp level, to the
user having Cmd-Tabbed away, and forcing focus back in the latter case would
hijack application switching instead of merely fixing our own column focus."
  (when (and (eq (car-safe minifiles--pending-focus) session)
             (eql (cdr-safe minifiles--pending-focus) generation)
             (not (minifiles--session-closing session))
             (not minifiles--rendering)
             (frame-live-p (minifiles--session-frame session))
             (minifiles--emacs-has-os-focus-p))
    (when (memq (selected-frame) (minifiles--all-frames session))
      (let* ((frame (minifiles--session-frame session))
             (buffer (window-buffer (frame-selected-window frame)))
             (dir (and (buffer-live-p buffer)
                       (buffer-local-value 'default-directory buffer)))
             (index (and dir (cl-position dir (minifiles--session-branch session)
                                         :test #'equal))))
        (when index (setf (minifiles--session-focus session) index))
        (minifiles--select-focus session)))))

(defun minifiles--focus-lost-cancel-reclaim ()
  "Drop any pending focus reclaim the instant Emacs loses real OS focus.
Runs from `after-focus-change-function', which reflects actual window-system
notifications.  Without this, a reclaim timer queued just before Cmd-Tab or
an Aerospace workspace switch could still fire afterward and call
`select-frame-set-input-focus', yanking focus straight back into Emacs."
  (when (and minifiles--pending-focus (not (minifiles--emacs-has-os-focus-p)))
    (setq minifiles--pending-focus nil)))

(add-function :after after-focus-change-function #'minifiles--focus-lost-cancel-reclaim)

(defun minifiles--navigate (direction count &optional close trim)
  "Traverse COUNT entries in DIRECTION and render only the final destination.
CLOSE closes after a file.  TRIM removes the destination's right branch.
Even interrupted traversal displays its last successfully reached directory."
  (let ((session minifiles--session) opened)
    ;; A mouse-selected column may not yet have run an ordinary command.
    (when-let ((index (cl-position default-directory (minifiles--session-branch session) :test #'equal)))
      (setf (minifiles--session-focus session) index))
    (unwind-protect
        (progn
          (catch 'done
            (dotimes (_ (max 1 (or count 1)))
              (when (and (eq direction 'out)
                         (equal (minifiles--focus-directory session) "/"))
                (throw 'done nil))
              (with-current-buffer (minifiles--buffer session (minifiles--focus-directory session))
                (if (eq direction 'out) (minifiles--go-out-once)
                  (when (eq (minifiles--go-in-once) 'file)
                    (setq opened t)
                    (throw 'done nil))))))
          (when (and opened close)
            (with-current-buffer (minifiles--buffer session (minifiles--focus-directory session))
              (when (and (minifiles-close)
                         (minifiles--session-owner session)
                         (not (minifiles--session-adapter session))
                         (not (minifiles--session-replace-on-open session))
                         (window-live-p (minifiles--session-target session)))
                ;; L leaves the explorer entirely.  Its former anchor is no
                ;; longer useful beside the promoted preview/file pane.
                (with-selected-window (minifiles--session-target session)
                  (set-window-parameter (selected-window) 'minifiles-file-view nil)
                  (delete-other-windows))))))
      (unless (minifiles--session-closing session)
        (when trim
          (minifiles--close-file-views session)
          (setf (minifiles--session-branch session)
                (cl-subseq (minifiles--session-branch session) 0
                           (1+ (minifiles--session-focus session)))))
        (minifiles--show session)
        ;; Redrawing selects the directory again.  Transfer focus only after
        ;; that redraw, and leave picker adapters to manage their own views.
        (when (and opened (not close) (minifiles--session-owner session)
                   (not (minifiles--session-adapter session)))
          (let ((target (minifiles--session-target session)))
            (when (window-live-p target)
              (unless (minifiles--session-replace-on-open session)
                (set-window-parameter target 'minifiles-file-view
                                      (cons session (window-buffer target)))
                (with-current-buffer (window-buffer target)
                  (minifiles-file-view-mode 1)))
              (select-window target))))))))

(defun minifiles-go-out (&optional count)
  "Focus COUNT parent columns, stopping at the filesystem root."
  (interactive "p") (minifiles--navigate 'out count))

(defun minifiles-go-out-plus (&optional count)
  "Focus COUNT parents and trim the branch to the right."
  (interactive "p") (minifiles--navigate 'out count nil t))

(defun minifiles--go-in-once ()
  "Update the branch for one entry, or open its file, without rendering."
  (interactive)
  (let ((session minifiles--session) (path (minifiles--current-path)))
    (unless (and path (minifiles--exists-p path))
      (user-error "Synchronize new entries before opening them"))
    (if (file-directory-p path)
        (let ((directory (minifiles--directory path))
              (focus (minifiles--session-focus session)))
          (minifiles--buffer session directory)
          ;; The returned-from file occupies the next column's space.  Remove
          ;; that view before rendering the directory, keeping its edits alive.
          (minifiles--close-file-views session)
          (unless (equal directory (nth (1+ focus) (minifiles--session-branch session)))
            (setf (minifiles--session-branch session)
                  (append (cl-subseq (minifiles--session-branch session) 0 (1+ focus))
                          (list directory))))
          (cl-incf (minifiles--session-focus session))
          'directory)
      (when (minifiles--junk-name-p (file-name-nondirectory path))
        (user-error "Skipping Finder metadata %s" (file-name-nondirectory path)))
      (let ((target (minifiles--file-target session)))
        (unless (window-live-p target) (user-error "The original file-opening window was closed"))
        (if (and (minifiles--session-owner session)
                 (minifiles--session-replace-on-open session)
                 (not (minifiles--session-adapter session)))
            (let (opened)
              (minifiles--hide-owner session)
              (unwind-protect
                  (progn
                    (select-window target)
                    (find-file path)
                    (setq opened t))
                (unless opened
                  (setf (minifiles--session-suspended session) nil))))
          (with-selected-window target (find-file path)))
        (when (and (minifiles--session-owner session)
                   (not (minifiles--session-adapter session))
                   (not (minifiles--session-replace-on-open session)))
          ;; Promote a preview pane to a file view.  Detach it from the
          ;; directory layout before redraw, which otherwise deletes it.
          (setf (minifiles--session-column-windows session)
                (cl-remove target (minifiles--session-column-windows session) :key #'cdr))
          (set-window-parameter target 'minifiles-file-view
                                (cons session (window-buffer target)))))
      'file)))

(defun minifiles-go-in (&optional close count)
  "Enter COUNT selected entries, stopping after a file; CLOSE closes on files."
  (interactive (list nil (prefix-numeric-value current-prefix-arg)))
  (minifiles--navigate 'in count close))

(defun minifiles-go-in-plus (&optional count)
  "Enter COUNT entries and close after opening a file."
  (interactive "p") (minifiles-go-in t count))

(defun minifiles--file-view-session ()
  "Return the live persistent explorer belonging to this exact file view."
  (let* ((view (window-parameter (selected-window) 'minifiles-file-view))
         (session (car-safe view)))
    (and session (eq (cdr view) (current-buffer))
         (not (minifiles--session-closing session))
         (not (minifiles--session-suspended session))
         (buffer-live-p (minifiles--session-owner session))
         (cl-some (lambda (pair)
                    (and (window-live-p (cdr pair))
                         (eq (window-buffer (cdr pair)) (car pair))))
                  (minifiles--session-column-windows session))
         session)))

(defun minifiles-file-view-back ()
  "Return to MiniFiles columns, restoring live preview when it is enabled."
  (interactive)
  (when-let ((session (minifiles--file-view-session)))
    (minifiles--select-focus session)
    (when (minifiles--session-preview session)
      (minifiles--close-file-views session)
      ;; Refresh the file just edited even when the selected path is unchanged.
      (when-let ((preview (minifiles--session-preview-buffer session)))
        (when (buffer-live-p preview)
          (with-current-buffer preview (setq minifiles--preview-path nil))))
      (minifiles--show session)
      (minifiles--select-focus session))))

(defun minifiles--editable-file-window (session)
  "Return SESSION's retained editable file pane, if it still shows that file."
  (let* ((window (minifiles--session-target session))
         (view (and (window-live-p window)
                    (window-parameter window 'minifiles-file-view))))
    (and (eq (car-safe view) session)
         (eq (cdr view) (window-buffer window))
         window)))

(defun minifiles--close-file-views (session)
  "Remove SESSION's file panes, preserving their buffers and other windows."
  ;; Picker adapters also register exact (session . buffer) ownership.
  ;; Window switching does not need to run a special return command first.
  (let ((frame (minifiles--session-parent session))
        (minifiles--rendering t))
    (when (frame-live-p frame)
      (dolist (window (window-list frame 'no-minibuffer))
        (let ((view (window-parameter window 'minifiles-file-view)))
          (when (and (eq (car-safe view) session)
                     (eq (cdr view) (window-buffer window))
                     (not (memq window (mapcar #'cdr (minifiles--session-column-windows session)))))
            (delete-window window)
            (when (eq window (minifiles--session-target session))
              (setf (minifiles--session-target session) nil))))))))

(defun minifiles-file-view-trim ()
  "Close the file pane and return to MiniFiles, keeping the file buffer."
  (interactive)
  (when-let ((session (minifiles--file-view-session)))
    (minifiles--select-focus session)
    (minifiles-trim-right)
    (minifiles--select-focus session)))

(defvar minifiles-file-view-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c h")
      '(menu-item "Return to MiniFiles" minifiles-file-view-back
                  :filter (lambda (command) (and (minifiles--file-view-session) command))))
    (define-key map (kbd "C-c >")
      '(menu-item "Close file pane" minifiles-file-view-trim
                  :filter (lambda (command) (and (minifiles--file-view-session) command))))
    map))

(define-minor-mode minifiles-file-view-mode
  "Return to the persistent MiniFiles columns that opened this file."
  :lighter nil)

(with-eval-after-load 'evil
  (evil-define-minor-mode-key 'normal 'minifiles-file-view-mode
    ;; Clear the old return shortcut, including when reloading this file.
    (kbd "h") nil
    (kbd "C-c h")
    '(menu-item "Return to MiniFiles" minifiles-file-view-back
                :filter (lambda (command) (and (minifiles--file-view-session) command)))
    (kbd "C-c >")
    '(menu-item "Close file pane" minifiles-file-view-trim
                :filter (lambda (command) (and (minifiles--file-view-session) command)))))

(defun minifiles-trim-right ()
  "Hide the branch and file panes after this directory; keep buffers and edits."
  (interactive)
  (minifiles--close-file-views minifiles--session)
  (setf (minifiles--session-branch minifiles--session)
        (cl-subseq (minifiles--session-branch minifiles--session) 0
                   (1+ (minifiles--session-focus minifiles--session))))
  (minifiles--show minifiles--session))

(defun minifiles-trim-left ()
  "Hide ancestors of the current directory; keep their buffers and edits."
  (interactive)
  (setf (minifiles--session-branch minifiles--session)
        (nthcdr (minifiles--session-focus minifiles--session)
                (minifiles--session-branch minifiles--session))
        (minifiles--session-focus minifiles--session) 0)
  (minifiles--show minifiles--session))

(defun minifiles-reset ()
  "Return to the starting directory and reset cursor positions, keeping edits."
  (interactive)
  (unless (file-directory-p (minifiles--session-anchor minifiles--session))
    (user-error "Starting directory no longer exists"))
  (dolist (buffer (minifiles--buffers minifiles--session))
    (with-current-buffer buffer
      (goto-char (point-min))
      (setq minifiles--window-start (point-min))
      (dolist (window (get-buffer-window-list buffer nil t))
        (set-window-point window (point-min))
        (set-window-start window (point-min) t))))
  (setf (minifiles--session-branch minifiles--session)
        (list (minifiles--session-anchor minifiles--session))
        (minifiles--session-focus minifiles--session) 0)
  (minifiles--show minifiles--session))

(defun minifiles-reveal-cwd ()
  "Extend the branch left to reveal the invoking buffer's working directory."
  (interactive)
  (let* ((session minifiles--session)
         (cwd (minifiles--session-cwd session))
         (left (car (minifiles--session-branch session))))
    (when (minifiles--inside-p left cwd)
      (while (not (equal cwd left))
        (let ((parent (minifiles--directory (file-name-directory (directory-file-name left)))))
          (minifiles--select-entry (minifiles--buffer session parent) left)
          (push parent (minifiles--session-branch session))
          (cl-incf (minifiles--session-focus session))
          (setq left parent))))
    (minifiles--show session)))

(defun minifiles-toggle-preview ()
  (interactive)
  (setf (minifiles--session-preview minifiles--session)
        (not (minifiles--session-preview minifiles--session)))
  (setq minifiles-preview (minifiles--session-preview minifiles--session))
  (minifiles--show minifiles--session))

(defun minifiles-help ()
  (interactive)
  (let ((session minifiles--session) (buffer (get-buffer-create "*minifiles help*")))
    (with-current-buffer buffer
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert
         "minifiles — editable Miller columns\n\n"
         "j/k  move down/up    h/l  parent/entry    H  parent + trim right\n"
         "L  entry + close on file    q  close    =  synchronize\n"
         "Counts: 5h / 2l traverse columns; H/L also accept counts.\n"
         "Header numbers show distance from the focused column (0).\n"
         "Backspace  reset    @  reveal starting cwd    </>  trim left/right\n"
         "g?  help    g p  toggle preview    g s  sort (remembered)\n"
         "SPC o d  reveal focused entry in Finder\n"
         "C-c t i  toggle House avatars\n\n"
         "Use ordinary Evil edits: o/i to create or rename, dd to delete/cut.\n"
         "←/→ unmark/mark entries; dd on a marked entry stages deletion of every mark\n"
         "and stores its complete rows in Evil's register for p.\n"
         "yy and p to copy. Copy or cut WHOLE lines, including concealed IDs.\n"
         "Paste into another explorer copies from the live source (Finder-style).\n"
         "New names ending in / create directories; nested paths are supported.\n"
         "Hidden columns retain edits. = reviews every column together.\n"
         "M-x minifiles-buffer uses persistent panes (RET focuses its columns).\n"
         "In its opened file: C-c h returns to columns; h keeps its Evil motion.\n"
         "C-c > closes the file pane and returns, keeping the file buffer.\n"
         "Back in columns, > closes that file pane; l on a folder replaces it.\n"
         "With gp enabled, l edits in the preview pane; C-c h resumes live preview.\n"
         "Declining synchronization discards edits and refreshes. C-g keeps edits.\n"
         "Deletions go to trash. Overwrites are rejected. Nested edits inside a\n"
         "directory that is also renamed are rejected; moving children out of a\n"
         "folder while also moving that folder is allowed.\n"
         "If Obsidian preparation fails, edits stay pending: open Obsidian,\n"
         "then press = or save to retry without redoing them.\n"
         "After an execution failure, inspect *minifiles recovery* and use\n"
         "M-x minifiles-recover to reload actual state. Explorer bookmarks are not provided.\n\n"
         "Press q to return to the explorer.\n"))
      (special-mode))
    (minifiles--display-report session buffer)))

(defun minifiles--dirty-p (session)
  (or (minifiles--session-failure session)
      (cl-some (lambda (buffer) (buffer-modified-p buffer)) (minifiles--buffers session))))

(defun minifiles--reorder-column ()
  "Sort a clean native column without rebuilding its entry identities."
  (let ((rows (make-hash-table :test 'equal)) paths
        (selected (minifiles--current-path))
        (offset (- (point) (nth 2 (minifiles--line))))
        (windows (mapcar (lambda (window)
                           (save-excursion
                             (goto-char (window-point window))
                             (list window (minifiles--current-path)
                                   (- (point) (nth 2 (minifiles--line))))))
                         (get-buffer-window-list (current-buffer) nil t))))
    (save-excursion
      (goto-char (point-min))
      (while (< (point) (point-max))
        (let ((path (minifiles--current-path)))
          (push path paths)
          (puthash path (buffer-substring (line-beginning-position) (line-end-position)) rows))
        (forward-line 1)))
    (let ((text (mapconcat (lambda (path) (gethash path rows))
                           (minifiles--sort-paths paths minifiles-sort) "\n"))
          (inhibit-read-only t) (inhibit-modification-hooks t) (buffer-undo-list t))
      (erase-buffer)
      (insert text)
      (setq minifiles--display-sort minifiles-sort)
      (when selected
        (minifiles--select-entry (current-buffer) selected)
        (forward-char (min (max 0 offset) (- (line-end-position) (point)))))
      (pcase-dolist (`(,window ,path ,column) windows)
        (when path
          (set-window-point window
                            (save-excursion
                              (minifiles--select-entry (current-buffer) path)
                              (forward-char (min (max 0 column) (- (line-end-position) (point))))
                              (point)))))
      (setq minifiles--last-point (point))
      (set-buffer-modified-p nil))
    (setq buffer-undo-list nil)
    (minifiles--decorate)))

(defun minifiles-change-sort ()
  "Choose Oil's sort column and direction, saving them across restarts.
Reorder clean ordinary explorers immediately; explorers with pending edits
use the new preference on their next successful refresh."
  (interactive)
  (unless minifiles--session (user-error "No MiniFiles explorer here"))
  (when (plist-get (minifiles--session-adapter minifiles--session) :sort)
    (user-error "This picker controls its own sorting"))
  (when (minifiles--dirty-p minifiles--session)
    (user-error "Save or discard edits before changing the sort"))
  (when-let ((spec (minifiles--read-sort minifiles-sort)))
    (when (minifiles--dirty-p minifiles--session)
      (user-error "Save or discard edits before changing the sort"))
    (minifiles--save-sort spec)
    (setq minifiles-sort spec)
    (dolist (session (cl-adjoin minifiles--session minifiles--sessions))
      (unless (or (plist-get (minifiles--session-adapter session) :sort)
                  (minifiles--dirty-p session))
        (dolist (buffer (minifiles--buffers session))
          (with-current-buffer buffer (minifiles--reorder-column)))))
    (force-mode-line-update t)))

(defun minifiles--dispose (session)
  "Dispose all SESSION frames before killing their directory buffers."
  (setf (minifiles--session-closing session) t)
  (when (timerp (minifiles--session-timer session))
    (cancel-timer (minifiles--session-timer session)))
  (when (minifiles--session-owner session)
    (minifiles--internal-collapse session))
  (setq minifiles--sessions (delq session minifiles--sessions))
  ;; Killing a displayed buffer can implicitly delete its child frame and
  ;; run frame hooks.  Delete explicitly first, within the scoped binding.
  (let ((bufferlo-bookmark-frame-save-on-delete nil))
    (dolist (frame (minifiles--all-frames session))
      (when (frame-live-p frame) (delete-frame frame t)))
    (dolist (buffer (cons (minifiles--session-preview-buffer session) (minifiles--buffers session)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer (set-buffer-modified-p nil))
        (kill-buffer buffer)))
    (when (buffer-live-p (minifiles--session-spacer-buffer session))
      (kill-buffer (minifiles--session-spacer-buffer session)))))

(defun minifiles-close ()
  "Close this session through its view adapter."
  (interactive)
  (minifiles--adapter-call minifiles--session :close #'minifiles--directory-close))

(defun minifiles--directory-close ()
  "Close this explorer, resolving pending edits explicitly."
  (interactive)
  (let* ((session minifiles--session)
         (choice (if (minifiles--dirty-p session)
                     (read-char-choice "Pending edits: [s]ynchronize, [d]iscard, [c]ancel: " '(?s ?d ?c))
                   ?d)))
    (when (or (= choice ?d) (and (= choice ?s) (minifiles-synchronize)))
      (when-let ((owner (minifiles--session-owner session)))
        (with-current-buffer owner
          (setq minifiles--owner-state (minifiles--snapshot session)
                minifiles--session nil)))
      (minifiles--dispose session)
      (when (frame-live-p (minifiles--session-parent session))
        (minifiles--focus-frame (minifiles--session-parent session)))
      (when (window-live-p (minifiles--session-target session))
        (select-window (minifiles--session-target session)))
      (when (buffer-live-p (minifiles--session-owner session))
        (kill-buffer (minifiles--session-owner session)))
      t)))

(defun minifiles--layout (session available)
  "Return (START WIDTHS) fitting SESSION's branch in AVAILABLE characters."
  (let* ((available (max 8 available))
         (focus-width (min available (max 8 minifiles-width-focus)))
         (other-width (max 4 minifiles-width-nofocus))
         (count (min (length (minifiles--session-branch session))
                     (1+ (/ (max 0 (- available focus-width)) other-width))))
         (focus (minifiles--session-focus session))
         (start (max 0 (min (- focus (/ (1- count) 2))
                            (- (length (minifiles--session-branch session)) count)))))
    (list start (cl-loop for index from start below (+ start count)
                        collect (if (= index focus) focus-width other-width)))))

(defun minifiles--preview-buffer (session path)
  ;; Listings include dangling symlinks (including Emacs .# lock files), but
  ;; previews need a real target.  Avoid reading devices and named pipes too.
  (when (and path (file-exists-p path)
             (or (file-directory-p path) (file-regular-p path)))
    (if (file-directory-p path) (minifiles--buffer session path)
      (let ((buffer (or (and (buffer-live-p (minifiles--session-preview-buffer session))
                             (minifiles--session-preview-buffer session))
                       (setf (minifiles--session-preview-buffer session)
                             (generate-new-buffer " *minifiles preview*")))))
        (with-current-buffer buffer
          (unless (equal path minifiles--preview-path)
            (let ((inhibit-read-only t))
              (erase-buffer)
              (condition-case err
                  (if-let ((visited (find-buffer-visiting path)))
                      ;; Preview current editing contents without turning this
                      ;; disposable copy into a file or losing unsaved changes.
                      (insert
                       (with-current-buffer visited
                         (save-restriction
                           (widen)
                           (buffer-substring-no-properties
                            (point-min) (min (point-max) (+ (point-min) 65536))))))
                    (insert-file-contents path nil 0 65536))
                ;; The file can disappear or become unreadable after checking
                ;; it.  Keep this failure inside the disposable preview.
                (file-error
                 (erase-buffer)
                 (insert (format "Cannot preview this file: %s\n"
                                 (error-message-string err)))))
              (setq-local minifiles--preview-path path)
              (setq-local header-line-format (file-name-nondirectory path))
              (setq buffer-read-only t)
              (set-buffer-modified-p nil)
              (goto-char (point-min)))))
        buffer))))

(defun minifiles--make-frame (session)
  "Create one initially hidden column frame for SESSION.
Share the parent's minibuffer.  A per-column minibuffer makes each NS child
look like a separate top-level window, so two or more visible columns hijack
macOS Cmd-Tab / Aerospace window switching."
  (let ((parent (minifiles--session-parent session)))
    (make-frame `((parent-frame . ,parent)
                  (minibuffer . ,(minibuffer-window parent))
                  (fullscreen . nil)
                  (name . "minifiles") (minifiles-column . t) (undecorated . t)
                  (no-focus-on-map . t)
                  (internal-border-width . 2) (child-frame-border-width . 2)
                  (width . 50) (height . 12) (visibility . nil)
                  (menu-bar-lines . 0) (tool-bar-lines . 0)
                  (vertical-scroll-bars . nil) (horizontal-scroll-bars . nil)
                  (left-fringe . 0) (right-fringe . 0)
                  (no-other-frame . t) (desktop-dont-save . t)))))

(defun minifiles--all-frames (session)
  (delete-dups (cons (minifiles--session-frame session)
                     (mapcar #'cdr (minifiles--session-frames session)))))

(defun minifiles--remember-view (frame)
  "Preserve the directory viewport before hiding or repurposing FRAME."
  (when (frame-live-p frame)
    (let ((window (frame-selected-window frame)))
      (with-current-buffer (window-buffer window)
        (when (derived-mode-p 'minifiles-mode)
          (setq minifiles--window-start (window-start window)))))))

(defun minifiles--window-height (window available)
  "Measure WINDOW's rendered listing, capped at AVAILABLE native pixels.
Include font fallback, icon metrics, header/tab lines and frame chrome.
Use height placeholders for avatars so measuring never decodes artwork."
  (with-current-buffer (window-buffer window)
    (let ((frame (window-frame window)) saved)
      (unwind-protect
          (progn
            (dolist (overlay (overlays-in (point-min) (point-max)))
              (when (overlay-get overlay 'minifiles-avatar-path)
                (push (cons overlay (overlay-get overlay 'before-string)) saved)
                (overlay-put overlay 'before-string
                             (overlay-get overlay 'minifiles-placeholder))))
            (let* ((outside (- (frame-pixel-height frame) (window-pixel-height window)))
                   (text (cdr (window-text-pixel-size
                               window (point-min) (point-max) nil available t
                               (and (> (point-max) (point-min))
                                    (eq (char-before (point-max)) ?\n))))))
              (min available (+ outside (max (frame-char-height frame) text)))))
        (dolist (pair saved) (overlay-put (car pair) 'before-string (cdr pair)))))))

(defun minifiles--set-frame-pixels (frame width height)
  "Set FRAME's native size to WIDTH by HEIGHT, including internal borders."
  (let ((frame-resize-pixelwise t)
        (border-width (- (frame-pixel-width frame) (frame-text-width frame)))
        (border-height (- (frame-pixel-height frame) (frame-text-height frame))))
    (unless (and (= width (frame-pixel-width frame)) (= height (frame-pixel-height frame)))
      (set-frame-size frame (max 1 (- width border-width))
                      (max 1 (- height border-height)) t))))

(defun minifiles--column-title (path leftmost)
  (if leftmost (abbreviate-file-name path)
    (let ((name (file-name-nondirectory (directory-file-name path))))
      (if (string-empty-p name) "/" name))))

(defun minifiles--internal-remember (window)
  (when (window-live-p window)
    (with-current-buffer (window-buffer window)
      (when (derived-mode-p 'minifiles-mode)
        (setq minifiles--window-start (window-start window))
        (goto-char (window-point window))))))

(defun minifiles--internal-collapse (session &optional replacement)
  "Remove SESSION's column and spacer panes, showing REPLACEMENT in its owner pane."
  (let ((minifiles--rendering t)
        (anchor (minifiles--session-owner-window session)))
    (dolist (pair (minifiles--session-column-windows session))
      (minifiles--internal-remember (cdr pair)))
    ;; Restored or resized window trees can leave a second pane displaying one
    ;; of this session's listing buffers without recording it in COLUMN-WINDOWS.
    ;; Bufferlo would otherwise serialize that pane as another explorer owner.
    (when (window-live-p anchor)
      (dolist (window (window-list (window-frame anchor) 'no-minibuffer))
        (when (and (not (eq window anchor))
                   (eq (buffer-local-value 'minifiles--session (window-buffer window))
                       session)
                   (with-current-buffer (window-buffer window)
                     (derived-mode-p 'minifiles-mode))
                   (not (memq window (mapcar #'cdr (minifiles--session-column-windows session)))))
          (minifiles--internal-remember window)
          (delete-window window))))
    (dolist (window (minifiles--session-spacer-windows session))
      (when (window-live-p window) (delete-window window)))
    (dolist (pair (reverse (minifiles--session-column-windows session)))
      (let ((window (cdr pair)))
        (when (and (window-live-p window) (not (eq window anchor)))
          (delete-window window))))
    (when (and (window-live-p anchor) (buffer-live-p (or replacement (minifiles--session-owner session))))
      (set-window-dedicated-p anchor nil)
      (set-window-buffer anchor (or replacement (minifiles--session-owner session))))
    (setf (minifiles--session-column-windows session) nil
          (minifiles--session-spacer-windows session) nil
          (minifiles--session-visible-buffers session) nil)))

(defun minifiles--internal-geometry (session)
  "Return the current pixel extent of SESSION's owned pane group."
  (let ((windows (mapcar #'cdr (minifiles--session-column-windows session))))
    (when (and windows (cl-every #'window-live-p windows))
      (cons (apply #'+ (mapcar #'window-pixel-width windows))
            (apply #'max (mapcar #'window-pixel-height windows))))))

(defun minifiles--internal-show (session)
  "Render a persistent SESSION as ordinary Emacs panes in its owner frame."
  (let ((anchor (minifiles--session-owner-window session)))
    (when (and (window-live-p anchor) (not (minifiles--session-suspended session))
               (not minifiles--rendering))
      (minifiles--begin-layout session)
      (let* ((had-focus (or (eq (selected-window) anchor)
                            (memq (selected-window) (mapcar #'cdr (minifiles--session-column-windows session)))))
             (old-visible (minifiles--session-visible-buffers session))
             (available (progn (minifiles--internal-collapse session)
                               (window-total-width anchor)))
             (focused (minifiles--buffer session (minifiles--focus-directory session)))
             (preview (and (minifiles--session-preview session)
                           (not (minifiles--editable-file-window session))
                           (> available (+ minifiles-width-focus minifiles-width-preview))
                           (with-current-buffer focused
                             (minifiles--preview-buffer session (minifiles--current-path)))))
             (layout (minifiles--layout session
                                        (- available (if preview minifiles-width-preview 0))))
             (start (car layout)) (widths (cadr layout))
             (paths (cl-subseq (minifiles--session-branch session)
                               start (+ start (length widths))))
             (buffers (mapcar (lambda (path) (minifiles--buffer session path)) paths))
             (minifiles--rendering t)
             (window-min-width 2) (window-min-height 1)
             (window-resize-pixelwise t)
             (column anchor)
             pairs)
        (when preview
          (setq buffers (append buffers (list preview))
                widths (append widths (list minifiles-width-preview))))
        (cl-loop for buffer in buffers for width in widths for index from start
                 for remaining from (length buffers) downto 1 do
                 (let ((next (and (> remaining 1)
                                  (condition-case nil
                                      (split-window column
                                                    (min width (- (window-total-width column)
                                                                  (* 2 (1- remaining))))
                                                    'right)
                                    (error nil)))))
                   ;; Bufferlo can restore an owner pane as dedicated.  Its
                   ;; replacement directory listing must be allowed there.
                   (set-window-dedicated-p column nil)
                   (set-window-buffer column buffer)
                   (push (cons buffer column) pairs)
                   (with-current-buffer buffer
                     (when (derived-mode-p 'minifiles-mode)
                       (setq minifiles--layout-tick (buffer-chars-modified-tick)
                             minifiles--title (minifiles--column-title default-directory (= index start))
                             minifiles--distance (abs (- index (minifiles--session-focus session)))))
                     (set-window-point column (point))
                     (when minifiles--window-start
                       (set-window-start column (min (point-max) minifiles--window-start) t)))
                   (setq column next)))
        (setq pairs (nreverse pairs))
        (setf (minifiles--session-column-windows session) pairs
              (minifiles--session-spacer-windows session) nil
              (minifiles--session-visible-buffers session) buffers
              (minifiles--session-owner-geometry session)
              (minifiles--internal-geometry session))
        (let ((minifiles--rendering nil))
          (dolist (buffer (delete-dups (append buffers old-visible)))
            (when (buffer-live-p buffer)
              (with-current-buffer buffer
                (when (derived-mode-p 'minifiles-mode) (minifiles--visible-avatars))))))
        (when had-focus (minifiles--select-focus session))))))

(defun minifiles--show (session)
  "Display SESSION using its view adapter."
  (minifiles--adapter-call session :show #'minifiles--directory-show session))

(defun minifiles--directory-show (session)
  "Display independently sized sibling column frames for SESSION."
  (if (minifiles--session-owner session)
      (minifiles--internal-show session)
    (when (and (frame-live-p (minifiles--session-frame session))
             (not (minifiles--session-suspended session))
             (not minifiles--rendering))
    (minifiles--begin-layout session)
    (let* ((minifiles--rendering t)
           (old-visible (or (minifiles--session-visible-buffers session)
                            (cl-loop for (buffer . frame) in (minifiles--session-frames session)
                                     when (and (frame-live-p frame) (eq (frame-visible-p frame) t))
                                     collect buffer)))
           (parent (minifiles--session-parent session))
           (had-focus (memq (selected-frame) (minifiles--all-frames session)))
           (char-width (frame-char-width parent))
           (top 26) (left 14) (gap 2)
           (available (max 8 (/ (- (frame-pixel-width parent) left 8) (+ char-width 1))))
           (focused (minifiles--buffer session (minifiles--focus-directory session)))
           (preview (and (minifiles--session-preview session)
                         (> available (+ minifiles-width-focus minifiles-width-preview))
                         (with-current-buffer focused
                           (minifiles--preview-buffer session (minifiles--current-path)))))
           (layout (minifiles--layout session (- available (if preview minifiles-width-preview 0))))
           (start (car layout)) (widths (cadr layout))
           (paths (cl-subseq (minifiles--session-branch session) start (+ start (length widths))))
           (buffers (mapcar (lambda (path) (minifiles--buffer session path)) paths))
           (available-height (max 1 (- (frame-pixel-height parent) top 8)))
           visible focus-frame)
      (puthash parent (cons (frame-pixel-width parent) (frame-pixel-height parent)) minifiles--parent-sizes)
      (dolist (buffer old-visible)
        (minifiles--remember-view (cdr (assq buffer (minifiles--session-frames session)))))
      (when preview (setq buffers (append buffers (list preview))
                          widths (append widths (list minifiles-width-preview))))
      (cl-loop for buffer in buffers for width in widths for index from start do
               (let* ((frame (cdr (assq buffer (minifiles--session-frames session))))
                      (distance (abs (- index (minifiles--session-focus session)))))
                 (unless (frame-live-p frame)
                   (setq frame (if (null (minifiles--session-frames session))
                                   (minifiles--session-frame session)
                                 (minifiles--make-frame session)))
                   (push (cons buffer frame) (minifiles--session-frames session)))
                 (push frame visible)
                 ;; Selecting every frame queues native switch-frame events.
                 ;; Operate on explicit windows; focus only the destination.
                 (let ((window (frame-selected-window frame)))
                   (delete-other-windows window)
                   (set-window-buffer window buffer)
                   (with-current-buffer buffer
                     (when (derived-mode-p 'minifiles-mode)
                       (setq minifiles--layout-tick (buffer-chars-modified-tick)
                             minifiles--title (minifiles--column-title default-directory (= index start))
                             minifiles--distance distance))
                     (set-window-point window (point))
                     (when minifiles--window-start
                       (set-window-start window (min (point-max) minifiles--window-start) t)))
                   (modify-frame-parameters frame '((right-divider-width . 0) (bottom-divider-width . 0)
                                                    (left-fringe . 0) (right-fringe . 0)))
                   (let* ((pixels (min (- (frame-pixel-width parent) left 8) (* width char-width)))
                          (_ (minifiles--set-frame-pixels frame (max 1 pixels) (frame-pixel-height frame)))
                          (height (minifiles--window-height window available-height)))
                     (minifiles--set-frame-pixels frame (max 1 pixels) height)
                     (set-frame-position frame left top)
                     (puthash frame (minifiles--frame-size-key frame) minifiles--applied-sizes)
                     (cl-incf left (+ (frame-pixel-width frame) gap))))
                 (when (eq buffer focused) (setq focus-frame frame))
                 (make-frame-visible frame)))
      (dolist (frame (minifiles--all-frames session))
        (when (and (frame-live-p frame) (not (memq frame visible)))
          (make-frame-invisible frame)))
      (when focus-frame
        (setf (minifiles--session-frame session) focus-frame)
        (when had-focus
          (minifiles--focus-frame focus-frame)
          (select-window (frame-selected-window focus-frame))
          ;; NS may still deliver switch-frame for siblings made visible above.
          (minifiles--schedule-focus-reclaim session)))
      (setf (minifiles--session-visible-buffers session) buffers)
      (let ((minifiles--rendering nil))
        ;; Only newly hidden buffers need their artwork released.  Retained
        ;; hidden directories require no overlay scan on subsequent layouts.
        (dolist (buffer (delete-dups (append buffers old-visible)))
          (when (buffer-live-p buffer)
            (with-current-buffer buffer
              (when (derived-mode-p 'minifiles-mode) (minifiles--visible-avatars))))))
      (minifiles--schedule-height-check session)))))

(defun minifiles--frame-size-key (frame)
  (list (frame-pixel-width frame) (frame-pixel-height frame)
        (frame-char-width frame) (frame-char-height frame)))

(defun minifiles--begin-layout (session)
  "Invalidate earlier callbacks and start one bounded layout generation."
  (when (timerp (minifiles--session-timer session))
    (cancel-timer (minifiles--session-timer session)))
  (setf (minifiles--session-timer session) nil
        (minifiles--session-timer-kind session) nil
        (minifiles--session-layout-generation session)
        (1+ (or (minifiles--session-layout-generation session) 0))
        (minifiles--session-height-passes session) 0))

(defun minifiles--schedule-height-check (session)
  "Schedule at most two height passes for the current layout generation."
  (when (and (not (minifiles--session-closing session))
             (< (or (minifiles--session-height-passes session) 0) 2)
             (not (timerp (minifiles--session-timer session))))
    (setf (minifiles--session-timer-kind session) 'height
          (minifiles--session-timer session)
          (run-with-timer 0.05 nil #'minifiles--settle-height session
                          (or (minifiles--session-layout-generation session) 0)))))

(defun minifiles--settle-height (session &optional generation)
  "Resize only incorrect columns, without layout, focus or artwork updates.
Ignore callbacks from an obsolete GENERATION and stop after two passes."
  (when (and (= (or generation (minifiles--session-layout-generation session) 0)
                (or (minifiles--session-layout-generation session) 0))
             (not (eq (minifiles--session-timer-kind session) 'layout))
             (not (minifiles--session-closing session)))
    (when (timerp (minifiles--session-timer session))
      (cancel-timer (minifiles--session-timer session)))
    (setf (minifiles--session-timer session) nil
          (minifiles--session-timer-kind session) nil)
    (when (and (< (or (minifiles--session-height-passes session) 0) 2)
               (frame-live-p (minifiles--session-parent session)))
      (setf (minifiles--session-height-passes session)
            (1+ (or (minifiles--session-height-passes session) 0)))
      (let ((minifiles--rendering t)
            (available (max 1 (- (frame-pixel-height (minifiles--session-parent session)) 26 8)))
            resized)
        (dolist (pair (minifiles--session-frames session))
          (let ((frame (cdr pair)))
            (when (and (frame-live-p frame) (eq (frame-visible-p frame) t)
                       (eq (window-buffer (frame-selected-window frame)) (car pair)))
              (let ((height (minifiles--window-height (frame-selected-window frame) available)))
                (when (> (abs (- (frame-pixel-height frame) height)) 1)
                  (minifiles--set-frame-pixels frame (frame-pixel-width frame) height)
                  (setq resized t))
                (puthash frame (minifiles--frame-size-key frame) minifiles--applied-sizes)))))
        (when resized (minifiles--schedule-height-check session))))))

(defun minifiles--run-layout (session generation)
  "Run a parent resize only if GENERATION is still current."
  (when (and (= generation (or (minifiles--session-layout-generation session) 0))
             (not (minifiles--session-closing session)))
    (minifiles--show session)))

(defun minifiles--whole-row-change-p (beg end)
  "Whether BEG..END removes complete rows, including Evil's final-row form.
For an unterminated final row, Evil removes the preceding newline too."
  (and (< beg end)
       (or (and (save-excursion (goto-char beg) (bolp))
                (save-excursion (goto-char end) (or (bolp) (eobp))))
           (and (= end (point-max))
                (eq (char-after beg) ?\n)
                (not (eq (char-before end) ?\n))))))

(defun minifiles--before-change (beg end)
  "Protect concealed identities while permitting complete-row operations.
Undo restores identities along with their rows.  Whole-row insertion at a
line boundary is needed by Evil paste; ordinary typing starts at NAME-START."
  (unless (or undo-in-progress
              (minifiles--whole-row-change-p beg end))
    (save-excursion
      (goto-char beg)
      (beginning-of-line)
      (let ((done nil))
        (while (not done)
          (let* ((bol (point))
                 (line (minifiles--line))
                 (start (nth 2 line)))
            (when (and (car line)
                       (if (= beg end)
                           (and (> beg bol) (< beg start))
                         (and (< beg start)
                              (> end (max (point-min) (1- bol))))))
              (user-error "Edit only the filename, or delete complete rows")))
          (setq done (or (= (forward-line 1) 1) (> (point) end))))))))

(defun minifiles--constrain-point ()
  "Keep point on the editable name in every Evil state."
  (when (< (point) (nth 2 (minifiles--line)))
    (goto-char (nth 2 (minifiles--line)))))

(defun minifiles--prepare-edit ()
  "Restore edit protection and constrain point before each command.
Emacs removes modification hooks that signal an error."
  (add-hook 'before-change-functions #'minifiles--before-change nil t)
  (minifiles--constrain-point))

(defun minifiles--post-command ()
  ;; Native notifications can arrive after a later counted navigation has
  ;; already selected its destination.  They are not new user navigation.
  (when (and minifiles--session (not minifiles--rendering))
    (cond
     ;; Sibling make-frame-visible events steal focus after go-out; reclaim
     ;; while the post-show guard is active instead of adopting the thief.
     ((and (eq this-command 'handle-switch-frame)
           (eq (car-safe minifiles--pending-focus) minifiles--session))
      (minifiles--reclaim-focus minifiles--session
                                (cdr minifiles--pending-focus)))
     ((eq this-command 'handle-switch-frame) nil)
     ;; While reclaim is pending, the selected buffer may still be the old
     ;; column; do not let its default-directory overwrite the new focus.
     ((eq (car-safe minifiles--pending-focus) minifiles--session)
      (minifiles--constrain-point))
     (t
      (minifiles--constrain-point)
      (let* ((session minifiles--session)
             (index (cl-position default-directory (minifiles--session-branch session) :test #'equal))
             (changed-focus (and index (/= index (minifiles--session-focus session)))))
        (when index (setf (minifiles--session-focus session) index))
        (when (or changed-focus
                  (not (equal minifiles--layout-tick (buffer-chars-modified-tick)))
                  (not (equal minifiles--last-point (point))))
          (setq minifiles--last-point (point))
          (let ((next (and index (nth (1+ index) (minifiles--session-branch session)))))
            (when (and next (not (equal (directory-file-name next)
                                       (ignore-errors (minifiles--current-path)))))
              (setf (minifiles--session-branch session)
                    (cl-subseq (minifiles--session-branch session) 0 (1+ index)))
              (setq changed-focus t)))
          (when (or changed-focus
                    (not (equal minifiles--layout-tick (buffer-chars-modified-tick)))
                    (minifiles--session-preview session))
            (minifiles--show session))
          ;; Evil motions such as j/k, gg, and G move point without always
          ;; producing a window-scroll event.  Refresh the lazy artwork after
          ;; mini.files has reconciled focus/layout so the viewport is current.
          (minifiles--visible-avatars)))))))

(defun minifiles--resize (frame)
  (unless minifiles--rendering
    (let ((size (cons (frame-pixel-width frame) (frame-pixel-height frame))))
      (dolist (session minifiles--sessions)
        (cond
         ((minifiles--session-suspended session) nil)
         ((and (minifiles--session-owner session)
               (eq frame (minifiles--session-parent session))
               (minifiles--session-column-windows session))
          (unless (equal (minifiles--internal-geometry session)
                         (minifiles--session-owner-geometry session))
            (minifiles--begin-layout session)
            (setf (minifiles--session-timer-kind session) 'layout
                  (minifiles--session-timer session)
                  (run-with-idle-timer 0.1 nil #'minifiles--run-layout session
                                       (minifiles--session-layout-generation session)))))
         ((eq frame (minifiles--session-parent session))
          (unless (equal size (gethash frame minifiles--parent-sizes))
            (puthash frame size minifiles--parent-sizes)
            (minifiles--begin-layout session)
            (setf (minifiles--session-timer-kind session) 'layout
                  (minifiles--session-timer session)
                  (run-with-idle-timer 0.1 nil #'minifiles--run-layout session
                                       (minifiles--session-layout-generation session)))))
         ((and (not (minifiles--session-closing session))
               (memq frame (mapcar #'cdr (minifiles--session-frames session))))
          (let ((key (minifiles--frame-size-key frame))
                (applied (gethash frame minifiles--applied-sizes)))
            (unless (equal key applied)
              ;; Real font changes start a new generation.  Native echoes of
              ;; our own resize cannot restart the correction budget.
              (when (and applied (not (equal (nthcdr 2 key) (nthcdr 2 applied)))
                         (not (eq (minifiles--session-timer-kind session) 'layout)))
                (minifiles--begin-layout session))
              (minifiles--schedule-height-check session)))))))))

(defun minifiles--kill-query ()
  (or (not minifiles--session) (minifiles--session-closing minifiles--session)
      (progn (message "Close minifiles with q to resolve edits across all columns") nil)))

(defun minifiles--save-advice (original &rest args)
  "Route saves in directory buffers through synchronization only."
  (if (derived-mode-p 'minifiles-mode) (minifiles-synchronize)
    (apply original args)))

(defun minifiles--evil-write-advice (original beg end type file &optional bang)
  (if (not (derived-mode-p 'minifiles-mode))
      (funcall original beg end type file bang)
    (when (or beg end (and file (not (string-empty-p file))))
      (user-error "Use :w without a range or filename to synchronize minifiles"))
    (minifiles-synchronize)))

(defun minifiles-beginning-of-name ()
  "Move to the filename, after the concealed entry identity."
  (interactive)
  (goto-char (nth 2 (minifiles--line))))

(defun minifiles-insert-name-start (count)
  "Insert at the start of the name, after the concealed entry identity."
  (interactive "p")
  (goto-char (nth 2 (minifiles--line)))
  (evil-insert count))

(defun minifiles-rename-current ()
  "Rename the current Minifiles entry through the Jumper-aware rename path.

This is the Minifiles counterpart to `g r' in the DF Orderless Jumper picker.
It runs immediately so Jumper and House/Obsidian metadata stay current, rather
than turning the rename into an uncommitted inline edit."
  (interactive)
  (unless (derived-mode-p 'minifiles-mode)
    (user-error "No editable Minifiles column is active"))
  (when (minifiles--dirty-p minifiles--session)
    (user-error "Synchronize or reset pending Minifiles edits before renaming"))
  (let ((source (minifiles--current-path)))
    (unless (and source (file-exists-p source))
      (user-error "No existing file or directory is selected"))
    (let* ((old-name (file-name-nondirectory (directory-file-name source)))
           (new-name (read-string "Rename to: " old-name)))
      (dforderless-rename-path source new-name)
      (minifiles--refresh minifiles--session))))

(defvar minifiles-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-x C-s") #'minifiles-synchronize)
    (define-key map (kbd "C-c C-c") #'minifiles-synchronize)
    (define-key map (kbd "C-c C-k") #'minifiles-close)
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    map))

(define-derived-mode minifiles-mode fundamental-mode "minifiles"
  "Edit directory entries, then synchronize with =."
  (when (bound-and-true-p visual-line-mode) (visual-line-mode -1))
  (setq-local truncate-lines t
              word-wrap nil
              buffer-offer-save nil
              require-final-newline nil
              create-lockfiles nil
              mode-line-format nil
              header-line-format
              '(:eval (propertize
                       (format " %d %s%s%s" minifiles--distance
                               (or minifiles--title default-directory)
                               (if (buffer-modified-p) " *" "")
                               (if minifiles--display-sort
                                   (format " | sort: %s %s"
                                           (car minifiles--display-sort)
                                           (if (eq (cdr minifiles--display-sort) 'asc)
                                               "ascending" "descending"))
                                 ""))
                       'face (if (zerop minifiles--distance) 'bold 'default)))
              scroll-margin 0
              scroll-conservatively 101
              show-trailing-whitespace nil)
  (add-to-invisibility-spec 'minifiles-id)
  (add-hook 'before-change-functions #'minifiles--before-change nil t)
  (add-hook 'pre-command-hook #'minifiles--prepare-edit nil t)
  (add-hook 'after-change-functions #'minifiles--decorate nil t)
  (add-hook 'post-command-hook #'minifiles--post-command nil t)
  (add-hook 'window-scroll-functions #'minifiles--visible-avatars nil t)
  (add-hook 'kill-buffer-query-functions #'minifiles--kill-query nil t)
  (add-hook 'kill-buffer-hook #'minifiles--cancel-artwork nil t)
  (add-hook 'write-contents-functions (lambda () (minifiles-synchronize) t) nil t)
  (buffer-enable-undo)
  (hl-line-mode 1))

(defun minifiles-reveal-in-finder ()
  "Reveal the focused path in Finder, or its House icon for House folders."
  (interactive)
  (unless (eq system-type 'darwin)
    (user-error "Finder is only available on macOS"))
  (require 'house-avatar-ui nil t)
  (let* ((path (minifiles--current-path))
         (house-folder
          (and path (file-directory-p path)
               (fboundp 'my/house-avatar-ui--inside-root-p)
               (my/house-avatar-ui--inside-root-p path)))
         (icon (and house-folder
                    (fboundp 'my/house-avatar-ui-icon-for-folder)
                    (my/house-avatar-ui-icon-for-folder path)))
         (target (if house-folder icon path)))
    (unless (and target (or (file-exists-p target) (file-symlink-p target)))
      (when house-folder
        (user-error "No existing House icon found for %s" path))
      (user-error "No existing file or directory selected"))
    (call-process "/usr/bin/open" nil 0 nil "-R" target)))

(defun minifiles-open-or-reveal ()
  "Open file or reveal directory in Finder, or open House icon."
  (interactive)
  (let* ((path (minifiles--current-path))
         (is-dir (file-directory-p path))
         (in-house (and (fboundp 'my/house-avatar-ui--inside-root-p)
                        (my/house-avatar-ui--inside-root-p default-directory))))
    (cond
     ((not is-dir)
      (call-process "open" nil 0 nil path))
     (in-house
      (let ((icon (and (fboundp 'my/house-avatar-ui-icon-for-folder)
                       (my/house-avatar-ui-icon-for-folder path))))
        (if icon
            (call-process "open" nil 0 nil icon)
          (message "No icon found for %s" path))))
     (t
      (call-process "open" nil 0 nil "-R" path)))))

(defun minifiles--evil-setup ()
  (evil-set-initial-state 'minifiles-mode 'normal)
  (evil-declare-motion #'minifiles-beginning-of-name)
  (evil-add-command-properties #'minifiles-beginning-of-name :type 'exclusive)
  (evil-define-key* '(normal motion visual operator) minifiles-mode-map
    "0" #'minifiles-beginning-of-name "^" #'minifiles-beginning-of-name
    "g0" #'minifiles-beginning-of-name "g^" #'minifiles-beginning-of-name)
  (evil-define-key* 'normal minifiles-mode-map
    "j" #'evil-next-line "k" #'evil-previous-line
    "I" #'minifiles-insert-name-start
    (kbd "g r") #'minifiles-rename-current
    (kbd "g s") #'minifiles-change-sort
    "h" #'minifiles-go-out-plus "l" #'minifiles-go-in
    "H" #'minifiles-go-out "L" #'minifiles-go-in-plus
    (kbd "C-g") #'minifiles-close "=" #'minifiles-synchronize
    (kbd "SPC o o") #'minifiles-open-or-reveal
    (kbd "SPC o d") #'minifiles-reveal-in-finder
    (kbd "SPC o t") #'my-file-flow-open-house-sidebar
    (kbd "<right>") #'minifiles-mark-current
    (kbd "<left>") #'minifiles-unmark-current
    (kbd "<backspace>") #'minifiles-reset (kbd "DEL") #'minifiles-reset
    "@" #'minifiles-reveal-cwd "<" #'minifiles-trim-left ">" #'minifiles-trim-right
    "g?" #'minifiles-help "gp" #'minifiles-toggle-preview)
  (evil-define-key* 'visual minifiles-mode-map
    (kbd "<right>") #'minifiles-mark-current
    (kbd "<left>") #'minifiles-unmark-current)
  (evil-ex-define-cmd "minifiles" #'minifiles)
  (evil-ex-define-cmd "minifiles-buffer-replace" #'minifiles-buffer-replace)
  (advice-add 'evil-write :around #'minifiles--evil-write-advice)
  (advice-add 'evil-yank :around #'minifiles--evil-yank-advice)
  (advice-add 'evil-delete :around #'minifiles--evil-delete-advice))

(with-eval-after-load 'evil (minifiles--evil-setup))
(with-eval-after-load 'house-avatar-ui
  (advice-add 'my/house--refresh-avatar-consumers :after #'minifiles--refresh-icons)
  ;; If columns were decorated before House Dired finished loading (or before
  ;; this package was required), rebuild icons now that artwork is available.
  (when minifiles--sessions
    (minifiles--refresh-icons)))
(add-hook 'window-size-change-functions #'minifiles--resize)
(advice-add 'save-buffer :around #'minifiles--save-advice)

;;;###autoload
(defun minifiles ()
  "Open floating Miller columns at this buffer's `default-directory'."
  (interactive)
  (unless (display-graphic-p) (user-error "Minifiles floating columns require graphical Emacs"))
  (require 'nerd-icons nil t)
  (condition-case err
      (require 'house-avatar-ui nil t)
    (error (message "Minifiles: House artwork unavailable: %s" (error-message-string err))))
  (let* ((existing (cl-find-if (lambda (s)
                              (and (not (minifiles--session-owner s))
                                   (eq (selected-frame) (minifiles--session-parent s))))
                            minifiles--sessions))
         (session (or (and minifiles--session
                                 (not (minifiles--session-owner minifiles--session))
                                 minifiles--session) existing
                      (minifiles--new-session default-directory))))
    (unless (frame-live-p (minifiles--session-frame session))
      (condition-case err
          (progn
            (minifiles--buffer session (minifiles--session-anchor session))
            (setf (minifiles--session-frame session) (minifiles--make-frame session))
            (push session minifiles--sessions))
        (error (minifiles--dispose session) (signal (car err) (cdr err)))))
    (minifiles--show session)
    (make-frame-visible (minifiles--session-frame session))
    (minifiles--focus-frame (minifiles--session-frame session))))

;; Upgrade live sessions when reloading the earlier single-frame version.
(let ((size (length (minifiles--session-create))))
  (setq minifiles--sessions
        (mapcar
         (lambda (old)
           (if (= (length old) size) old
             (let ((new (apply #'record
                               (append (cl-loop for i below (length old) collect (aref old i))
                                       (make-list (- size (length old)) nil)))))
               (when (timerp (minifiles--session-timer new))
                 (cancel-timer (minifiles--session-timer new)))
               (dolist (buffer (buffer-list))
                 (with-current-buffer buffer
                   (when (eq minifiles--session old) (setq minifiles--session new))))
               new)))
         minifiles--sessions)))

;; A reload should also repair directory buffers created before visual-line
;; mode was disabled for minifiles.
(dolist (buffer (buffer-list))
  (with-current-buffer buffer
    (when (derived-mode-p 'minifiles-mode)
      (when (bound-and-true-p visual-line-mode) (visual-line-mode -1))
      (setq-local truncate-lines t word-wrap nil))))

;; Persistent owners save locations; runtime sessions never enter bookmarks.
(defvar-local minifiles--owner-id nil)
(defvar minifiles--owner-timer nil)
(defvar minifiles--restoring nil)
(defvar minifiles--route nil)
(defvar minifiles--owners nil)

(defun minifiles--snapshot (session)
  (list :version 1 :id (buffer-local-value 'minifiles--owner-id
                                          (minifiles--session-owner session))
        :anchor (minifiles--session-anchor session) :cwd (minifiles--session-cwd session)
        :branch (copy-sequence (minifiles--session-branch session))
        :focus (minifiles--focus-directory session) :preview (minifiles--session-preview session)
        :replace-on-open (minifiles--session-replace-on-open session)
        :views (mapcar
                (lambda (buffer)
                  (with-current-buffer buffer
                    (list default-directory (cadr (minifiles--line))
                          (save-excursion
                            (goto-char (min (point-max) (or minifiles--window-start 1)))
                            (cadr (minifiles--line))))))
                (minifiles--buffers session))))

(defun minifiles--nearest-directory (path)
  (unless (and (stringp path) (file-name-absolute-p path) (not (file-remote-p path)))
    (user-error "Invalid or remote minifiles location"))
  (let ((directory (minifiles--directory path)))
    (while (not (file-directory-p directory))
      (setq directory (file-name-directory (directory-file-name directory))))
    (unless (equal directory (minifiles--directory path))
      (message "Minifiles: %s vanished; using %s" path directory))
    directory))

(defun minifiles--owner-summary ()
  (unless (derived-mode-p 'minifiles-buffer-mode)
    (error "Refusing to write an owner summary into a directory buffer"))
  (let* ((inhibit-read-only t)
         (state (if minifiles--session (minifiles--snapshot minifiles--session)
                  minifiles--owner-state)))
    (setq default-directory (minifiles--nearest-directory (plist-get state :focus)))
    (erase-buffer)
    (set-buffer-modified-p nil)))

(defun minifiles--owner-after-show (session)
  (when (buffer-live-p (minifiles--session-owner session))
    (with-current-buffer (minifiles--session-owner session)
      (minifiles--owner-summary))))
(advice-add 'minifiles--show :after #'minifiles--owner-after-show)

(defun minifiles--owner-save (&rest _)
  (when minifiles--session
    (dolist (pair (minifiles--session-column-windows minifiles--session))
      (minifiles--internal-remember (cdr pair)))
    (dolist (frame (minifiles--all-frames minifiles--session))
      (when (frame-live-p frame) (minifiles--remember-view frame)))
    (setq minifiles--owner-state (minifiles--snapshot minifiles--session)))
  minifiles--owner-state)

(defun minifiles--owner-bookmark ()
  `((handler . minifiles-buffer-bookmark-handler)
    (minifiles-state . ,(minifiles--owner-save))))

(defun minifiles--restore-owner (state &optional name)
  (unless (and (listp state) (eq (plist-get state :version) 1)
               (stringp (plist-get state :id)))
    (user-error "Unsupported minifiles saved state"))
  (or (cl-find-if (lambda (buffer)
                    (equal (buffer-local-value 'minifiles--owner-id buffer)
                           (plist-get state :id))) (buffer-list))
      (let ((buffer (generate-new-buffer
                     (or name (concat "minifiles " (abbreviate-file-name
                                                    (plist-get state :anchor)))))))
        (with-current-buffer buffer
          (minifiles-buffer-mode)
          (setq minifiles--owner-id (plist-get state :id)
                minifiles--owner-state (copy-tree state))
          (minifiles--owner-summary))
        buffer)))

;;;###autoload
(defun minifiles-buffer-bookmark-handler (record)
  "Restore RECORD without creating frames before its final window is known."
  (set-buffer (minifiles--restore-owner (alist-get 'minifiles-state record))))

;;;###autoload
(defun minifiles-buffer-desktop-restore (_file name state)
  "Restore a Desktop owner NAME from location STATE."
  (minifiles--restore-owner state name))

(defun minifiles--owner-session ()
  (or minifiles--session
      (let* ((state minifiles--owner-state)
             (anchor (minifiles--nearest-directory (plist-get state :anchor)))
             (focus (minifiles--nearest-directory (plist-get state :focus)))
             (session (progn
                        ;; Before the first column decorate: Bufferlo/Desktop
                        ;; restore never went through `minifiles-buffer-visit'.
                        (minifiles--ensure-house-artwork)
                        (minifiles--new-session anchor)))
             (branch (delete-dups (mapcar #'minifiles--nearest-directory
                                          (plist-get state :branch)))))
        (unless (member focus branch) (setq branch (list focus)))
        (setf (minifiles--session-owner session) (current-buffer)
              (minifiles--session-cwd session) (minifiles--nearest-directory (plist-get state :cwd))
              (minifiles--session-branch session) branch
              (minifiles--session-focus session) (cl-position focus branch :test #'equal)
              (minifiles--session-preview session) (plist-get state :preview)
              (minifiles--session-replace-on-open session) (plist-get state :replace-on-open))
        (dolist (view (plist-get state :views))
          (when (and (not (file-remote-p (car view))) (file-directory-p (car view)))
            (let ((buffer (minifiles--buffer session (car view))))
              (with-current-buffer buffer
                (minifiles--select-entry buffer (expand-file-name (or (nth 2 view) "") default-directory))
                (setq minifiles--window-start (point))
                (minifiles--select-entry buffer (expand-file-name (or (nth 1 view) "") default-directory))))))
        (push session minifiles--sessions)
        (setq minifiles--session session))))

(defun minifiles--hide-owner (session &optional detach)
  (minifiles--begin-layout session)
  (setf (minifiles--session-suspended session) t)
  (let ((visible (minifiles--session-visible-buffers session)))
    (when (minifiles--session-column-windows session)
      (minifiles--internal-collapse session))
    (dolist (buffer visible)
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (when (derived-mode-p 'minifiles-mode)
            (minifiles--visible-avatars)))))
  (let ((minifiles--rendering t)
        (bufferlo-bookmark-frame-save-on-delete nil))
    (when (timerp (minifiles--session-timer session))
      (cancel-timer (minifiles--session-timer session)))
    (setf (minifiles--session-timer session) nil)
    (dolist (frame (minifiles--all-frames session))
      (when (frame-live-p frame)
        (minifiles--remember-view frame)
        (if detach (delete-frame frame t) (make-frame-invisible frame t))))
    (let ((minifiles--rendering nil))
      (dolist (buffer (minifiles--session-visible-buffers session))
        (when (buffer-live-p buffer)
          (with-current-buffer buffer (minifiles--visible-avatars)))))
    (setf (minifiles--session-visible-buffers session) nil)
    (when detach
      (setf (minifiles--session-frames session) nil
            (minifiles--session-frame session) nil
            (minifiles--session-parent session) nil
            (minifiles--session-owner-window session) nil
            (minifiles--session-target session) nil)))))

(defun minifiles--internal-panes-valid-p (session window)
  "Whether SESSION's recorded panes still display their directory buffers."
  (let ((panes (minifiles--session-column-windows session)))
    (and panes
         (memq window (mapcar #'cdr panes))
         (cl-every (lambda (pair)
                     (and (window-live-p (cdr pair))
                          (eq (window-buffer (cdr pair)) (car pair))))
                   panes))))

(defun minifiles--drop-stale-internal-panes (session anchor)
  "Forget SESSION panes replaced by a restored window tree.
Only remove panes that still display SESSION's own transient buffers."
  (let ((minifiles--rendering t))
    (dolist (window (minifiles--session-spacer-windows session))
      (when (and (window-live-p window) (not (eq window anchor))
                 (eq (window-buffer window) (minifiles--session-spacer-buffer session)))
        (delete-window window)))
    (dolist (pair (reverse (minifiles--session-column-windows session)))
      (let ((window (cdr pair)))
        (when (and (window-live-p window) (eq (window-buffer window) (car pair)))
          (minifiles--internal-remember window)
          (unless (eq window anchor) (delete-window window)))))
    (setf (minifiles--session-column-windows session) nil
          (minifiles--session-spacer-windows session) nil
          (minifiles--session-visible-buffers session) nil)))

(defun minifiles--remove-legacy-spacer-windows (frame)
  "Remove transient lower panes from an older owner layout in FRAME."
  (let ((minifiles--rendering t))
    (dolist (window (window-list frame 'no-minibuffer))
      (let ((buffer (window-buffer window)))
        (when (and (not (buffer-file-name buffer))
                   (string-match-p
                    "\\` ?\\*minifiles spacer\\*\\(?:<[0-9]+>\\)?\\'"
                    (buffer-name buffer)))
          (condition-case nil
              (delete-window window)
            (error nil)))))))

(defun minifiles--retire-owner-window (session old destination)
  "Remove OLD after SESSION's presentation moves to DESTINATION.
The collapsed presentation leaves the owner buffer in OLD.  Keeping that
pane lets a later selection move the explorer back to its obsolete location."
  (when (and (window-live-p old)
             (not (eq old destination))
             (eq (window-buffer old) (minifiles--session-owner session)))
    (let ((minifiles--rendering t))
      ;; A restored pane in the same frame supersedes the old explorer area.
      ;; In another frame, keep its window layout and restore a useful buffer.
      (when (eq (window-frame old) (window-frame destination))
        (condition-case nil
            (delete-window old)
          (error nil)))
      (when (window-live-p old)
        (let ((previous
               (cl-loop for (buffer . _) in (window-prev-buffers old)
                        when (and (buffer-live-p buffer)
                                  (not (eq buffer (minifiles--session-owner session)))
                                  (not (minifiles--transient-buffer-p buffer)))
                        return buffer)))
          (set-window-dedicated-p old nil)
          (set-window-buffer old (or previous (get-buffer-create "*scratch*"))))))))

(defun minifiles--attach-owner (window &optional focus)
  ;; Frame selection changes the current buffer.  Never wrap presentation or
  ;; focus transfer in with-current-buffer: its unwind can restore the owner
  ;; as current while the selected window is an editable directory column.
  (let* ((session (with-current-buffer (window-buffer window)
                    (minifiles--owner-session)))
         (old (minifiles--session-owner-window session)))
    (minifiles--remove-legacy-spacer-windows (window-frame window))
    (unless (and (eq window (minifiles--session-owner-window session))
                 (minifiles--internal-panes-valid-p session window)
                 (not (minifiles--session-suspended session)))
      (when (and (minifiles--session-column-windows session)
                 (not (eq window old)))
        (minifiles--hide-owner session t))
      (when (and (window-live-p old) (not (eq window old)))
        (minifiles--retire-owner-window session old window))
      (when (and (minifiles--session-column-windows session)
                 (eq window (minifiles--session-owner-window session)))
        (minifiles--drop-stale-internal-panes session window))
      (setf (minifiles--session-suspended session) nil
            (minifiles--session-parent session) (window-frame window)
            (minifiles--session-owner-window session) window)
      (minifiles--show session))
    (when focus (minifiles--select-focus session))))

(defun minifiles--owner-abandoned-p (session frame)
  "Whether SESSION's presentation was replaced within FRAME."
  (let ((anchor (minifiles--session-owner-window session)))
    (or (not (window-live-p anchor))
        (and (eq (window-frame anchor) frame)
             (not (memq (window-buffer anchor)
                        (mapcar #'car (minifiles--session-column-windows session))))))))

(defun minifiles--owner-update ()
  (when (timerp minifiles--owner-timer)
    (cancel-timer minifiles--owner-timer))
  (setq minifiles--owner-timer nil)
  (unless (or minifiles--restoring minifiles--route minifiles--rendering (active-minibuffer-window))
    (let* ((window (selected-window))
           (buffer (window-buffer window))
           (session (buffer-local-value 'minifiles--session buffer))
           (owner (if (with-current-buffer buffer (derived-mode-p 'minifiles-buffer-mode))
                      buffer (and session (minifiles--session-owner session)))))
      (dolist (s minifiles--sessions)
        (when (and (minifiles--session-owner s)
                   (not (eq owner (minifiles--session-owner s)))
                   (minifiles--session-column-windows s)
                   (minifiles--owner-abandoned-p s (selected-frame)))
          (minifiles--hide-owner s)))
      (when (eq owner buffer)
        (minifiles--attach-owner window)))))

(defun minifiles--owner-notify (&rest _)
  (unless (or (not minifiles--owners)
              minifiles--rendering (timerp minifiles--owner-timer))
    (setq minifiles--owner-timer (run-with-idle-timer 0.05 nil #'minifiles--owner-update))))

(defun minifiles--owner-parent-deleted (frame)
  (unless minifiles--rendering
    (dolist (session minifiles--sessions)
      (when (and (minifiles--session-owner session)
                 (eq frame (minifiles--session-parent session)))
        (when (and minifiles--route (eq session (minifiles--route-session minifiles--route)))
          (setq minifiles--route nil))
        (minifiles--hide-owner session t)))))

(defun minifiles--file-target (session)
  (cond
   ((not (minifiles--session-owner session)) (minifiles--session-target session))
   ((and (minifiles--session-replace-on-open session)
         (not (minifiles--session-adapter session)))
    (setf (minifiles--session-target session) (minifiles--session-owner-window session)))
   (t
    (let* ((owner-window (minifiles--session-owner-window session))
           (preview (minifiles--session-preview-buffer session))
           (preview-window
            (and (not (minifiles--session-adapter session))
                 (minifiles--session-preview session)
                 (buffer-live-p preview)
                 (equal (minifiles--current-path)
                        (buffer-local-value 'minifiles--preview-path preview))
                 (let ((window (cdr (assq preview (minifiles--session-column-windows session)))))
                   (and (window-live-p window) (eq (window-buffer window) preview) window))))
           (target (or preview-window (minifiles--editable-file-window session)
                       (cl-find-if
                    (lambda (w) (and (not (memq w (mapcar #'cdr (minifiles--session-column-windows session))))
                                     (not (memq w (minifiles--session-spacer-windows session)))
                                     (not (window-dedicated-p w))
                                     (not (with-current-buffer (window-buffer w)
                                            (derived-mode-p 'minifiles-buffer-mode)))))
                    (window-list (window-frame owner-window) 'no-minibuffer)))))
      (setq target (or target
                       (let ((edge (or (cdr (car (last (minifiles--session-column-windows session))))
                                       owner-window)))
                         (condition-case nil (split-window edge nil 'right)
                           (error (split-window edge nil 'below))))))
      (setf (minifiles--session-target session) target)))))

(defun minifiles-buffer-focus ()
  "Focus this owner's Miller panes."
  (interactive)
  (minifiles--attach-owner (selected-window) t))

(defun minifiles-buffer-quit ()
  (interactive)
  (if minifiles--session (minifiles-close) (quit-window t)))

(defun minifiles-buffer-rename-current ()
  "Focus this owner's editable column, then rename its current entry."
  (interactive)
  (minifiles-buffer-focus)
  (minifiles-rename-current))

(defun minifiles--owner-kill-query ()
  (or (not minifiles--session)
      (not (minifiles--dirty-p minifiles--session))
      (let ((choice (read-char-choice "Pending edits: [s]ynchronize, [d]iscard, [c]ancel: " '(?s ?d ?c))))
        (or (= choice ?d)
            (and (= choice ?s) (minifiles-synchronize))))))

(defun minifiles--owner-killed ()
  (when (and minifiles--route (eq minifiles--session (minifiles--route-session minifiles--route)))
    (setq minifiles--route nil))
  (setq minifiles--owners (delq (current-buffer) minifiles--owners))
  (when minifiles--session (minifiles--dispose minifiles--session)))

(defvar desktop-save-buffer)
(defvar bookmark-make-record-function)

(define-derived-mode minifiles-buffer-mode special-mode "Minifiles owner"
  "Persistent home for editable directory panes."
  (cl-pushnew (current-buffer) minifiles--owners)
  (setq-local bookmark-make-record-function #'minifiles--owner-bookmark)
  (setq-local desktop-save-buffer #'minifiles--owner-save)
  (add-hook 'kill-buffer-query-functions #'minifiles--owner-kill-query nil t)
  (add-hook 'kill-buffer-hook #'minifiles--owner-killed nil t))
(define-key minifiles-buffer-mode-map (kbd "RET") #'minifiles-buffer-focus)
(with-eval-after-load 'evil
  (evil-set-initial-state 'minifiles-buffer-mode 'motion)
  (evil-define-key* 'motion minifiles-buffer-mode-map
    (kbd "RET") #'minifiles-buffer-focus
    (kbd "g r") #'minifiles-buffer-rename-current))  ; q unbound — Evil macro recording restored
(add-hook 'post-command-hook #'minifiles--owner-notify)
(add-hook 'window-selection-change-functions #'minifiles--owner-notify)
(add-hook 'window-buffer-change-functions #'minifiles--owner-notify)
(add-hook 'delete-frame-functions #'minifiles--owner-parent-deleted)

;;;###autoload
(defun minifiles-buffer-visit (directory)
  "Open DIRECTORY in its own persistent Minifiles buffer.
Unlike `minifiles-buffer', this always visits DIRECTORY in a fresh owner
buffer instead of refocusing whichever owner buffer happens to be current."
  (interactive "D")
  (require 'nerd-icons nil t)
  (require 'house-avatar-ui nil t)
  (let* ((path (minifiles--nearest-directory directory))
         (state (list :version 1 :id (format "%s-%s" (float-time) (cl-incf minifiles--next-id))
                      :anchor path :cwd path :branch (list path) :focus path
                      :preview minifiles-preview)))
    (switch-to-buffer (minifiles--restore-owner state))
    (minifiles-buffer-focus)))

(defun minifiles--visit-tab-frame ()
  "Return an existing ordinary graphical frame for an external visit."
  (let ((frame (selected-frame)))
    (while (frame-parent frame) (setq frame (frame-parent frame)))
    (or (and (display-graphic-p frame)
             (not (eq (frame-parameter frame 'minibuffer) 'only)) frame)
        (cl-find-if (lambda (candidate)
                      (and (display-graphic-p candidate)
                           (eq (frame-visible-p candidate) t)
                           (not (frame-parent candidate))
                           (not (eq (frame-parameter candidate 'minibuffer) 'only))))
                    (frame-list))
        (user-error "No graphical Emacs window is available"))))

;;;###autoload
(defun minifiles-buffer-visit-tab (path)
  "Browse PATH in a fresh persistent Minifiles buffer in a new tab.
Files and directories are selected in their parent directory.
Use an existing graphical frame and preserve its previous tab."
  (interactive "fOpen in Minifiles tab: ")
  (unless (and (stringp path) (file-name-absolute-p path)
               (not (file-remote-p path)) (file-exists-p path))
    (user-error "Minifiles target does not exist or is not a local absolute path"))
  (require 'tab-bar)
  (let* ((path (directory-file-name (expand-file-name path)))
         (directory (file-name-directory path))
         (frame (minifiles--visit-tab-frame))
         (tab-bar-new-tab-choice "*scratch*"))
    (select-frame-set-input-focus frame)
    (tab-bar-new-tab)
    (minifiles-buffer-visit directory)
    (unless (equal path directory)
      (unless (minifiles--select-entry (current-buffer) path)
        (user-error "Could not select %s in Minifiles" path))
      (set-window-point (selected-window) (point)))
    (tab-bar-rename-tab (file-name-nondirectory
                         (if (file-directory-p path) path
                           (directory-file-name directory))))
    (raise-frame frame)))

;;;###autoload
(defun minifiles-buffer ()
  "Open a persistent owner at `default-directory', with internal columns."
  (interactive)
  (if (derived-mode-p 'minifiles-buffer-mode)
      (minifiles-buffer-focus)
    (minifiles-buffer-visit default-directory)))

;;;###autoload
(defun minifiles-buffer-replace ()
  "Open internal Miller columns whose file selections replace the explorer.
Like `minifiles-buffer', retain a persistent owner, but open files in its
window instead of a separate pane.  Switching back to the owner restores
the columns.  The choice is also preserved in bookmarks and Desktop saves."
  (interactive)
  (unless (and minifiles--session (minifiles--session-owner minifiles--session)
               (not (minifiles--session-adapter minifiles--session)))
    (minifiles-buffer))
  (when (derived-mode-p 'minifiles-buffer-mode)
    (minifiles-buffer-focus))
  (setf (minifiles--session-replace-on-open minifiles--session) t))


;; Buffer pickers run in the normal owner window, including their interactive
;; argument readers.  Snipe spans several commands, so its route outlives the
;; command which creates the menu.
(cl-defstruct (minifiles--route (:constructor minifiles--route-create))
  session column window menu directory)
(defvar minifiles--route nil)
(defvar minifiles--routing nil)
(defvar minifiles--routed-command nil)
(defconst minifiles--frame-save-commands
  '(bufferlo-bookmark-frame-save bufferlo-bookmark-frame-save-current
    bufferlo-bm-frame-save bufferlo-bm-frame-save-curr))
(defvar minifiles--buffer-commands
  '(bufferlo-bookmark-frame-save bufferlo-bookmark-frame-save-current
    bufferlo-bm-frame-save bufferlo-bm-frame-save-curr
    switch-to-buffer switch-to-buffer-other-window switch-to-buffer-other-frame
    next-buffer previous-buffer
    bufferlo-switch-to-buffer bufferlo-switch-to-scratch-buffer
    bufferlo-switch-to-local-scratch-buffer bufferlo-find-buffer-switch
    bufferlo-snipe consult-buffer consult-buffer-other-window
    consult-buffer-other-frame consult-buffer-other-tab)
  "Commands whose interactive context should be the persistent owner.
Client packages may `add-to-list' their own commands here, for example any
picker that must never render directly inside a narrow Minifiles column.")

(defun minifiles--column-session ()
  "Return the persistent session owning the selected directory column."
  (let* ((window (selected-window))
         (buffer (window-buffer window))
         (session (buffer-local-value 'minifiles--session buffer)))
    (and (not minifiles--rendering) (not minifiles--routing)
         session (not (minifiles--session-closing session))
         (buffer-live-p (minifiles--session-owner session))
         (with-current-buffer buffer (derived-mode-p 'minifiles-mode))
         (if (minifiles--session-owner session)
             (memq window (mapcar #'cdr (minifiles--session-column-windows session)))
           (memq (window-frame window) (minifiles--all-frames session)))
         session)))

(defun minifiles--route-owner-window (session)
  "Resolve SESSION's owner pane, even while it displays a directory."
  (let ((owner (minifiles--session-owner session))
        (parent (minifiles--session-parent session))
        (window (minifiles--session-owner-window session)))
    (unless (and (window-live-p window) (eq (window-frame window) parent)
                 (or (eq (window-buffer window) owner)
                     (memq window (mapcar #'cdr (minifiles--session-column-windows session)))))
      (setq window (and (frame-live-p parent) (get-buffer-window owner parent))))
    (unless (and (window-live-p window) (not (window-minibuffer-p window)))
      (user-error "Redisplay the minifiles owner before switching buffers"))
    (setf (minifiles--session-owner-window session) window)
    window))

(defun minifiles--route-begin (session)
  (let* ((window (minifiles--route-owner-window session))
         (column (selected-window))
         (path (buffer-local-value 'default-directory (window-buffer column)))
         (index (cl-position path (minifiles--session-branch session) :test #'equal))
         (route (minifiles--route-create :session session :column column
                                         :window window :directory path)))
    (when index (setf (minifiles--session-focus session) index))
    (setq minifiles--route route)
    (minifiles--hide-owner session)
    (minifiles--focus-frame (window-frame window))
    (select-window window)
    ;; Relative pickers read `default-directory' after this switch.  Keep it
    ;; aligned with the column the user invoked from; the owner summary can
    ;; otherwise still carry a stale focus path from the previous show.
    (with-current-buffer (window-buffer window)
      (setq default-directory (file-name-as-directory (expand-file-name path))))
    route))

(defun minifiles--route-finish (route &optional cancel)
  "Finish ROUTE, returning to its column only after CANCEL."
  (when (eq route minifiles--route)
    (setq minifiles--route nil)
    (let* ((session (minifiles--route-session route))
           (window (minifiles--route-window route))
           (owner (minifiles--session-owner session)))
      (if (and cancel (not (minifiles--session-closing session))
               (window-live-p window) (eq (window-buffer window) owner))
          (progn
            (minifiles--focus-frame (window-frame window))
            (select-window window)
            (minifiles--attach-owner window t))
        (minifiles--owner-update)))))

(defun minifiles--route-pre-command ()
  "Dispatch known pickers before Emacs evaluates their interactive form."
  (when (and (not minifiles--route)
             (memq this-command minifiles--buffer-commands)
             (minifiles--column-session))
    (setq minifiles--routed-command this-command
          this-command #'minifiles--route-command)))

(defvar minifiles--route-async-buffer nil
  "Buffer that keeps the current route open past `call-interactively'.
Routed commands whose UI outlives the call itself -- a Bufferlo Snipe menu,
or a persistent picker workspace such as a live-search or fd/Wdired query --
should set this variable to that surviving buffer while they run.
`minifiles--route-command' then defers finishing the route until that buffer
is killed instead of immediately after the command returns.  Client packages
never need to bind this variable themselves; `minifiles--route-command'
already binds it fresh around every routed call.")

(defun minifiles--route-menu-killed ()
  ;; Normal selection kills the menu before switching.  Defer this fallback
  ;; so the selection/cancel advice can complete the route first.
  (when (and minifiles--route
             (eq (current-buffer) (minifiles--route-menu minifiles--route)))
    (let ((route minifiles--route))
      (run-with-timer 0 nil (lambda () (minifiles--route-finish route t))))))

(defun minifiles--route-command (&optional record-flag keys)
  (interactive)
  (let* ((command minifiles--routed-command)
         (session (or (minifiles--column-session) (user-error "Column is no longer available")))
         (route (minifiles--route-begin session))
         (minifiles--routing t)
         (minifiles--route-async-buffer nil)
         (this-command command)
         (real-this-command command)
         success asynchronous)
    (unwind-protect
        (progn
          (call-interactively command record-flag keys)
          (when (eq command 'bufferlo-snipe)
            (setq minifiles--route-async-buffer
                  (cl-find-if
                   (lambda (buffer)
                     (and (eq (buffer-local-value 'major-mode buffer) 'bufferlo-snipe-mode)
                          (eq (buffer-local-value 'bufferlo-snipe--origin-window buffer)
                              (minifiles--route-window route))))
                   (buffer-list))))
          (when (buffer-live-p minifiles--route-async-buffer)
            (setf (minifiles--route-menu route) minifiles--route-async-buffer)
            (with-current-buffer minifiles--route-async-buffer
              (add-hook 'kill-buffer-hook #'minifiles--route-menu-killed nil t))
            (setq asynchronous t))
          (setq success t))
      (unless asynchronous
        (minifiles--route-finish route
                                 (or (not success)
                                     (memq command minifiles--frame-save-commands)))))))

(defun minifiles--route-call-interactively (original command &optional record-flag keys)
  "Also route commands invoked through M-x or Lisp, before reading arguments."
  (if (and (not minifiles--route)
           (memq command minifiles--buffer-commands)
           (minifiles--column-session))
      (let ((minifiles--routed-command command))
        (minifiles--route-command record-flag keys))
    (funcall original command record-flag keys)))

(defun minifiles--route-switch (original &rest arguments)
  "Fallback for direct Lisp `switch-to-buffer' calls in an owned column."
  (let ((session (and (not minifiles--route) (minifiles--column-session))))
    (if (not session) (apply original arguments)
      (let ((route (minifiles--route-begin session))
            (minifiles--routing t) success)
        (unwind-protect
            (prog1 (apply original arguments) (setq success t))
          (minifiles--route-finish route (not success)))))))

(defun minifiles--route-snipe-open (original &rest arguments)
  (let ((route (and minifiles--route
                    (eq (current-buffer) (minifiles--route-menu minifiles--route))
                    minifiles--route))
        success)
    (unwind-protect
        (prog1 (apply original arguments) (setq success t))
      (when route
        (unless success
          (when (buffer-live-p (minifiles--route-menu route))
            (with-current-buffer (minifiles--route-menu route)
              (bufferlo-snipe-close nil))))
        (minifiles--route-finish route (not success))))))

(defun minifiles--route-snipe-close (original &optional restore-origin)
  (let ((route (and restore-origin minifiles--route
                    (eq (current-buffer) (minifiles--route-menu minifiles--route))
                    minifiles--route)))
    (unwind-protect (funcall original restore-origin)
      (when route (minifiles--route-finish route t)))))

(add-hook 'pre-command-hook #'minifiles--route-pre-command)
(advice-add 'call-interactively :around #'minifiles--route-call-interactively)
(advice-add 'switch-to-buffer :around #'minifiles--route-switch)
(with-eval-after-load 'bufferlo-snipe
  (advice-add 'bufferlo-snipe--open-entry :around #'minifiles--route-snipe-open)
  (advice-add 'bufferlo-snipe-close :around #'minifiles--route-snipe-close))

(defvar minifiles--restoring nil)

(defun minifiles--bufferlo-frame-save (original &rest arguments)
  "Save the owner frame when a frame save is called from a column."
  (if-let ((session (minifiles--column-session)))
      (with-selected-window (minifiles--route-owner-window session)
        (apply original arguments))
    (apply original arguments)))

(defun minifiles--bufferlo-tab-make (original &rest arguments)
  "Serialize one owner pane instead of its transient directory panes."
  (let* ((sessions (cl-remove-if-not
                    (lambda (session)
                      (and (minifiles--session-owner session)
                           (memq (minifiles--session-owner-window session) (window-list))
                           (minifiles--session-column-windows session)))
                    minifiles--sessions))
         (selected-session (cl-find-if
                            (lambda (session)
                              (memq (selected-window)
                                    (mapcar #'cdr (minifiles--session-column-windows session))))
                            sessions))
         (minifiles--restoring t)
         (minifiles--quiet-focus t)
         (frame (selected-frame))
         (saved-buffer-list (frame-parameter frame 'buffer-list))
         (owners (cl-loop for window in (window-list)
                          for buffer = (window-buffer window)
                          when (with-current-buffer buffer
                                 (derived-mode-p 'minifiles-buffer-mode))
                          collect buffer))
         (bufferlo-bookmark-buffers-exclude-filters
          (cons "\\` ?\\*minifiles\\(?::\\| spacer\\| preview\\| help\\| recovery\\| synchronization\\)"
                bufferlo-bookmark-buffers-exclude-filters)))
    (unwind-protect
        (progn
          (dolist (session sessions)
            (minifiles--owner-save-session session)
            (minifiles--hide-owner session))
          (set-frame-parameter
           frame 'buffer-list
           (delete-dups
            (append owners (mapcar #'minifiles--session-owner sessions)
                    (cl-remove-if
                     (lambda (buffer)
                       (or (not (buffer-live-p buffer))
                           (with-current-buffer buffer (derived-mode-p 'minifiles-mode))
                           (cl-some (lambda (session)
                                      (eq buffer (minifiles--session-spacer-buffer session)))
                                    minifiles--sessions)))
                     saved-buffer-list))))
          (let ((record (apply original arguments)))
            (dolist (owner owners)
              (when-let ((session (buffer-local-value 'minifiles--session owner)))
                (let ((replacements
                       (mapcar (lambda (buffer) (cons (buffer-name buffer) (buffer-name owner)))
                               (minifiles--buffers session))))
                  (when (buffer-live-p (minifiles--session-spacer-buffer session))
                    (push (cons (buffer-name (minifiles--session-spacer-buffer session))
                                (buffer-name owner)) replacements))
                  (when replacements
                    (bufferlo--ws-replace-buffer-names (alist-get 'window record) replacements)))))
            record))
      (set-frame-parameter frame 'buffer-list saved-buffer-list)
      (dolist (session sessions)
        (let ((window (minifiles--session-owner-window session)))
          (when (and (window-live-p window)
                     (eq (window-buffer window) (minifiles--session-owner session)))
            (minifiles--attach-owner window))))
      (when selected-session (minifiles--select-focus selected-session)))))

(defun minifiles--bufferlo-frame-make (original &rest arguments)
  "Collapse the active owner before Bufferlo snapshots its tabs."
  (let* ((sessions (cl-remove-if-not
                    (lambda (session)
                      (and (minifiles--session-owner session)
                           (memq (minifiles--session-owner-window session) (window-list))
                           (minifiles--session-column-windows session)))
                    minifiles--sessions))
         (selected-session (cl-find-if
                            (lambda (session)
                              (memq (selected-window)
                                    (mapcar #'cdr (minifiles--session-column-windows session))))
                            sessions))
         (minifiles--restoring t)
         (minifiles--quiet-focus t))
    (unwind-protect
        (progn
          (dolist (session sessions)
            (minifiles--owner-save-session session)
            (minifiles--hide-owner session))
          (apply original arguments))
      (dolist (session sessions)
        (let ((window (minifiles--session-owner-window session)))
          (when (and (window-live-p window)
                     (eq (window-buffer window) (minifiles--session-owner session)))
            (minifiles--attach-owner window))))
      (when selected-session (minifiles--select-focus selected-session)))))

(defun minifiles--owner-save-session (session)
  (when (buffer-live-p (minifiles--session-owner session))
    (with-current-buffer (minifiles--session-owner session)
      (minifiles--owner-save))))

(defun minifiles--transient-buffer-p (buffer)
  "Whether BUFFER is presentation state that must not be persisted."
  (and (buffer-live-p buffer)
       (or (with-current-buffer buffer (derived-mode-p 'minifiles-mode))
           (string-match-p
            "\\` ?\\*minifiles\\(?::\\| spacer\\| preview\\| help\\| recovery\\| synchronization\\)"
            (buffer-name buffer)))))

(defvar minifiles--desktop-save-idle nil
  "Idle seconds at the last idle-time desktop save that restored owner panes.")

(defun minifiles--desktop-auto-save-set-timer (original &rest arguments)
  "Ignore window changes made by restoring panes after an idle desktop save.
An idle timer created after that much idle time fires at once, so each
restore would otherwise trigger another auto-save in a tight loop."
  (let ((idle (current-idle-time)))
    (if (and idle minifiles--desktop-save-idle
             (>= (float-time idle) minifiles--desktop-save-idle))
        nil
      (setq minifiles--desktop-save-idle nil)
      (apply original arguments))))

(defun minifiles--desktop-save (original &rest arguments)
  "Save owner panes in Desktop frame state, then restore live presentations."
  (let* ((sessions (cl-remove-if-not #'minifiles--session-column-windows
                                      (cl-remove-if-not #'minifiles--session-owner
                                                        minifiles--sessions)))
         (selected-session (cl-find-if
                            (lambda (session)
                              (memq (selected-window)
                                    (mapcar #'cdr (minifiles--session-column-windows session))))
                            sessions))
         (minifiles--restoring t)
         (minifiles--quiet-focus t)
         previous frame-lists)
    (when-let ((idle (and sessions (current-idle-time))))
      (setq minifiles--desktop-save-idle (float-time idle)))
    (unwind-protect
        (progn
          (dolist (session sessions)
            (minifiles--owner-save-session session)
            (minifiles--hide-owner session)
            (when-let ((window (minifiles--session-owner-window session)))
              (when (window-live-p window)
                (push (cons window (window-prev-buffers window)) previous)
                (set-window-prev-buffers
                 window (cl-remove-if (lambda (entry)
                                        (minifiles--transient-buffer-p (car entry)))
                                      (window-prev-buffers window)))))
            (when-let ((frame (minifiles--session-parent session)))
              (unless (assq frame frame-lists)
                (push (cons frame (frame-parameter frame 'buffer-list)) frame-lists))
              (set-frame-parameter
               frame 'buffer-list
               (cons (minifiles--session-owner session)
                     (cl-remove-if #'minifiles--transient-buffer-p
                                   (frame-parameter frame 'buffer-list))))))
          (apply original arguments))
      (dolist (pair previous)
        (when (window-live-p (car pair))
          (set-window-prev-buffers (car pair) (cdr pair))))
      (dolist (pair frame-lists)
        (when (frame-live-p (car pair))
          (set-frame-parameter (car pair) 'buffer-list (cdr pair))))
      (dolist (session sessions)
        (let ((window (minifiles--session-owner-window session)))
          (when (and (window-live-p window)
                     (eq (window-buffer window) (minifiles--session-owner session)))
            (minifiles--attach-owner window))))
      (when selected-session (minifiles--select-focus selected-session)))))

(defun minifiles--legacy-column-names (tree)
  "Find transient directory buffer names in a saved window TREE."
  (when (consp tree)
    (if (and (eq (car tree) 'buffer) (stringp (cadr tree))
             (string-match-p "\\`\\*minifiles: " (cadr tree)))
        (list (cadr tree))
      (append (minifiles--legacy-column-names (car tree)) (minifiles--legacy-column-names (cdr tree))))))

(defun minifiles--repair-column-bookmark (bookmark)
  "Recover location-only owners from old column-only BOOKMARK records.
Operate on a copy; never rewrite the user's saved bookmark file."
  (let ((copy (copy-tree bookmark)) repaired)
    (dolist (tab (alist-get 'tabs copy))
      (dolist (name (delete-dups (minifiles--legacy-column-names (alist-get 'window tab))))
        (when (and (not (cadr (assoc name (alist-get 'buffer-bookmarks tab))))
                   (string-match "\\`\\*minifiles: \\(.*\\)\\*\\(?:<[0-9]+>\\)?\\'" name))
          (let* ((path (minifiles--nearest-directory (expand-file-name (match-string 1 name))))
                 (owner-name (concat "minifiles " (abbreviate-file-name path)))
                 (state (list :version 1 :id (concat "legacy-bufferlo-"
                                                    (secure-hash 'sha1 (format "%S:%s" (car bookmark) name)))
                              :anchor path :cwd path :branch (list path) :focus path
                              :preview nil)))
            (setf (alist-get 'buffer-bookmarks tab)
                  (assoc-delete-all name (alist-get 'buffer-bookmarks tab))
                  (alist-get 'buffer-list tab)
                  (delete name (alist-get 'buffer-list tab)))
            (push (list owner-name
                        (list owner-name '(handler . minifiles-buffer-bookmark-handler)
                              (cons 'minifiles-state state)))
                  (alist-get 'buffer-bookmarks tab))
            (cl-pushnew owner-name (alist-get 'buffer-list tab) :test #'equal)
            (bufferlo--ws-replace-buffer-names (alist-get 'window tab) (list (cons name owner-name)))
            (setq repaired t)
            (message "Minifiles: recovered an old column bookmark at %s" path)))))
    (when repaired
      ;; The obsolete child frame's tiny dimensions are not owner geometry.
      (setf (alist-get 'bufferlo--frame-geometry copy) nil))
    copy))

(defun minifiles--restore-visible-owners (frame)
  "Rebuild owners displayed in FRAME after its saved window tree is final."
  (when (frame-live-p frame)
    (minifiles--ensure-house-artwork)
    (with-selected-frame frame
      ;; Freeze the candidate set before rendering.  Transferring an existing
      ;; session can expose its owner in an old pane; that new owner pane must
      ;; not immediately transfer the presentation back again.
      (let ((seen (make-hash-table :test #'eq)) owners)
        (dolist (window (window-list frame 'no-minibuffer))
          (let ((buffer (window-buffer window)))
            (when (and (with-current-buffer buffer
                         (derived-mode-p 'minifiles-buffer-mode))
                       (not (gethash buffer seen)))
              (puthash buffer t seen)
              (push (cons buffer window) owners))))
        (dolist (pair (nreverse owners))
          (when (and (window-live-p (cdr pair))
                     (eq (window-buffer (cdr pair)) (car pair)))
            (minifiles--attach-owner (cdr pair))))))))

(defun minifiles--bufferlo-frame-restore (original bookmark &rest arguments)
  "Defer columns until Bufferlo has finished restoring its windows."
  (unwind-protect
      (let ((minifiles--restoring t) (minifiles--routing t))
        (apply original (minifiles--repair-column-bookmark bookmark) arguments))
    ;; An idle timer can remain pending indefinitely after bookmark loading,
    ;; and the selected Bufferlo pane need not be the minifiles owner.  Run a
    ;; one-shot check after the completed restore, in its destination frame.
    (let ((frame (selected-frame)))
      (run-with-timer 0 nil #'minifiles--restore-visible-owners frame))))

(declare-function bufferlo--ws-replace-buffer-names "bufferlo" (ws replace-alist))
(with-eval-after-load 'bufferlo
  (dolist (command '(bufferlo-bookmark-frame-save bufferlo-bookmark-frame-save-current
                     bufferlo--bookmark-frame-save))
    (advice-add command :around #'minifiles--bufferlo-frame-save))
  (advice-add 'bufferlo--bookmark-frame-make :around #'minifiles--bufferlo-frame-make)
  (advice-add 'bufferlo--bookmark-tab-make :around #'minifiles--bufferlo-tab-make)
  (advice-add 'bufferlo--bookmark-frame-handler :around #'minifiles--bufferlo-frame-restore)
  (add-hook 'bufferlo-bookmark-frame-handler-functions #'minifiles--owner-notify)
  (add-hook 'bufferlo-bookmark-tab-handler-functions #'minifiles--owner-notify))
(with-eval-after-load 'desktop
  (advice-add 'desktop-save :around #'minifiles--desktop-save)
  (advice-add 'desktop-auto-save-set-timer :around #'minifiles--desktop-auto-save-set-timer))
(add-hook 'minibuffer-exit-hook #'minifiles--owner-notify)


(defun minifiles--column-frame-p (frame)
  "Recognize disposable columns, including frames made before live reload."
  (and (frame-live-p frame)
       (or (frame-parameter frame 'minifiles-column)
           (cl-some (lambda (session) (memq frame (minifiles--all-frames session)))
                    minifiles--sessions))))

(defun minifiles--bufferlo-delete-column (original frame)
  "Columns never prompt for their own Bufferlo bookmark when deleted."
  (unless (minifiles--column-frame-p frame)
    (funcall original frame)))

(defun minifiles--bufferlo-active-owners (original &optional frames type)
  "Treat minifiles columns as their normal parent in bulk save/restore lists."
  (let ((owners (delete-dups
                 (delq nil
                       (mapcar (lambda (frame)
                                 (if (minifiles--column-frame-p frame)
                                     (frame-parameter frame 'parent-frame)
                                   frame))
                               (or frames (frame-list)))))))
    ;; Passing nil to Bufferlo means all frames, so don't call it with an
    ;; empty filtered list and inadvertently bring the columns back.
    (when owners (funcall original owners type))))

(with-eval-after-load 'bufferlo
  (advice-add 'bufferlo-bookmark--frame-save-on-delete :around #'minifiles--bufferlo-delete-column)
  (advice-add 'bufferlo--active-bookmarks :around #'minifiles--bufferlo-active-owners))

(provide 'minifiles)
;;; minifiles.el ends here
