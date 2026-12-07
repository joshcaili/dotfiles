;;; dforderless.el --- Move files with two Consult pickers -*- lexical-binding: t; -*-

;;; Commentary:

;; `dforderlessmv' first selects a file or directory, then selects a destination
;; directory beneath the same project root.  `dforderlessmv-embark' skips the
;; first picker and uses the current Embark file target as the source.
;; `dforderless-jumper-picker' builds a cross-project picker from sufficiently valuable
;; Jumper entries, using their directories as roots for fixed `fd' enumeration.
;; `dforderless-jumper-mv' chooses both its source and destination through
;; independent Jumper scope and recursive `fd' pickers.
;; `dforderless-relative-picker' skips the Jumper root stage of
;; `dforderless-jumper-picker' and runs `fd' directly against
;; `default-directory'.
;; `dforderless-relative-mv' is the same relative `fd' root, then a second
;; directory-only destination picker, and finally moves like
;; `dforderless-jumper-mv'.

;;; Code:

(require 'cl-lib)
(require 'consult)
(require 'consult-dir)
(require 'dforderless-picker-ui)
(require 'embark)
(require 'house-obsidian-sync)
(require 'orderless-jumper-picker)
(require 'seq)
(require 'subr-x)
(require 'vertico-multiform)

(defgroup dforderlessmv nil
  "Find and move files and directories with Consult."
  :group 'convenience
  :group 'consult)

(defvar dforderlessmv--source-history nil)
(defvar dforderlessmv--destination-history nil)
(defvar dforderless-jumper-picker--jumper-history nil)
(defvar dforderless-jumper-picker--fd-history nil)
(defvar dforderless-jumper-mv--source-jumper-history nil)
(defvar dforderless-jumper-mv--source-fd-history nil)
(defvar dforderless-jumper-mv--destination-jumper-history nil)
(defvar dforderless-jumper-mv--destination-fd-history nil)
(defvar dforderless-jumper-mv--destination-scope nil)
(defvar dforderless-jumper-mv--resume-destination-fd nil)
(defvar dforderless-jumper-mv--source-scope nil)
(defvar dforderless-jumper-mv--resume-source-fd nil)

(defun dforderlessmv--normalize-directory (directory)
  "Return expanded DIRECTORY in directory form."
  (file-name-as-directory (expand-file-name directory)))

(defun dforderlessmv--project-root ()
  "Return the current project root, falling back to `default-directory'."
  (dforderlessmv--normalize-directory
   (or (consult--project-root) default-directory)))

(defun dforderlessmv--inside-root-p (path root)
  "Return non-nil when PATH is ROOT or is located beneath ROOT."
  (let ((path (expand-file-name path))
        (root (dforderlessmv--normalize-directory root)))
    (or (equal (dforderlessmv--normalize-directory path) root)
        (file-in-directory-p path root))))

