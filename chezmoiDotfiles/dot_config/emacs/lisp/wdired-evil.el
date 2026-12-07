;;; wdired-evil.el --- grease.el-style evil line editing for wdired -*- lexical-binding: t; -*-

;; Adds evil dd/yy/p/o/V line editing to `wdired-mode' (rename, delete,
;; create, copy, move, duplicate, multi-file via visual-line select),
;; while still committing everything through the stock `wdired-finish-edit'.
;;
;; Rename: unmodified stock wdired behavior (edit the filename text in
;;   place, `old-name' vs current text is diffed by `wdired-finish-edit').
;; Delete (dd, no later paste): the whole line is removed from the buffer.
;;   `wdired-finish-edit' can't see a vanished line, so on save we diff the
;;   file IDs present at mode-entry against those still in the buffer and
;;   flag the missing ones for deletion (`wdired-flag-for-deletion') after
;;   the real revert -- the file itself was never touched, so it reappears
;;   in the reverted listing exactly where `wdired-flag-for-deletion' looks.
;; Move (dd then p): the cut line is reinserted with wdired's own
;;   `old-name'/`end-name'/`front-sticky' properties forged to point at its
;;   original absolute path, so the *unmodified* `wdired-finish-edit' walk
;;   renames/moves it like any other edited line.
;; Copy (yy then p) / Create (o): wdired has no native support for either,
;;   so a thin `:around' advice on `wdired-finish-edit' performs the actual
;;   `copy-file'/`make-empty-file'/`make-directory' for lines tagged
;;   `wde-copy-source'/`wde-create', then delegates to the original function
;;   for everything else.

;;; Code:

(require 'wdired)
(require 'dired-aux)
(require 'subr-x)
(require 'evil nil t)

(defvar-local wde--id-counter 0)
(defvar-local wde--baseline nil
  "Hash table of ID -> absolute path, snapshotted when wdired-evil-mode turned on.")
(defvar-local wde-clipboard nil
  "Plist (:op copy-or-cut :entries ((:id :path :text) ...)).")
(defvar-local wde--create-overlays nil
  "Zero-width overlays marking lines inserted by `wde-open-line-below'/-above,
pending a name and creation on save.")

(defun wde--next-id ()
  (setq wde--id-counter (1+ wde--id-counter)))

(defun wde--setup ()
  (setq wde--id-counter 0
        wde--baseline (make-hash-table :test 'eq)
        wde-clipboard nil
        wde--create-overlays nil)
  ;; `put-text-property' is itself a buffer modification that runs
  ;; `before-change-functions' -- without `with-silent-modifications' this
  ;; would trigger wdired's own lazy preprocessing on every line as a side
  ;; effect of merely tagging it, long before the user has touched anything.
  (with-silent-modifications
    (save-excursion
      (goto-char (point-min))
      (while (not (eobp))
        (let ((name (dired-get-filename nil t)))
          (when name
            (let ((id (wde--next-id))
                  (line-beg (line-beginning-position)))
              (put-text-property line-beg (1+ line-beg) 'wde-id id)
              (puthash id name wde--baseline))))
        (forward-line 1)))))

;;; Line bounds / collection

(defun wde--full-line-bounds (beg end)
  "Expand BEG..END to whole lines, including trailing newlines."
  (list (save-excursion (goto-char beg) (line-beginning-position))
        (save-excursion
          (goto-char end)
          (if (bolp) (point) (min (point-max) (1+ (line-end-position)))))))

(defun wde--target-bounds ()
  (if (and (fboundp 'evil-visual-state-p) (evil-visual-state-p))
      (wde--full-line-bounds (region-beginning) (region-end))
    (list (line-beginning-position)
          (min (point-max) (1+ (line-end-position))))))

(defun wde--collect-lines (beg end)
  "Collect (:id :path :text) for each file line in BEG..END."
  (let (entries)
    (save-excursion
      (goto-char beg)
      (while (< (point) end)
        (let ((name (dired-get-filename nil t)))
          (when name
            (push (list :id (or (get-text-property (line-beginning-position) 'wde-id)
                                 (wde--next-id))
                        :path name
                        :text (buffer-substring (line-beginning-position) (line-end-position)))
                  entries)))
        (forward-line 1)))
    (nreverse entries)))

;;; Forging wdired's own properties (for "move") / our copy marker

(defun wde--forge-old-name (line-beg true-path)
  "Make the line at LINE-BEG look like a normal preprocessed wdired line
whose original name is TRUE-PATH, so stock `wdired-finish-edit' renames
it via its ordinary walk."
  ;; `with-silent-modifications': property changes are buffer modifications
  ;; that run `before-change-functions' -- without this, our very first
  ;; `put-text-property' below would trigger wdired's OWN lazy preprocessing
  ;; on this line first, computing its own (wrong, premature) `old-name'
  ;; before we get a chance to set the true one ourselves.
  (with-silent-modifications
    (save-excursion
      (goto-char line-beg)
      (put-text-property line-beg (1+ line-beg) 'front-sticky t)
      (when (dired-move-to-filename)
        (add-text-properties (1- (point)) (point)
                              `(old-name ,true-path rear-nonsticky (read-only)))
        (put-text-property line-beg (point) 'read-only t)
        (when (dired-move-to-end-of-filename t)
          (put-text-property (point) (1+ (point)) 'end-name t))))))

(defun wde--mark-copy-source (line-beg source-path)
  "Tag the line at LINE-BEG as a pending copy from SOURCE-PATH."
  (with-silent-modifications
    (save-excursion
      (goto-char line-beg)
      ;; The captured text is a verbatim (property-preserving) copy of the
      ;; source line -- if the source had already been preprocessed by
      ;; vanilla wdired for any reason (editing it, or just scanning it --
      ;; see `wde--staged-destinations'), a stale `old-name' would ride
      ;; along and make this copy look like a rename of the source too.
      (remove-text-properties line-beg (line-end-position) '(old-name nil rear-nonsticky nil))
      (put-text-property line-beg (1+ line-beg) 'front-sticky t)
      (put-text-property line-beg (1+ line-beg) 'wde-copy-source source-path)
      (when (dired-move-to-filename)
        ;; rear-nonsticky matches wdired's own pattern -- without it, the
        ;; read-only region leaks into text typed/replaced at the boundary.
        (put-text-property (1- (point)) (point) 'rear-nonsticky '(read-only))
        (put-text-property line-beg (point) 'read-only t)
        (when (dired-move-to-end-of-filename t)
          (put-text-property (point) (1+ (point)) 'end-name t))))))

(defun wde--insert-at-safely (pos text)
  "Insert TEXT at POS and return the position where it now starts.
`wdired--before-change-fn' marks the final character of freshly
inserted text read-only whenever POS is the buffer's true end (a
safeguard against growing past the last line that predates this
package ever appending brand new lines there) -- so when POS is
`point-max', a spacer newline is inserted first and TEXT is placed
before it instead, so it's never touching the real end of the buffer."
  (goto-char pos)
  (when (= pos (point-max))
    (insert "\n")
    (goto-char pos))
  (insert text)
  pos)

(defun wde--insert-block (pos entries op)
  (let* ((block (concat (mapconcat (lambda (e) (plist-get e :text)) entries "\n") "\n"))
         (start (wde--insert-at-safely pos block)))
    (save-excursion
      (goto-char start)
      (dolist (entry entries)
        (let ((line-beg (line-beginning-position))
              (id (if (eq op 'cut) (plist-get entry :id) (wde--next-id))))
          (with-silent-modifications
            (put-text-property line-beg (1+ line-beg) 'wde-id id))
          (if (eq op 'cut)
              (wde--forge-old-name line-beg (plist-get entry :path))
            (wde--mark-copy-source line-beg (plist-get entry :path))))
        (forward-line 1)))))

;;; Commands

(defun wde-yank-lines ()
  "Copy (yy / visual y) the file(s) on the current line or selection."
  (interactive)
  (pcase-let ((`(,beg ,end) (wde--target-bounds)))
    (setq wde-clipboard (list :op 'copy :entries (wde--collect-lines beg end))))
  (when (and (fboundp 'evil-visual-state-p) (evil-visual-state-p)) (evil-normal-state))
  (message "wdired-evil: yanked %d file(s)" (length (plist-get wde-clipboard :entries))))

(defun wde-delete-lines ()
  "Cut (dd / visual d,x) the file(s) on the current line or selection."
  (interactive)
  (pcase-let ((`(,beg ,end) (wde--target-bounds)))
    (let ((entries (wde--collect-lines beg end))
          (inhibit-read-only t))
      (setq wde-clipboard (list :op 'cut :entries entries))
      (delete-region beg end)))
  (when (and (fboundp 'evil-visual-state-p) (evil-visual-state-p)) (evil-normal-state))
  (message "wdired-evil: cut %d file(s) -- paste to move, or save to delete"
           (length (plist-get wde-clipboard :entries))))

(defun wde--do-paste (pos)
  (unless wde-clipboard (user-error "wdired-evil: nothing yanked or cut"))
  (let ((op (plist-get wde-clipboard :op))
        (entries (plist-get wde-clipboard :entries))
        (inhibit-read-only t))
    (wde--insert-block pos entries op)
    (when (eq op 'cut) (setq wde-clipboard nil))))

(defun wde-paste-after ()
  "Paste (p) after the current line."
  (interactive)
  (wde--do-paste (if (save-excursion (end-of-line) (eobp))
                      (let ((inhibit-read-only t))
                        (goto-char (point-max))
                        (unless (bolp) (insert "\n"))
                        (point))
                    (save-excursion (forward-line 1) (point)))))

(defun wde-paste-before ()
  "Paste (P) before the current line."
  (interactive)
  (wde--do-paste (line-beginning-position)))

(defun wde--new-blank-line (above)
  "Insert a new, genuinely empty line and mark it as pending-create.
A brand new line has no characters yet, so it's tracked with a
zero-width overlay (which grows to wrap whatever the user types)
rather than a text property, which needs a character to attach to."
  (let ((inhibit-read-only t))
    (if above
        (progn (beginning-of-line) (insert "\n") (forward-line -1))
      (progn (end-of-line) (insert "\n"))))
  (let* ((line-beg (line-beginning-position))
         (ov (make-overlay line-beg line-beg nil nil t)))
    (overlay-put ov 'wde-create t)
    (push ov wde--create-overlays)))

(defun wde-open-line-below ()
  "Insert (o) a new line below and start typing a name.
End the name with `/' to create a directory."
  (interactive)
  (wde--new-blank-line nil)
  (when (fboundp 'evil-insert-state) (evil-insert-state)))

(defun wde-open-line-above ()
  "Insert (O) a new line above and start typing a name."
  (interactive)
  (wde--new-blank-line t)
  (when (fboundp 'evil-insert-state) (evil-insert-state)))

;;; Directory navigation -- vanilla `wdired-mode-map' binds RET to
;;; `undefined' and doesn't inherit `dired-mode-map' at all (it's swapped
;;; out wholesale), so neither entering a directory nor going up to its
;;; parent works while editing.  oil.nvim has no separate view-only state
;;; to fall back to for that, so these re-enter wdired-evil immediately
;;; after navigating, matching that model.

(defun wde--maybe-auto-wdired ()
  "Re-enter wdired-evil editing if we just landed on a plain dired listing."
  (when (eq major-mode 'dired-mode)
    (wdired-change-to-wdired-mode)))

(defun wde--leave-wdired-if-needed ()
  "Get back to plain `dired-mode' before navigating away.
`wdired-exit' already asks to save or discard when there are unsaved
edits; with nothing pending it switches back silently."
  (when (eq major-mode 'wdired-mode)
    (wdired-exit)))

(defun wde-find-file ()
  "Enter the directory, or open the file, at point (RET)."
  (interactive)
  ;; Capture the target before leaving wdired-mode: `wdired-abort-changes'
  ;; (part of `wdired-exit's discard path) restores point to wherever it
  ;; was when this buffer first entered wdired-mode, which would otherwise
  ;; make `dired-find-file' open the WRONG line's file.
  (let ((target (dired-get-filename nil t)))
    (wde--leave-wdired-if-needed)
    (if target
        (find-file target)
      (dired-find-file))
    (wde--maybe-auto-wdired)))

(defun wde-up-directory ()
  "Go to the parent directory (`^' / `-')."
  (interactive)
  (wde--leave-wdired-if-needed)
  (dired-up-directory)
  (wde--maybe-auto-wdired))

;;; Commit: creates / copies / deletes are performed here directly,
;;; everything else (renames, forged moves) is handled entirely by the
;;; original `wdired-finish-edit'.

(defun wde--each-line-with-property (prop fn)
  (save-excursion
    (goto-char (point-min))
    (while (not (eobp))
      (let ((val (get-text-property (line-beginning-position) prop)))
        (when val (funcall fn (line-beginning-position) val)))
      (forward-line 1))))

(defun wde--do-creates ()
  (dolist (ov wde--create-overlays)
    (when (overlay-buffer ov)
      (let* ((line-beg (overlay-start ov))
             (line-end (save-excursion (goto-char line-beg) (line-end-position)))
             (name (string-trim (buffer-substring-no-properties line-beg line-end)))
             (dir (save-excursion (goto-char line-beg) (dired-current-directory)))
             (dirp (string-suffix-p "/" name))
             (path (and (> (length name) 0)
                        (expand-file-name (directory-file-name name) dir)))
             (parents (bound-and-true-p wdired-create-parent-directories)))
        (when path
          (condition-case err
              (if dirp
                  (make-directory path parents)
                (make-empty-file path parents))
            (error (dired-log "wdired-evil: create `%s' failed:\n%s\n" path err)))))
      (delete-overlay ov)))
  (setq wde--create-overlays nil))

(defun wde--do-copies ()
  (wde--each-line-with-property
   'wde-copy-source
   (lambda (line-beg source)
     (let ((dest (save-excursion (goto-char line-beg) (dired-get-filename nil t)))
           (parents (bound-and-true-p wdired-create-parent-directories))
           (inhibit-read-only t))
       (cond
        ((or (null dest) (string= dest source))
         (dired-log "wdired-evil: duplicate of `%s' left unrenamed, skipped\n" source))
        (t
         (when (and parents (not (file-exists-p (file-name-directory dest))))
           (make-directory (file-name-directory dest) t))
         (condition-case err
             (if (file-directory-p source)
                 ;; `copy-file' errors on directories; `copy-directory' copies
                 ;; the whole tree (subdirectories, symlinks, everything).
                 (copy-directory source dest t t t)
               (copy-file source dest nil t))
           (error (dired-log "wdired-evil: copy `%s' to `%s' failed:\n%s\n" source dest err)))))
       (with-silent-modifications
         (remove-text-properties line-beg (1+ line-beg) '(wde-copy-source nil)))))))

(defun wde--compute-true-deletes ()
  "Absolute paths present at mode-entry whose ID no longer appears anywhere
in the buffer -- i.e. lines removed by `dd' and never pasted back."
  (let ((present (make-hash-table :test 'eq))
        deleted)
    (save-excursion
      (goto-char (point-min))
      (while (not (eobp))
        (let ((id (get-text-property (line-beginning-position) 'wde-id)))
          (when id (puthash id t present)))
        (forward-line 1)))
    (maphash (lambda (id path)
               (unless (gethash id present) (push path deleted)))
             wde--baseline)
    deleted))

(defun wde--do-deletes (paths)
  "Actually delete PATHS, moving them to the trash -- unlike vanilla
wdired, which only ever flags a vanished line with `D' and leaves the
real removal to a later manual `x'.  `delete-by-moving-to-trash' is
bound to t here regardless of its global value, since `dd' + save is
this package's own deliberate delete gesture."
  (let ((delete-by-moving-to-trash t))
    (dolist (path paths)
      (condition-case err
          (dired-delete-file path 'always t)
        (error (dired-log "wdired-evil: delete `%s' failed:\n%s\n" path err))))))

(defun wde--staged-destinations ()
  "Return (DEST . DESCRIPTION) for every line that will place a file at
DEST when this buffer is saved: in-place renames, forged moves (both
surface as a real `old-name' whose current text differs from it),
pending copies, and pending creates."
  (let (dests)
    (save-excursion
      (goto-char (point-min))
      (while (not (eobp))
        ;; Only inspect lines wdired has already preprocessed (front-sticky
        ;; set) -- `wdired-get-filename' itself lazily preprocesses a line
        ;; on first call, and doing that here, on every line, on every save
        ;; attempt, is exactly what plants a stale `old-name' on an
        ;; untouched line for a later copy to inherit (see
        ;; `wde--mark-copy-source'). An unpreprocessed line can't have a
        ;; real `old-name' yet, so it's safe to skip.
        (when (get-text-property (line-beginning-position) 'front-sticky)
          (let* ((old (ignore-errors (wdired-get-filename nil t)))
                 (new (and old (ignore-errors (wdired-get-filename)))))
            (when (and old new (not (string= old new)))
              (push (cons new (format "renamed/moved from %s" old)) dests))))
        (forward-line 1)))
    (wde--each-line-with-property
     'wde-copy-source
     (lambda (line-beg source)
       (let ((dest (save-excursion (goto-char line-beg) (dired-get-filename nil t))))
         (when dest (push (cons dest (format "copy of %s" source)) dests)))))
    (dolist (ov wde--create-overlays)
      (when (overlay-buffer ov)
        (let* ((line-beg (overlay-start ov))
               (line-end (save-excursion (goto-char line-beg) (line-end-position)))
               (name (string-trim (buffer-substring-no-properties line-beg line-end)))
               (dir (save-excursion (goto-char line-beg) (dired-current-directory))))
          (when (> (length name) 0)
            (push (cons (expand-file-name (directory-file-name name) dir) "new file/directory") dests)))))
    dests))

(defun wde--conflicts ()
  "Group `wde--staged-destinations' by path; return the ones with >1 source."
  (let ((by-dest (make-hash-table :test 'equal)) conflicts)
    (dolist (d (wde--staged-destinations))
      (puthash (car d) (cons (cdr d) (gethash (car d) by-dest)) by-dest))
    (maphash (lambda (dest sources)
               (when (> (length sources) 1)
                 (push (cons dest sources) conflicts)))
             by-dest)
    conflicts))

(defun wde--handle-conflicts (conflicts)
  "Prompt to discard all staged changes in this buffer, or keep editing.
Mirrors grease.el: two different lines staging the same destination is
unresolvable automatically, so nothing is written to disk either way."
  (let ((msg (mapconcat
              (lambda (c) (format "  %s\n    <- %s" (car c) (mapconcat #'identity (cdr c) "\n    <- ")))
              conflicts "\n")))
    (if (yes-or-no-p
         (format "wdired-evil: conflicting destinations for the same file:\n%s\nDiscard ALL changes in this buffer? "
                 msg))
        (progn (wdired-abort-changes) nil)
      (user-error "wdired-evil: fix the conflicting destination(s) above and save again"))))

(defun wde--finish-edit-advice (orig-fun &rest args)
  (if (not (bound-and-true-p wdired-evil-mode))
      (apply orig-fun args)
    (let ((conflicts (wde--conflicts)))
      (if conflicts
          (wde--handle-conflicts conflicts)
        (wde--do-creates)
        (wde--do-copies)
        (wde--do-deletes (wde--compute-true-deletes))
        (apply orig-fun args)))))

(advice-add 'wdired-finish-edit :around #'wde--finish-edit-advice)

;;; Minor mode

(defvar wdired-evil-mode-map (make-sparse-keymap))

;;;###autoload
(define-minor-mode wdired-evil-mode
  "Evil dd/yy/p/o/V line editing for `wdired-mode', committed via
`wdired-finish-edit'."
  :lighter " wde"
  (if wdired-evil-mode
      (wde--setup)
    (setq wde--baseline nil
          wde-clipboard nil)))

(with-eval-after-load 'evil
  (evil-define-key 'normal wdired-evil-mode-map
    "dd"          #'wde-delete-lines
    "yy"          #'wde-yank-lines
    "p"           #'wde-paste-after
    "P"           #'wde-paste-before
    "o"           #'wde-open-line-below
    "O"           #'wde-open-line-above
    (kbd "RET")   #'wde-find-file
    "^"           #'wde-up-directory
    "-"           #'wde-up-directory)
  (evil-define-key 'visual wdired-evil-mode-map
    "d" #'wde-delete-lines
    "x" #'wde-delete-lines
    "y" #'wde-yank-lines))

;;; dired-preview compatibility

(defun wde--as-dired-mode (orig-fun &rest args)
  "Run ORIG-FUN with `major-mode' spoofed to `dired-mode' when the real
major mode is `wdired-mode'.  dired-preview hard-checks that major-mode
is eq to the symbol dired-mode in a couple of places instead of using
`derived-mode-p', so without this its preview never activates -- and if
it was already running before `wdired-change-to-wdired-mode' switched
the buffer over, its window-state-change-hook check would otherwise
close it immediately."
  (if (eq major-mode 'wdired-mode)
      (let ((major-mode 'dired-mode))
        (apply orig-fun args))
    (apply orig-fun args)))

(with-eval-after-load 'dired-preview
  (advice-add 'dired-preview-trigger :around #'wde--as-dired-mode)
  (advice-add 'dired-preview--close-previews-outside-dired :around #'wde--as-dired-mode))

(provide 'wdired-evil)
;;; wdired-evil.el ends here
