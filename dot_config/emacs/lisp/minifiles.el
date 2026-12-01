;;; minifiles.el --- Floating editable Miller columns -*- lexical-binding: t; -*-

;; Directory buffers are desired state, not files.  Only `minifiles-synchronize'
;; writes to disk.  IDs are concealed TEXT so Evil registers and the kill ring
;; preserve identity even when they strip text properties.  Icons are overlays.

;;; Code:
(require 'cl-lib)
(require 'subr-x)

(declare-function evil-set-initial-state "evil-core" (mode state))
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function evil-ex-define-cmd "evil-ex" (cmd function))
(declare-function evil-next-line "evil-commands")
(declare-function evil-previous-line "evil-commands")
(declare-function evil-insert "evil-commands" (count &optional vcount skip-empty-lines))
(declare-function nerd-icons-icon-for-dir "nerd-icons" (dir &rest args))
(declare-function my/house-toggle-avatars "house-dired" ())
(declare-function my/house-dired--image-string "house-dired" (path))
(declare-function my/house-dired-icon-for-folder "house-dired" (folder))
(defvar my/house-dired-thumbnail-size)
(defvar my/house-show-avatars)
(defvar bufferlo-bookmark-frame-save-on-delete)

(defgroup minifiles nil "Floating editable directory columns." :group 'files)
(defcustom minifiles-width-focus 50 "Focused column width in characters."
  :type 'integer)
(defcustom minifiles-width-nofocus 15 "Other column width in characters."
  :type 'integer)
(defcustom minifiles-width-preview 25 "Preview width in characters."
  :type 'integer)
(defcustom minifiles-preview nil "Show a preview to the right of the branch."
  :type 'boolean)

(cl-defstruct (minifiles--entry (:constructor minifiles--entry-create))
  id path kind signature)
(cl-defstruct (minifiles--operation (:constructor minifiles--operation-create))
  kind source destination entry)
(cl-defstruct (minifiles--session (:constructor minifiles--session-create))
  anchor cwd target parent frame branch focus buffers baseline preview-buffer
  preview timer failure report closing frames)

(defvar minifiles--sessions nil)
(defvar minifiles--next-id 0 "Monotonic IDs prevent foreign-session pastes.")
(defvar minifiles--rendering nil)
(defvar minifiles--parent-sizes (make-hash-table :test 'eq :weakness 'key)
  "Last parent dimensions, to ignore notifications caused by child layouts.")
(defvar-local minifiles--session nil)
(defvar-local minifiles--decorating nil)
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
     :baseline (make-hash-table :test 'eql))))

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
              (setq-local minifiles--session session default-directory root)
              (minifiles--read-directory)
              (puthash root buffer (minifiles--session-buffers session))
              buffer)
          (error
           (with-current-buffer buffer (setq minifiles--session nil))
           (kill-buffer buffer)
           (signal (car err) (cdr err))))))))

(defun minifiles--read-directory ()
  "Read this column, assigning new identities to its entries."
  (let* ((inhibit-read-only t)
         (inhibit-modification-hooks t)
         (buffer-undo-list t)
         (baseline (minifiles--session-baseline minifiles--session))
         (files (directory-files default-directory t directory-files-no-dot-files-regexp))
         (saved-line (line-number-at-pos)))
    (when (cl-some (lambda (file) (string-match-p "[\n\r]" file)) files)
      (user-error "Directory contains a newline in a filename: %s" default-directory))
    (setq files
          (sort files (lambda (a b)
                        (let ((ad (file-directory-p a)) (bd (file-directory-p b)))
                          (if (eq ad bd) (string-lessp a b) ad)))))
    (erase-buffer)
    (dolist (path files)
      (let* ((id (cl-incf minifiles--next-id))
             (entry (minifiles--entry-create
                     :id id :path path :kind (minifiles--kind path)
                     :signature (minifiles--signature path))))
        (puthash id entry baseline)
        (insert (format "/%d %s%s\n" id (file-name-nondirectory path)
                        (if (file-directory-p path) "/" "")))))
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
                (when (and id (not (gethash id baseline)))
                  (user-error "Unknown or foreign entry ID %s in %s" id default-directory))
                (let* ((original (and id (gethash id baseline)))
                       (kind (if original (minifiles--entry-kind original)
                               (if (string-suffix-p "/" name) 'directory 'file))))
                  (when (and original (eq kind 'file) (string-suffix-p "/" name))
                    (user-error "Cannot turn a file into a directory by renaming: %s" name))
                  (push (list :id id :path (minifiles--name-path name default-directory)
                              :kind kind) rows))))
            (forward-line 1)))))
    (nreverse rows)))

(defun minifiles--operations (session)
  "Infer operations solely from SESSION's baseline and desired rows."
  (let ((claims (make-hash-table :test 'eql))
        (destinations (make-hash-table :test 'equal)) operations)
    (dolist (row (minifiles--scan session))
      (let ((id (plist-get row :id)) (path (plist-get row :path)))
        (when (gethash path destinations)
          (user-error "Multiple entries claim destination: %s" path))
        (puthash path t destinations)
        (if id (push row (gethash id claims))
          (push (minifiles--operation-create
                 :kind 'create :destination path
                 :entry (minifiles--entry-create :path path :kind (plist-get row :kind)))
                operations))))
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
    (sort operations
          (lambda (a b)
            (let ((ar (cl-position (minifiles--operation-kind a) '(create copy move delete)))
                  (br (cl-position (minifiles--operation-kind b) '(create copy move delete))))
              (if (= ar br)
                  (string-lessp (or (minifiles--operation-destination a) (minifiles--operation-source a))
                                (or (minifiles--operation-destination b) (minifiles--operation-source b)))
                (< ar br)))))))

(defun minifiles--inside-p (path directory)
  "Whether PATH is strictly below DIRECTORY, resolving existing symlinks."
  (file-in-directory-p path (file-name-as-directory directory)))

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
  ;; A nested create can depend on another directory create.  Other nested
  ;; operations around directory copies/moves/deletes are deliberately rejected
  ;; instead of guessing which version of a tree the user meant.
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
            (when (or (and directory-p src (minifiles--inside-p path src))
                      (and dst (minifiles--inside-p path dst)
                           (not (and directory-p (eq kind 'create)))))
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

(defun minifiles--confirm (session operations)
  "Show grouped OPERATIONS and confirm them for SESSION."
  (let ((buffer (get-buffer-create "*minifiles synchronization*"))
        (groups (make-hash-table :test 'equal)))
    (dolist (op operations)
      (push op (gethash (file-name-directory (or (minifiles--operation-source op)
                                                (minifiles--operation-destination op))) groups)))
    (with-current-buffer buffer
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert "Minifiles synchronization\n\nDeclining discards pending edits and refreshes.\n\n")
        (dolist (dir (sort (hash-table-keys groups) #'string-lessp))
          (insert dir "\n")
          (dolist (op (nreverse (gethash dir groups)))
            (insert "  " (minifiles--description op) "\n"))
          (insert "\n")))
      (special-mode))
    (setf (minifiles--session-report session) buffer)
    (minifiles--display-report session buffer)
    (unwind-protect
        (y-or-n-p "Apply these operations? (n discards edits and refreshes) ")
      (minifiles--show session))))

(defun minifiles--display-report (session buffer)
  "Show BUFFER in SESSION's own frame, preserving the original layout."
  (with-current-buffer buffer
    (setq-local minifiles--session session)
    (use-local-map (copy-keymap (current-local-map)))
    (local-set-key (kbd "q") #'minifiles--dismiss-report)
    (when (fboundp 'evil-define-key*)
      (evil-define-key* '(normal motion) (current-local-map) "q" #'minifiles--dismiss-report)))
  (dolist (column (minifiles--all-frames session))
    (minifiles--remember-view column)
    (when (and (frame-live-p column) (not (eq column (minifiles--session-frame session))))
      (make-frame-invisible column)))
  (let ((frame (minifiles--session-frame session)))
    (if (not (frame-live-p frame)) (display-buffer buffer)
      (let ((minifiles--rendering t))
        (select-frame-set-input-focus frame)
        (set-frame-size frame (min 100 (- (frame-width (minifiles--session-parent session)) 4))
                        (min 22 (- (frame-height (minifiles--session-parent session)) 4)))
        (delete-other-windows)
        (set-window-buffer (selected-window) buffer)
        (set-window-point (selected-window) (with-current-buffer buffer (point-min)))
        (select-frame-set-input-focus frame)))))

(defun minifiles--dismiss-report ()
  "Return from help or a recovery report to the explorer."
  (interactive)
  (minifiles--show minifiles--session))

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
      ('delete (move-file-to-trash source)))))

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
        (insert "\nEdits remain in the explorer. Inspect the filesystem, then use\n"
                "M-x minifiles-recover to refresh; this journal remains available.\n"))
      (special-mode))
    (minifiles--display-report session buffer)))

(defun minifiles--refresh (session &optional operations)
  "Reload SESSION, updating directory paths affected by OPERATIONS."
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
  "Confirm pending edits across all columns, apply them, and refresh."
  (interactive)
  (let* ((session (or minifiles--session (user-error "Not in minifiles")))
         (operations (minifiles--operations session)))
    (when (minifiles--session-failure session)
      (user-error "Previous synchronization failed; inspect *minifiles recovery*, then run minifiles-recover"))
    (minifiles--validate operations)
    (if (or (null operations) (not (minifiles--confirm session operations)))
        (progn (minifiles--refresh session) t)
      ;; Recheck after the confirmation: it may have been open for minutes.
      (minifiles--validate operations)
      (let (completed)
        (condition-case err
            (progn
              (dolist (op operations)
                (minifiles--execute-one op)
                (push op completed))
              (minifiles--refresh session operations)
              (message "Minifiles synchronized %d operations" (length operations))
              t)
          (error
           (minifiles--record-failure session operations completed err)
           (user-error "Synchronization failed: %s; edits and recovery journal retained"
                       (error-message-string err))))))))

(defun minifiles-recover ()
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
           (fboundp 'my/house-dired--inside-root-p)
           (my/house-dired--inside-root-p path)
           (file-directory-p path)
           (when-let ((image (my/house-dired--image-string
                             (my/house-dired-icon-for-folder path))))
             (concat image " ")))
      (when (fboundp 'nerd-icons-icon-for-file)
        (concat (if directory-p
                    (nerd-icons-icon-for-dir (file-name-nondirectory (directory-file-name path)))
                  (nerd-icons-icon-for-file (file-name-nondirectory path))) " "))
      (if directory-p "▸ " "· ")))

(defun minifiles--avatar-p (path directory-p)
  "Whether PATH is eligible for the shared House artwork."
  (and directory-p (bound-and-true-p my/house-show-avatars)
       (not (file-remote-p path))
       (fboundp 'my/house-dired--inside-root-p)
       (my/house-dired--inside-root-p path)))

(defun minifiles--visible-avatars (&rest _)
  "Load artwork only for rows fitting in displayed windows.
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
      (dolist (overlay overlays)
        (when-let ((path (overlay-get overlay 'minifiles-avatar-path)))
          (if (gethash overlay visible)
              (unless (overlay-get overlay 'minifiles-avatar-loaded)
                (let ((icon (condition-case nil (minifiles--icon path t)
                              (error nil))))
                  (overlay-put overlay 'before-string
                               (or icon (overlay-get overlay 'minifiles-placeholder)))
                  (overlay-put overlay 'minifiles-avatar-loaded t)))
            (when (overlay-get overlay 'minifiles-avatar-loaded)
              (overlay-put overlay 'before-string (overlay-get overlay 'minifiles-placeholder))
              (overlay-put overlay 'minifiles-avatar-loaded nil))))))))

(defun minifiles--decorate (&rest _)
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
              (unless (string-empty-p name)
                (let* ((path (or (and entry (minifiles--entry-path entry))
                                 (concat default-directory name)))
                       (directory-p (or (string-suffix-p "/" name)
                                        (and entry (eq (minifiles--entry-kind entry) 'directory))))
                       (avatar-p (minifiles--avatar-p path directory-p))
                       ;; Listing and editing must not open every artwork
                       ;; file.  Ordinary icons plus a height-only spacer are
                       ;; cheap; visible rows get their image after layout.
                       (height (and avatar-p
                                    (max 1 (or (bound-and-true-p my/house-dired-thumbnail-size) 32))))
                       (icon (let ((my/house-show-avatars nil))
                               (minifiles--icon path directory-p)))
                       (placeholder
                        (if (not height) icon
                          (concat
                           (propertize " " 'display
                                       `(space :width 0 :height
                                               ,(/ (float height) (max 1 (frame-char-height)))))
                           icon)))
                       (overlay (make-overlay start (line-end-position) nil t nil)))
                  (overlay-put overlay 'minifiles-decoration t)
                  (overlay-put overlay 'before-string placeholder)
                  (when avatar-p
                    (overlay-put overlay 'minifiles-avatar-path path)
                    (overlay-put overlay 'minifiles-placeholder placeholder)
                    (overlay-put overlay 'minifiles-row-pixels height))
                  (overlay-put overlay 'face (if directory-p 'font-lock-function-name-face 'default)))))
            (forward-line 1))))))
  (minifiles--visible-avatars))

(defun minifiles--refresh-icons (&rest _)
  (dolist (session minifiles--sessions)
    (dolist (buffer (minifiles--buffers session))
      (with-current-buffer buffer (minifiles--decorate)))
    (minifiles--show session)))

(defun minifiles--current-path ()
  (pcase-let* ((`(,id ,name ,_) (minifiles--line))
               (entry (and id (gethash id (minifiles--session-baseline minifiles--session)))))
    (cond (entry (minifiles--entry-path entry))
          ((not (string-empty-p name)) (minifiles--name-path name default-directory)))))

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
          (push parent (minifiles--session-branch session)))))
    (minifiles--show session)))

(defun minifiles--select-focus (session)
  "Commit SESSION's selected buffer after temporary buffer bindings unwind."
  (when (frame-live-p (minifiles--session-frame session))
    (select-frame-set-input-focus (minifiles--session-frame session))
    (select-window (frame-selected-window (minifiles--session-frame session)))))

(defun minifiles-go-out (&optional count)
  "Focus COUNT parent columns, stopping at the filesystem root."
  (interactive "p")
  (let ((session minifiles--session))
    (catch 'root
      (dotimes (_ (max 1 (or count 1)))
        (when (equal (minifiles--focus-directory session) "/") (throw 'root nil))
        (with-current-buffer (minifiles--buffer session (minifiles--focus-directory session))
          (minifiles--go-out-once))))
    (minifiles--select-focus session)))

(defun minifiles-go-out-plus (&optional count)
  "Focus COUNT parents and trim the branch to the right."
  (interactive "p")
  (let ((session minifiles--session))
    (minifiles-go-out count)
    (with-current-buffer (minifiles--buffer session (minifiles--focus-directory session))
      (minifiles-trim-right))
    (minifiles--select-focus session)))

(defun minifiles--go-in-once (&optional close)
  "Enter the selected directory or open its file; CLOSE closes after a file."
  (interactive)
  (let ((session minifiles--session) (path (minifiles--current-path)))
    (unless (and path (minifiles--exists-p path))
      (user-error "Synchronize new entries before opening them"))
    (if (file-directory-p path)
        (let ((directory (minifiles--directory path))
              (focus (minifiles--session-focus session)))
          (minifiles--buffer session directory)
          (unless (equal directory (nth (1+ focus) (minifiles--session-branch session)))
            (setf (minifiles--session-branch session)
                  (append (cl-subseq (minifiles--session-branch session) 0 (1+ focus))
                          (list directory))))
          (cl-incf (minifiles--session-focus session))
          (minifiles--show session)
          'directory)
      (let ((target (minifiles--session-target session)))
        (unless (window-live-p target) (user-error "The original file-opening window was closed"))
        (with-selected-window target (find-file path))
        (if close (minifiles-close)
          (when (frame-live-p (minifiles--session-frame session))
            (select-frame-set-input-focus (minifiles--session-frame session)))))
        'file)))

(defun minifiles-go-in (&optional close count)
  "Enter COUNT selected entries, stopping after a file; CLOSE closes on files."
  (interactive (list nil (prefix-numeric-value current-prefix-arg)))
  (let ((session minifiles--session))
    (catch 'done
      (dotimes (_ (max 1 (or count 1)))
        (when (eq (with-current-buffer
                      (minifiles--buffer session (minifiles--focus-directory session))
                    (minifiles--go-in-once close))
                  'file)
          (throw 'done nil))))
    (unless (minifiles--session-closing session) (minifiles--select-focus session))))

(defun minifiles-go-in-plus (&optional count)
  "Enter COUNT entries and close after opening a file."
  (interactive "p") (minifiles-go-in t count))

(defun minifiles-trim-right ()
  "Hide the branch after the current directory; keep its buffers and edits."
  (interactive)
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
         "g?  help    g p  toggle preview    C-c t i  toggle House avatars\n\n"
         "Use ordinary Evil edits: o/i to create or rename, dd to delete/cut,\n"
         "yy and p to copy. Copy or cut WHOLE lines, including concealed IDs.\n"
         "New names ending in / create directories; nested paths are supported.\n"
         "Hidden columns retain edits. = reviews every column together.\n"
         "Declining synchronization discards edits and refreshes. C-g keeps edits.\n"
         "Deletions go to trash. Overwrites and overlapping directory edits are rejected.\n"
         "After an execution failure, inspect *minifiles recovery* and use\n"
         "M-x minifiles-recover to reload actual state. Bookmarks are not provided.\n\n"
         "Press q to return to the explorer.\n"))
      (special-mode))
    (minifiles--display-report session buffer)))

(defun minifiles--dirty-p (session)
  (or (minifiles--session-failure session)
      (cl-some (lambda (buffer) (buffer-modified-p buffer)) (minifiles--buffers session))))

(defun minifiles--dispose (session)
  "Dispose all SESSION frames before killing their directory buffers."
  (setf (minifiles--session-closing session) t)
  (when (timerp (minifiles--session-timer session))
    (cancel-timer (minifiles--session-timer session)))
  (setq minifiles--sessions (delq session minifiles--sessions))
  ;; Killing a displayed buffer can implicitly delete its child frame and
  ;; run frame hooks.  Delete explicitly first, within the scoped binding.
  (let ((bufferlo-bookmark-frame-save-on-delete nil))
    (dolist (frame (minifiles--all-frames session))
      (when (frame-live-p frame) (delete-frame frame t)))
    (dolist (buffer (cons (minifiles--session-preview-buffer session) (minifiles--buffers session)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer (set-buffer-modified-p nil))
        (kill-buffer buffer)))))

(defun minifiles-close ()
  "Close this explorer, resolving pending edits explicitly."
  (interactive)
  (let* ((session minifiles--session)
         (choice (if (minifiles--dirty-p session)
                     (read-char-choice "Pending edits: [s]ynchronize, [d]iscard, [c]ancel: " '(?s ?d ?c))
                   ?d)))
    (when (or (= choice ?d) (and (= choice ?s) (minifiles-synchronize)))
      (minifiles--dispose session)
      (when (frame-live-p (minifiles--session-parent session))
        (select-frame-set-input-focus (minifiles--session-parent session)))
      (when (window-live-p (minifiles--session-target session))
        (select-window (minifiles--session-target session)))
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
  (when (and path (minifiles--exists-p path))
    (if (file-directory-p path) (minifiles--buffer session path)
      (let ((buffer (or (and (buffer-live-p (minifiles--session-preview-buffer session))
                             (minifiles--session-preview-buffer session))
                       (setf (minifiles--session-preview-buffer session)
                             (generate-new-buffer " *minifiles preview*")))))
        (with-current-buffer buffer
          (unless (equal path minifiles--preview-path)
            (let ((inhibit-read-only t))
              (erase-buffer)
              (insert-file-contents path nil 0 65536)
              (setq-local minifiles--preview-path path)
              (setq-local header-line-format (file-name-nondirectory path))
              (setq buffer-read-only t)
              (set-buffer-modified-p nil)
              (goto-char (point-min)))))
        buffer))))

(defun minifiles--make-frame (session)
  "Create one initially hidden column frame for SESSION."
  (make-frame `((parent-frame . ,(minifiles--session-parent session))
                (minibuffer . t) (fullscreen . nil)
                (name . "minifiles") (undecorated . t)
                (internal-border-width . 2) (child-frame-border-width . 2)
                (width . 50) (height . 12) (visibility . nil)
                (menu-bar-lines . 0) (tool-bar-lines . 0)
                (vertical-scroll-bars . nil) (horizontal-scroll-bars . nil)
                (left-fringe . 0) (right-fringe . 0)
                (no-other-frame . t) (desktop-dont-save . t))))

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

(defun minifiles--content-height (buffer row-height)
  "Estimate BUFFER's pixel height without decoding artwork."
  (with-current-buffer buffer
    (let ((pixels (* (max 1 (count-lines (point-min) (point-max))) row-height)))
      (dolist (overlay (overlays-in (point-min) (point-max)))
        (when-let ((height (overlay-get overlay 'minifiles-row-pixels)))
          (cl-incf pixels (max 0 (- height row-height)))))
      pixels)))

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

(defun minifiles--column-height (content chrome available)
  "Fit CONTENT and CHROME pixels inside AVAILABLE pixels."
  (max 1 (min available (+ content chrome))))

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

(defun minifiles--show (session)
  "Display independently sized sibling column frames for SESSION."
  (when (and (frame-live-p (minifiles--session-frame session))
             (not minifiles--rendering))
    (let* ((minifiles--rendering t)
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
      (dolist (frame (minifiles--all-frames session)) (minifiles--remember-view frame))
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
                 (with-selected-frame frame
                   (delete-other-windows)
                   (set-window-buffer (selected-window) buffer)
                   (with-current-buffer buffer
                     (when (derived-mode-p 'minifiles-mode)
                       (setq minifiles--layout-tick (buffer-chars-modified-tick)
                             minifiles--title (minifiles--column-title default-directory (= index start))
                             minifiles--distance distance))
                     (set-window-point (selected-window) (point))
                     (when minifiles--window-start
                       (set-window-start (selected-window)
                                         (min (point-max) minifiles--window-start) t)))
                   (modify-frame-parameters frame '((right-divider-width . 0) (bottom-divider-width . 0)
                                                    (left-fringe . 0) (right-fringe . 0)))
                   (let* ((pixels (min (- (frame-pixel-width parent) left 8) (* width char-width)))
                          ;; Establish the final width before measuring header
                          ;; and text; truncate-lines keeps filenames on one row.
                          (_ (minifiles--set-frame-pixels frame (max 1 pixels) (frame-pixel-height frame)))
                          (height (minifiles--window-height (selected-window) available-height)))
                     (minifiles--set-frame-pixels frame (max 1 pixels) height)
                     (set-frame-position frame left top)
                     (cl-incf left (+ (frame-pixel-width frame) gap))))
                 (when (eq buffer focused) (setq focus-frame frame))
                 (make-frame-visible frame)))
      (dolist (frame (minifiles--all-frames session))
        (when (and (frame-live-p frame) (not (memq frame visible)))
          (make-frame-invisible frame)))
      (when focus-frame
        (setf (minifiles--session-frame session) focus-frame)
        (when had-focus
          (select-frame-set-input-focus focus-frame)
          (select-window (frame-selected-window focus-frame))))
      (let ((minifiles--rendering nil))
        (dolist (buffer (minifiles--buffers session))
          (with-current-buffer buffer (minifiles--visible-avatars))))
      (minifiles--schedule-height-check session))))

(defun minifiles--schedule-height-check (session)
  "Check settled native geometry after headers and minibuffers redisplay."
  (when (timerp (minifiles--session-timer session))
    (cancel-timer (minifiles--session-timer session)))
  (setf (minifiles--session-timer session)
        (run-with-timer 0.05 nil #'minifiles--settle-height session)))

(defun minifiles--settle-height (session)
  "Correct SESSION only when a visible listing has the wrong native height."
  (setf (minifiles--session-timer session) nil)
  (when (and (not (minifiles--session-closing session))
             (frame-live-p (minifiles--session-parent session)))
    (let ((available (max 1 (- (frame-pixel-height (minifiles--session-parent session)) 26 8))))
      (when (cl-some
             (lambda (pair)
               (let ((frame (cdr pair)))
                 (and (frame-live-p frame) (eq (frame-visible-p frame) t)
                      (eq (window-buffer (frame-selected-window frame)) (car pair))
                      (> (abs (- (frame-pixel-height frame)
                                 (minifiles--window-height (frame-selected-window frame) available))) 1))))
             (minifiles--session-frames session))
        (minifiles--show session)))))

(defun minifiles--constrain-point ()
  (when (and (not (bound-and-true-p evil-insert-state-minor-mode))
             (< (point) (nth 2 (minifiles--line))))
    (goto-char (nth 2 (minifiles--line)))))

(defun minifiles--post-command ()
  (when (and minifiles--session (not minifiles--rendering))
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
          (minifiles--show session))))))

(defun minifiles--resize (frame)
  (unless minifiles--rendering
    (dolist (session minifiles--sessions)
      (when (and (not (minifiles--session-closing session))
                 (memq frame (mapcar #'cdr (minifiles--session-frames session))))
        (minifiles--schedule-height-check session)))
    (let ((size (cons (frame-pixel-width frame) (frame-pixel-height frame))))
      (unless (equal size (gethash frame minifiles--parent-sizes))
        (puthash frame size minifiles--parent-sizes)
        (dolist (session minifiles--sessions)
          (when (eq frame (minifiles--session-parent session))
            (when (timerp (minifiles--session-timer session))
              (cancel-timer (minifiles--session-timer session)))
            (setf (minifiles--session-timer session)
                  (run-with-idle-timer 0.1 nil #'minifiles--show session))))))))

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

(defun minifiles-insert-name-start (count)
  "Insert at the start of the name, after the concealed entry identity."
  (interactive "p")
  (goto-char (nth 2 (minifiles--line)))
  (evil-insert count))

(defvar minifiles-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-x C-s") #'minifiles-synchronize)
    (define-key map (kbd "C-c C-c") #'minifiles-synchronize)
    (define-key map (kbd "C-c C-k") #'minifiles-close)
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    map))

(define-derived-mode minifiles-mode fundamental-mode "minifiles"
  "Edit directory entries, then synchronize with =."
  (setq-local truncate-lines t
              buffer-offer-save nil
              require-final-newline nil
              create-lockfiles nil
              mode-line-format nil
              header-line-format
              '(:eval (propertize
                       (format " %d %s%s" minifiles--distance
                               (or minifiles--title default-directory)
                               (if (buffer-modified-p) " *" ""))
                       'face (if (zerop minifiles--distance) 'bold 'default)))
              scroll-margin 0
              scroll-conservatively 101
              show-trailing-whitespace nil)
  (add-to-invisibility-spec 'minifiles-id)
  (add-hook 'after-change-functions #'minifiles--decorate nil t)
  (add-hook 'post-command-hook #'minifiles--post-command nil t)
  (add-hook 'window-scroll-functions #'minifiles--visible-avatars nil t)
  (add-hook 'kill-buffer-query-functions #'minifiles--kill-query nil t)
  (add-hook 'write-contents-functions (lambda () (minifiles-synchronize) t) nil t)
  (buffer-enable-undo)
  (hl-line-mode 1))

(defun minifiles--evil-setup ()
  (evil-set-initial-state 'minifiles-mode 'normal)
  (evil-define-key* 'normal minifiles-mode-map
    "j" #'evil-next-line "k" #'evil-previous-line
    "I" #'minifiles-insert-name-start
    "h" #'minifiles-go-out "l" #'minifiles-go-in
    "H" #'minifiles-go-out-plus "L" #'minifiles-go-in-plus
    "q" #'minifiles-close "=" #'minifiles-synchronize
    (kbd "<backspace>") #'minifiles-reset (kbd "DEL") #'minifiles-reset
    "@" #'minifiles-reveal-cwd "<" #'minifiles-trim-left ">" #'minifiles-trim-right
    "g?" #'minifiles-help "gp" #'minifiles-toggle-preview)
  (evil-ex-define-cmd "minifiles" #'minifiles)
  (advice-add 'evil-write :around #'minifiles--evil-write-advice))

(with-eval-after-load 'evil (minifiles--evil-setup))
(with-eval-after-load 'house-dired
  (advice-add 'my/house--refresh-avatar-consumers :after #'minifiles--refresh-icons))
(add-hook 'window-size-change-functions #'minifiles--resize)
(advice-add 'save-buffer :around #'minifiles--save-advice)

;;;###autoload
(defun minifiles ()
  "Open floating Miller columns at this buffer's `default-directory'."
  (interactive)
  (unless (display-graphic-p) (user-error "Minifiles floating columns require graphical Emacs"))
  (require 'nerd-icons nil t)
  (condition-case err
      (require 'house-dired nil t)
    (error (message "Minifiles: House artwork unavailable: %s" (error-message-string err))))
  (let* ((existing (cl-find (selected-frame) minifiles--sessions
                            :key #'minifiles--session-parent))
         (session (or minifiles--session existing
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
    (select-frame-set-input-focus (minifiles--session-frame session))))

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

(provide 'minifiles)
;;; minifiles.el ends here