(defun dforderlessmv--read-source (root)
  "Read a source file or directory recursively beneath ROOT."
  (let ((default-directory (dforderlessmv--normalize-directory root))
        (candidates (dforderlessmv--fd-candidates root)))
    (let ((result
           (dforderless-picker-ui-call
            root
            (lambda ()
              (consult--read candidates
                             :prompt "Move source: "
                             :sort nil
                             :require-match t
                             :category 'file
                             :history 'dforderlessmv--source-history)))))
      (if (or (dforderless-picker-ui-refreshed-p result)
              (dforderless-picker-ui-back-p result))
          result
        (expand-file-name result root)))))

(defun dforderlessmv--fd-candidates (root &optional directories-only include-root)
  "Enumerate candidates beneath ROOT with one fixed fd invocation.
When DIRECTORIES-ONLY is non-nil, return directories only.  When INCLUDE-ROOT
is non-nil, include `./' as the first candidate.  Picker input is never passed
to fd; Orderless filters this returned list in memory."
  (let* ((default-directory (dforderlessmv--normalize-directory root))
         (arguments (consult--build-args consult-fd-args))
         (program (car arguments))
         (options (append (cdr arguments)
                          (when directories-only '("--type" "directory"))
                          '(".")))
         (candidates (apply #'process-lines program options)))
    (if include-root
        (cons "./" candidates)
      candidates)))

(defun dforderless-jumper-picker--selection-root (selection)
  "Return the directory `fd' should search for Jumper SELECTION."
  (setq selection (expand-file-name selection))
  (cond
   ((file-directory-p selection) (file-name-as-directory selection))
   ((file-exists-p selection)
    (file-name-as-directory (file-name-directory selection)))
   (t (user-error "Jumper selection no longer exists: %s" selection))))

(defun dforderless-jumper-picker--fd-candidates
    (selection &optional directories-only)
  "Enumerate the second-stage candidates for Jumper SELECTION.
The selected root is included as `./'.  A selected file is explicitly retained
even when ordinary `fd' hidden or ignore rules would omit it, unless
DIRECTORIES-ONLY is non-nil."
  (let* ((selection (expand-file-name selection))
         (root (dforderless-jumper-picker--selection-root selection))
         (selected-file (and (not (file-directory-p selection))
                             (file-relative-name selection root))))
    (delete-dups
     (append '("./")
             (and selected-file
                  (not directories-only)
                  (list selected-file))
             (dforderlessmv--fd-candidates root directories-only)))))

(defun dforderless-jumper-picker--read-fd-entry
    (selection &optional directories-only prompt history)
  "Read a recursive path beneath Jumper SELECTION.
When DIRECTORIES-ONLY is non-nil, candidates are restricted to directories.
PROMPT and HISTORY customize the Consult reader for composed workflows."
  (let* ((root (dforderless-jumper-picker--selection-root selection))
         ;; File-category consumers such as Embark resolve the selected
         ;; candidate against `default-directory' while the minibuffer is
         ;; still active.  Keep it aligned with the relative fd labels.
         (default-directory root)
         (candidates
          (if directories-only
              (dforderless-jumper-picker--fd-candidates selection t)
            (dforderless-jumper-picker--fd-candidates selection))))
    (let ((result
           (dforderless-picker-ui-call
            root
            (lambda ()
              (consult--read candidates
                             :prompt (or prompt "Find from Jumper root: ")
                             :sort nil
                             :require-match t
                             :category 'file
                             :history (or history
                                          'dforderless-jumper-picker--fd-history))))))
      (if (or (dforderless-picker-ui-refreshed-p result)
              (dforderless-picker-ui-back-p result))
          result
        (expand-file-name result root)))))

;;;###autoload
(defun dforderless-jumper-picker ()
  "Choose a valuable Jumper entry, then find beneath it with `fd'.
A directory selection becomes the recursive root.  A file selection uses its
parent as the root.  Orderless performs all input filtering in both pickers."
  (interactive)
  (let ((stage 0) selection result done)
    (while (not done)
      (pcase stage
        (0 (setq selection
                 (orderless-jumper-read
                  "Jumper root: "
                  'dforderless-jumper-picker--jumper-history))
           (cond
            ((null selection) (setq done t))
            ((dforderless-picker-ui-back-p selection))
            ((dforderless-picker-ui-refreshed-p selection))
            (t (setq stage 1))))
        (1 (setq result (dforderless-jumper-picker--read-fd-entry selection))
           (cond
            ((null result) (setq done t))
            ((dforderless-picker-ui-back-p result) (setq stage 0))
            ((dforderless-picker-ui-refreshed-p result))
            (t (orderless-jumper-open result)
               (setq done t))))))))

(defvar dforderless-relative-picker--history nil)
(defvar dforderless-relative-mv--source-history nil)
(defvar dforderless-relative-mv--destination-history nil)

(defun dforderlessmv--relative-root ()
  "Return the directory relative pickers should search with `fd'.
When a Minifiles column routes the command, prefer that column's path over
the owner buffer's `default-directory', which can lag behind the focused pane."
  (dforderlessmv--normalize-directory
   (or (and (bound-and-true-p minifiles--route)
            (fboundp 'minifiles--route-directory)
            (minifiles--route-directory minifiles--route))
       default-directory)))

;;;###autoload
(defun dforderless-relative-picker ()
  "Find a file or directory beneath `default-directory' with `fd'.
Like `dforderless-jumper-picker', but skips its Jumper root stage entirely:
`fd' runs directly against `default-directory' instead of a chosen Jumper
entry.  Orderless filters the returned list in memory.  A file selection
opens with `find-file'; a directory selection opens the Minifiles buffer."
  (interactive)
  (let ((root (dforderlessmv--relative-root))
        result)
    (while (or (null result)
               (dforderless-picker-ui-refreshed-p result)
               (dforderless-picker-ui-back-p result))
      (setq result (dforderless-jumper-picker--read-fd-entry
                    root nil "Find: "
                    'dforderless-relative-picker--history)))
    (orderless-jumper-open result)))

;;;###autoload
(defun dforderless-relative-mv ()
  "Move a path beneath `default-directory' with two relative `fd' pickers.
Like `dforderless-relative-picker', there is no Jumper prompt: both stages
enumerate recursively beneath `default-directory' with `fd'.  Choose a
source file or directory, then a destination directory, and move with the
same action as `dforderless-jumper-mv'.  `C-c C-b' returns to the previous
stage; rename refreshes the current stage."
  (interactive)
  (catch 'dforderless-relative-mv-done
    (let ((root (dforderlessmv--relative-root))
          (stage 0)
          source
          destination)
      (while t
        (pcase stage
          (0 (setq source
                   (dforderless-jumper-picker--read-fd-entry
                    root nil "Move source: "
                    'dforderless-relative-mv--source-history))
             (cond
              ((null source) (throw 'dforderless-relative-mv-done nil))
              ((dforderless-picker-ui-back-p source))
              ((dforderless-picker-ui-refreshed-p source))
              (t (setq stage 1))))
          (1 (setq destination
                   (dforderlessmv--read-destination
                    source root "Move to directory: "
                    'dforderless-relative-mv--destination-history))
             (cond
              ((null destination)
               (throw 'dforderless-relative-mv-done nil))
              ((dforderless-picker-ui-back-p destination)
               (setq stage 0))
              ((dforderless-picker-ui-refreshed-p destination))
              (t
               (throw 'dforderless-relative-mv-done
                      (dforderlessmv--move-to-directory
                       source destination))))))))))

(defun dforderlessmv--valid-destination-p (candidate source root)
  "Return non-nil when CANDIDATE is a valid destination for SOURCE in ROOT."
  (let* ((destination (dforderlessmv--normalize-directory
                       (expand-file-name candidate root)))
         (source-path (expand-file-name source))
         (source-directory (and (file-directory-p source-path)
                                (dforderlessmv--normalize-directory source-path)))
         (source-parent
          (dforderlessmv--normalize-directory
           (file-name-directory (directory-file-name source-path)))))
    (and (dforderlessmv--inside-root-p destination root)
         (not (equal destination source-parent))
         (not (and source-directory
                   (or (equal destination source-directory)
                       (file-in-directory-p destination source-directory)))))))

(defun dforderlessmv--destination-candidates (source root)
  "Return valid destination directory candidates for SOURCE beneath ROOT."
  (seq-filter (lambda (candidate)
                (dforderlessmv--valid-destination-p candidate source root))
              (delete-dups (dforderlessmv--fd-candidates root t t))))

(defun dforderlessmv--read-destination
    (source root &optional prompt history)
  "Read a destination directory for SOURCE beneath ROOT.
PROMPT and HISTORY customize the reader for composed move workflows."
  (let ((default-directory (dforderlessmv--normalize-directory root))
        (candidates (dforderlessmv--destination-candidates source root)))
    (let ((result
           (dforderless-picker-ui-call
            root
            (lambda ()
              (consult--read candidates
                             :prompt (or prompt "Move to directory: ")
                             :sort nil
                             :require-match t
                             :category 'file
                             :history (or history
                                          'dforderlessmv--destination-history))))))
      (if (or (dforderless-picker-ui-refreshed-p result)
              (dforderless-picker-ui-back-p result))
          result
        (dforderlessmv--normalize-directory
         (expand-file-name result root))))))

(defun dforderlessmv--move-to-directory (source destination)
  "Move SOURCE into DESTINATION and return its new path.
The source basename is preserved.  DESTINATION must not be SOURCE's current
parent, SOURCE itself, or a descendant of a directory SOURCE."
  (let* ((source (expand-file-name source))
         (destination (dforderlessmv--normalize-directory destination))
         (source-directory
          (and (file-directory-p source)
               (dforderlessmv--normalize-directory source)))
         (source-parent
          (dforderlessmv--normalize-directory
           (file-name-directory (directory-file-name source)))))
    (unless (file-exists-p source)
      (user-error "Move source does not exist: %s" source))
    (unless (file-directory-p destination)
      (user-error "Move destination is not a directory: %s" destination))
    (when (equal destination source-parent)
      (user-error "Move destination is already the source parent: %s"
                  destination))
    (when (and source-directory
               (or (equal destination source-directory)
                   (file-in-directory-p destination source-directory)))
      (user-error "Cannot move a directory into itself or its descendant: %s"
                  destination))
    (let ((new-path
           (expand-file-name
            (file-name-nondirectory (directory-file-name source))
            destination)))
      ;; Use Dired's rename entry point so House moves participate in the
      ;; prepare/commit transaction installed by `house-obsidian-sync'.
      ;; A numeric OK-IF-ALREADY-EXISTS preserves Emacs's overwrite prompt.
      (dired-rename-file source new-path 1)
      (message "Moved %s to %s" source new-path)
      new-path)))

(defun dforderlessmv--move (source root)
  "Move SOURCE into a chosen directory beneath ROOT and return its new path."
  (let* ((root (dforderlessmv--normalize-directory root))
         (source (expand-file-name source root)))
    (unless (file-exists-p source)
      (user-error "Move source does not exist: %s" source))
    (unless (dforderlessmv--inside-root-p source root)
      (user-error "Move source is outside the search root: %s" root))
    (let ((destination (dforderlessmv--read-destination source root)))
      (if (dforderless-picker-ui-refreshed-p destination)
          destination
        (dforderlessmv--move-to-directory source destination)))))

(defun dforderless-jumper-mv--read-source ()
  "Choose a source through Jumper scope and recursive `fd' pickers."
  (let* ((resume-p dforderless-jumper-mv--resume-source-fd)
         (scope (if resume-p
                    dforderless-jumper-mv--source-scope
                  (orderless-jumper-read
                   "Source Jumper scope: "
                   'dforderless-jumper-mv--source-jumper-history))))
    (setq dforderless-jumper-mv--resume-source-fd nil)
    (if (or (dforderless-picker-ui-refreshed-p scope)
            (dforderless-picker-ui-back-p scope))
        scope
      (setq dforderless-jumper-mv--source-scope scope)
      (let ((result (dforderless-jumper-picker--read-fd-entry
                     scope nil "Move source: "
                     'dforderless-jumper-mv--source-fd-history)))
        (if (dforderless-picker-ui-back-p result)
            (list 'dforderless-picker-ui-back
                  (if resume-p 'source-fd 'source-scope))
          result)))))

(defun dforderless-jumper-mv--read-destination (source)
  "Choose a destination directory for SOURCE through Jumper and `fd'."
  (let* ((resume-p dforderless-jumper-mv--resume-destination-fd)
         (scope (if resume-p
                    dforderless-jumper-mv--destination-scope
                  (orderless-jumper-read
                   "Destination Jumper scope: "
                   'dforderless-jumper-mv--destination-jumper-history)))
         (root (unless (or (dforderless-picker-ui-refreshed-p scope)
                           (dforderless-picker-ui-back-p scope))
                 (dforderless-jumper-picker--selection-root scope))))
    (setq dforderless-jumper-mv--resume-destination-fd nil)
    (if (or (dforderless-picker-ui-refreshed-p scope)
            (dforderless-picker-ui-back-p scope))
        scope
      (setq dforderless-jumper-mv--destination-scope scope)
      (let ((result (dforderlessmv--read-destination
                     source root "Move to directory: "
                     'dforderless-jumper-mv--destination-fd-history)))
        (if (dforderless-picker-ui-back-p result)
            (list 'dforderless-picker-ui-back
                  (if resume-p
                      'destination-fd
                    'destination-scope))
          result)))))

;;;###autoload
(defun dforderless-jumper-mv ()
  "Choose a source and destination through Jumper and `fd', then move it."
  (interactive)
  (catch 'dforderless-jumper-mv-done
    (let ((source nil) (destination nil))
      (while t
        (setq source (dforderless-jumper-mv--read-source))
        (cond
         ((null source) (throw 'dforderless-jumper-mv-done nil))
         ((dforderless-picker-ui-back-p source)
          (when (eq (cadr source) 'source-fd)
            (setq dforderless-jumper-mv--resume-source-fd t)))
         ((dforderless-picker-ui-refreshed-p source))
         (t
          (let ((destination-done nil))
            (while (not destination-done)
              (setq destination (dforderless-jumper-mv--read-destination source))
              (cond
               ((null destination)
                (throw 'dforderless-jumper-mv-done nil))
               ((dforderless-picker-ui-refreshed-p destination)
                (setq destination-done t))
               ((dforderless-picker-ui-back-p destination)
                (pcase (cadr destination)
                  ('destination-fd
                   (setq dforderless-jumper-mv--resume-destination-fd t))
                  ('destination-scope
                   (setq destination-done t
                         source nil
                         dforderless-jumper-mv--resume-source-fd t))
                  (_
                   ;; A plain back marker from the scope prompt means the
                   ;; same thing; older readers do not attach a stage tag.
                   (setq destination-done t
                         source nil
                         dforderless-jumper-mv--resume-source-fd t)))
                (when (and (null source) destination-done)
                  (setq destination-done t)))
               (t
                (throw 'dforderless-jumper-mv-done
                       (dforderlessmv--move-to-directory
                        source destination))))))))))))

;;;###autoload
(defun dforderlessmv ()
  "Choose a source and destination, then move the source within one root."
  (interactive)
  (catch 'dforderlessmv-done
    (let ((stage 0) root source result)
      (while t
        (pcase stage
          (0 (setq root (dforderlessmv--project-root)
                   source (dforderlessmv--read-source root))
             (cond
              ((null source) (throw 'dforderlessmv-done nil))
              ((dforderless-picker-ui-back-p source))
              ((dforderless-picker-ui-refreshed-p source))
              (t (setq stage 1))))
          (1 (setq result (dforderlessmv--move source root))
             (cond
              ((null result) (throw 'dforderlessmv-done nil))
              ((dforderless-picker-ui-back-p result) (setq stage 0))
              ((dforderless-picker-ui-refreshed-p result) (setq stage 0))
              (t (throw 'dforderlessmv-done result)))))))))

;;;###autoload
(defun dforderlessmv-embark (source)
  "Move Embark file target SOURCE within its Consult search root."
  (interactive (list (read-file-name "Move source: " nil nil t)))
  (dforderlessmv--move source default-directory))

(define-key embark-file-map (kbd "M") #'dforderlessmv-embark)

(provide 'dforderless)
;;; dforderless.el ends here
